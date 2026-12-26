import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { IngestArtifact, IngestDoor, IngestedSession, IngestInput, ThreadSummary } from "../ingest.js";
import { ingestSessionId } from "../ingest.js";
import { MEMORY_SCHEMA_VERSION } from "../memory.js";
import { redactContent } from "../redact.js";
import { UserError } from "../user-error.js";
import type { LocalBlobSource, SyncEntry } from "../sync/client.js";
import {
  parseSyncPayload,
  threadNameOf,
  SYNC_PAYLOAD_KINDS,
  syncPayloadKind,
  type SessionSyncPayload,
  type SyncPayload,
  type ThreadSyncPayload,
} from "../sync/payload.js";
import { setUp } from "./database.js";
import { MemoryStore, type MemoryImportResult } from "./memory-store.js";
import type { TaskRecord } from "../tasks.js";
import { TaskStore } from "./task-store.js";

/**
 * Persistence for agent-reported session digests (`ingest_context` and
 * `save_session`) and for threads, the durable identities that outlive any
 * one provider's chat history. Provenance columns are first-class:
 * reported_by, door, harness, timestamps, revision count, and a capped
 * history of superseded summaries. This is the same machinery the Sync relay
 * replicates.
 */

const HISTORY_CAP = 5;
const DAY_MS = 86_400_000;

/** The validation-gate counters (Phase 0). Whole numbers only: they may ride
    the opt-in telemetry ping, so they never carry titles, text, or ids. */
/** One MCP client seen connecting to a project. */
export interface ClientConnection {
  harness: string;
  client_name: string;
  client_version: string | null;
  surface: "stdio" | "http";
  first_seen: number;
  last_seen: number;
  connections: number;
}

export interface GateCounts {
  /** Threads with sessions or resumes from 2+ harnesses in the last 30 days. */
  cross_vendor_threads_30d: number;
  /** Handoff packages saved in the last 30 days. */
  handoffs_saved_30d: number;
  /** Resumes, in the last 30 days, of a handoff saved by a different harness
      within the 7 days before the resume. */
  handoffs_resumed_cross_vendor_30d: number;
  /** Resumes in the last 30 days that returned a suggested_first_prompt. */
  resumes_with_prompt_30d: number;
}

/** What the memory map is made of, from every project on this computer.
    Newest first, and without anything from a private or deleted thread. */
export interface MapRows {
  threads: { id: number; root: string; title: string; at: number }[];
  entries: { id: number; threadId: number; harness: string; sessionId: string; summary: string; decisions: string[]; at: number }[];
  facts: { id: number; root: string; text: string; status: string; sources: string[]; at: number }[];
  tasks: { root: string; at: number; task: TaskRecord }[];
}

/** An automatic save had to do with a private thread, so it wasn't made. */
export class PrivateThreadError extends UserError {
  override name = "PrivateThreadError";

  constructor() {
    super("this thread is private and excluded from auto-capture (save manually if intended)");
  }
}

export interface IngestResult {
  id: number;
  sessionId: string;
  revision: number;
  action: "created" | "updated";
  threadId: number | null;
  threadTitle: string | null;
  /** Set when the session carried user_directives (staged as pending memory). */
  directives?: MemoryImportResult;
}

function redact(text: string): string {
  return redactContent(text).text;
}

function cleanThreadTitle(title: string): string {
  return redact(title.trim());
}

function redactList(items: string[]): string[] {
  return items.map(redact);
}

interface Row {
  id: number;
  root: string;
  harness: string;
  harness_version: string | null;
  session_id: string;
  door: string;
  capture_trigger: string;
  deleted: number;
  started_at: string | null;
  ended_at: string | null;
  summary: string;
  key_decisions: string;
  files_touched: string;
  open_items: string;
  thread_id: number | null;
  thread_title: string | null;
  continues_from: string | null;
  handoff: number;
  state: string | null;
  gotchas: string;
  artifacts: string;
  suggested_first_prompt: string | null;
  transcript: string | null;
  ingested_at: number;
  updated_at: number;
  moved_at: number;
  other_at: number;
  revision: number;
}

interface ThreadRow {
  id: number;
  root: string;
  title: string;
  status: string;
  tags: string;
  private: number;
  created_at: number;
  last_active: number;
  session_count: number;
  last_harness: string | null;
}

interface FoundThread {
  id: number;
  title: string;
  deleted: number;
  private: number;
}

/** What the merge of a thread goes by. */
interface ThreadClocks {
  id: number;
  status: string;
  tags: string;
  last_active: number;
  deleted: number;
  private: number;
  private_at: number;
}

function parseList(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseArtifacts(json: string): IngestArtifact[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is IngestArtifact =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as IngestArtifact).ref === "string" &&
        typeof (v as IngestArtifact).role === "string"
    );
  } catch {
    return [];
  }
}

function rowToSession(row: Row): IngestedSession {
  return {
    id: row.id,
    root: row.root,
    harness: row.harness,
    harnessVersion: row.harness_version,
    sessionId: row.session_id,
    reportedBy: "agent",
    door: row.door === "save_session" ? "save_session" : "ingest_context",
    trigger: row.capture_trigger === "auto" ? "auto" : "manual",
    startedAt: row.started_at,
    endedAt: row.ended_at,
    summary: row.summary,
    keyDecisions: parseList(row.key_decisions),
    filesTouched: parseList(row.files_touched),
    openItems: parseList(row.open_items),
    threadId: row.thread_id,
    threadTitle: row.thread_title,
    continuesFrom: row.continues_from,
    handoff: row.handoff === 1,
    state: row.state,
    gotchas: parseList(row.gotchas),
    artifacts: parseArtifacts(row.artifacts),
    suggestedFirstPrompt: row.suggested_first_prompt,
    transcript: row.transcript,
    ingestedAt: new Date(row.ingested_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    revision: row.revision,
  };
}

function rowToThread(row: ThreadRow): ThreadSummary {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    tags: parseList(row.tags),
    private: row.private === 1,
    createdAt: new Date(row.created_at).toISOString(),
    lastActiveAt: new Date(row.last_active).toISOString(),
    sessionCount: row.session_count,
    lastHarness: row.last_harness,
  };
}

const SESSION_SELECT = `
  SELECT s.*, t.title AS thread_title
  FROM ingest_sessions s
  LEFT JOIN threads t ON t.id = s.thread_id
`;

const THREAD_SELECT = `
  SELECT t.*,
    (SELECT COUNT(*) FROM ingest_sessions s WHERE s.thread_id = t.id AND s.deleted = 0) AS session_count,
    (SELECT s.harness FROM ingest_sessions s WHERE s.thread_id = t.id AND s.deleted = 0
       ORDER BY s.updated_at DESC, s.id DESC LIMIT 1) AS last_harness
  FROM threads t
`;

const textEncoder = new TextEncoder();

/** The clock of a change: later than what it changes, even when that came from
    a computer whose clock is ahead, or the next sync would undo it. Then only
    the next few numbers are left. Removing takes the even ones, or a computer
    that removes and one that saves could end up with the same number, and
    neither would hear of the other. */
function clockAfter(before: number, now: number, removes = false): number {
  if (now > before) return now;
  const next = before + 1;
  return next % 2 === (removes ? 0 : 1) ? next : next + 1;
}

/** The id for a session that can't have its own one, as that is the id of a
    session in a private thread. Always the same for one thread, so what comes
    next under that id finds this session. */
function ownSessionId(sessionId: string, thread: string): string {
  const mark = createHash("sha256").update(`${thread.toLowerCase()}\n${sessionId}`).digest("hex").slice(0, 12);
  return `${sessionId.slice(0, 128 - mark.length - 1)}~${mark}`;
}

const BY_TITLE = "WHERE root = ? AND folded(title) = folded(?) ORDER BY deleted, private DESC, id";

export class IngestStore {
  private readonly db: Database.Database;
  /** Imported memory, same database file (one connection, one WAL). */
  readonly memory: MemoryStore;
  /** Cross-agent tasks, same database file. */
  readonly tasks: TaskStore;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    // Several MCP processes (one per harness) can share this file; a writer
    // waits briefly for another's transaction instead of failing at once.
    this.db.pragma("busy_timeout = 5000");
    const { memory, tasks } = setUp(this.db, () => {
      this.migrate();
      const stores = {
        memory: new MemoryStore(this.db),
        tasks: new TaskStore(this.db, (root, title, now) => this.ensureThread(root, title, now)),
      };
      this.mergeTwins();
      return stores;
    });
    this.memory = memory;
    this.tasks = tasks;
  }

  /** Older builds could store a title twice, when only the case of a letter
      outside A to Z differed. Such threads become one, private and frozen if
      either was, or one of the two would slip past what the user decided. */
  private mergeTwins(): void {
    const twins = this.db
      .prepare("SELECT root, folded(title) AS title FROM threads GROUP BY root, folded(title) HAVING COUNT(*) > 1")
      .all() as { root: string; title: string }[];
    for (const { root, title } of twins) {
      const [kept, ...others] = this.db.prepare(`SELECT id FROM threads ${BY_TITLE}`).all(root, title) as { id: number }[];
      if (!kept) continue;
      this.db
        .prepare(
          `UPDATE threads SET (created_at, last_active, deleted, private, private_at, tasks_frozen_at, tasks_unfrozen_at) =
             (SELECT MIN(created_at), MAX(last_active) + 1, MIN(deleted), MAX(private),
                     MAX(CASE WHEN private_at > 0 THEN private_at WHEN private = 1 THEN last_active ELSE 0 END),
                     MAX(MAX(tasks_frozen_at), MAX(tasks_frozen_at > tasks_unfrozen_at) * (MAX(tasks_unfrozen_at) + 1)),
                     MAX(tasks_unfrozen_at)
              FROM threads WHERE root = ? AND folded(title) = folded(?))
           WHERE id = ?`
        )
        .run(root, title, kept.id);
      this.db.prepare("UPDATE threads SET tasks_frozen = tasks_frozen_at > tasks_unfrozen_at WHERE id = ?").run(kept.id);
      for (const { id } of others) {
        this.db.prepare("UPDATE ingest_sessions SET thread_id = ? WHERE thread_id = ?").run(kept.id, id);
        this.db.prepare("UPDATE thread_events SET thread_id = ? WHERE thread_id = ?").run(kept.id, id);
        this.db.prepare("UPDATE memories SET thread_id = ? WHERE thread_id = ?").run(kept.id, id);
        this.db.prepare("UPDATE merged_threads SET thread_id = ? WHERE thread_id = ?").run(kept.id, id);
        this.db.prepare("INSERT INTO merged_threads (id, root, title, thread_id) SELECT id, root, title, ? FROM threads WHERE id = ?").run(kept.id, id);
        this.db.prepare("DELETE FROM threads WHERE id = ?").run(id);
      }
    }
  }

  /** The thread that took the place of one that is gone because the two were
      the same (see mergeTwins). The Mac app keeps a conversation's thread by id
      and title. Null when it didn't become part of another one. */
  mergedThread(root: string, id: number, title: string): number | null {
    const row = this.db.prepare("SELECT thread_id FROM merged_threads WHERE root = ? AND id = ? AND title = ?").get(root, id, title) as
      | { thread_id: number }
      | undefined;
    return row?.thread_id ?? null;
  }

  /** Idempotent v2 migration: column-presence checks, never version guesses,
      so a v1 database upgrades in place and a v2 one is untouched. */
  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ingest_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root TEXT NOT NULL,
        harness TEXT NOT NULL,
        session_id TEXT NOT NULL,
        reported_by TEXT NOT NULL DEFAULT 'agent',
        harness_version TEXT,
        started_at TEXT,
        ended_at TEXT,
        summary TEXT NOT NULL,
        key_decisions TEXT NOT NULL DEFAULT '[]',
        files_touched TEXT NOT NULL DEFAULT '[]',
        open_items TEXT NOT NULL DEFAULT '[]',
        ingested_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        history TEXT NOT NULL DEFAULT '[]',
        UNIQUE (root, harness, session_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ingest_root_updated
        ON ingest_sessions (root, updated_at DESC);
    `);
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(ingest_sessions)").all() as { name: string }[]).map((c) => c.name)
    );
    const addColumn = (name: string, ddl: string): void => {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE ingest_sessions ADD COLUMN ${ddl}`);
    };
    addColumn("thread_id", "thread_id INTEGER");
    addColumn("continues_from", "continues_from TEXT");
    addColumn("handoff", "handoff INTEGER NOT NULL DEFAULT 0");
    addColumn("state", "state TEXT");
    addColumn("gotchas", "gotchas TEXT NOT NULL DEFAULT '[]'");
    addColumn("artifacts", "artifacts TEXT NOT NULL DEFAULT '[]'");
    addColumn("suggested_first_prompt", "suggested_first_prompt TEXT");
    addColumn("door", "door TEXT NOT NULL DEFAULT 'ingest_context'");
    // Sync (LWW + tombstones): deletions are markers, so they propagate.
    addColumn("deleted", "deleted INTEGER NOT NULL DEFAULT 0");
    // RESERVED: org attribution for federation. Inert
    // until org identity ships; reserving it now keeps that migration a no-op.
    addColumn("org_id", "org_id TEXT");
    // Behavior layer: auto vs manual checkpoint provenance.
    addColumn("capture_trigger", "capture_trigger TEXT NOT NULL DEFAULT 'manual'");
    // Opt-in full-conversation capture; excluded from every digest render.
    addColumn("transcript", "transcript TEXT");
    // When it came to its thread from another one: what the vault has from before is still under that one.
    addColumn("moved_at", "moved_at INTEGER NOT NULL DEFAULT 0");
    // The version of another session that the vault has under this id, while this one is in a private thread.
    addColumn("other_at", "other_at INTEGER NOT NULL DEFAULT 0");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        tags TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        last_active INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        org_id TEXT,
        private INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_threads_root_title ON threads (root, lower(title));
      CREATE INDEX IF NOT EXISTS idx_threads_root_active ON threads (root, last_active DESC);
    `);
    const threadColumns = new Set(
      (this.db.prepare("PRAGMA table_info(threads)").all() as { name: string }[]).map((c) => c.name)
    );
    if (!threadColumns.has("deleted")) this.db.exec("ALTER TABLE threads ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0");
    if (!threadColumns.has("org_id")) this.db.exec("ALTER TABLE threads ADD COLUMN org_id TEXT");
    if (!threadColumns.has("private")) this.db.exec("ALTER TABLE threads ADD COLUMN private INTEGER NOT NULL DEFAULT 0");
    if (!threadColumns.has("private_at")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN private_at INTEGER NOT NULL DEFAULT 0");
      this.db.exec("UPDATE threads SET private_at = last_active WHERE private = 1");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS thread_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root TEXT NOT NULL,
        thread_id INTEGER,
        kind TEXT NOT NULL,
        harness TEXT NOT NULL,
        handoff_harness TEXT,
        handoff_at INTEGER,
        had_prompt INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_thread_events_at ON thread_events (at);
      CREATE TABLE IF NOT EXISTS client_connections (
        root TEXT NOT NULL,
        harness TEXT NOT NULL,
        client_name TEXT NOT NULL,
        client_version TEXT,
        surface TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        connections INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (root, harness, client_name, surface)
      );
      CREATE TABLE IF NOT EXISTS trusted_approver_keys (
        key_id TEXT PRIMARY KEY,
        learned_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS merged_threads (
        id INTEGER PRIMARY KEY,
        root TEXT NOT NULL,
        title TEXT NOT NULL,
        thread_id INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_skipped (
        blob_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        kind TEXT
      );
      CREATE TABLE IF NOT EXISTS sync_agreed (
        root TEXT NOT NULL,
        blob_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        PRIMARY KEY (root, blob_id)
      );
    `);
    this.db.exec("PRAGMA user_version = 5;");
  }

  /** Phase-0 gate signal: a thread was resumed by `harness`. Records which
      harness saved the newest handoff on that thread (if any), so a later
      count can tell a cross-vendor pickup from a same-tool one. No content. */
  recordResume(root: string, threadId: number, harness: string, now = Date.now()): void {
    const handoff = this.db
      .prepare(
        `SELECT harness, ingested_at, suggested_first_prompt FROM ingest_sessions
         WHERE root = ? AND thread_id = ? AND deleted = 0 AND handoff = 1
         ORDER BY updated_at DESC, id DESC LIMIT 1`
      )
      .get(root, threadId) as { harness: string; ingested_at: number; suggested_first_prompt: string | null } | undefined;
    this.db
      .prepare(
        `INSERT INTO thread_events (root, thread_id, kind, harness, handoff_harness, handoff_at, had_prompt, at)
         VALUES (?, ?, 'resume', ?, ?, ?, ?, ?)`
      )
      .run(
        root,
        threadId,
        harness,
        handoff?.harness ?? null,
        handoff?.ingested_at ?? null,
        handoff?.suggested_first_prompt ? 1 : 0,
        now
      );
  }

  /** Approval key ids the vault trusts (learned at sync from the relay).
      Replaces the set: a key removed from the vault stops counting here. */
  setTrustedApproverKeys(keyIds: string[], now = Date.now()): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM trusted_approver_keys").run();
      const insert = this.db.prepare("INSERT OR IGNORE INTO trusted_approver_keys (key_id, learned_at) VALUES (?, ?)");
      for (const id of keyIds) insert.run(id, now);
    })();
  }

  trustedApproverKeyIds(): string[] {
    return (this.db.prepare("SELECT key_id FROM trusted_approver_keys").all() as { key_id: string }[]).map((r) => r.key_id);
  }

  /** Notes that an MCP client connected to this project (local only; never
      synced or sent). Powers the dashboard's connected-agents list. */
  recordClient(
    root: string,
    client: { harness: string; clientName: string; clientVersion: string | null; surface: "stdio" | "http" },
    now = Date.now()
  ): void {
    const clip = (value: string, max: number): string =>
      value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "").slice(0, max);
    this.db
      .prepare(
        `INSERT INTO client_connections (root, harness, client_name, client_version, surface, first_seen, last_seen, connections)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT (root, harness, client_name, surface) DO UPDATE SET
           last_seen = MAX(last_seen, excluded.last_seen),
           client_version = excluded.client_version,
           connections = connections + 1`
      )
      .run(
        root,
        clip(client.harness, 80),
        clip(client.clientName, 120) || "unknown",
        client.clientVersion === null ? null : clip(client.clientVersion, 40),
        client.surface,
        now,
        now
      );
  }

  /** Clients that connected to this project, most recent first. */
  listClients(root: string, limit = 50): ClientConnection[] {
    return this.db
      .prepare(
        `SELECT harness, client_name, client_version, surface, first_seen, last_seen, connections
         FROM client_connections WHERE root = ? ORDER BY last_seen DESC LIMIT ?`
      )
      .all(root, limit) as ClientConnection[];
  }

  /** The four gate counters, across every project in this store. */
  gateCounts(now = Date.now()): GateCounts {
    const since = now - 30 * DAY_MS;
    const harnessesByThread = new Map<string, Set<string>>();
    const note = (root: string, threadId: number | null, harness: string): void => {
      if (threadId === null || harness.startsWith("custom:unknown")) return;
      const key = `${root}\u0000${threadId}`;
      const set = harnessesByThread.get(key) ?? new Set<string>();
      set.add(harness);
      harnessesByThread.set(key, set);
    };
    const sessionRows = this.db
      .prepare("SELECT root, thread_id, harness FROM ingest_sessions WHERE deleted = 0 AND thread_id IS NOT NULL AND updated_at >= ?")
      .all(since) as { root: string; thread_id: number | null; harness: string }[];
    for (const row of sessionRows) note(row.root, row.thread_id, row.harness);
    const resumeRows = this.db
      .prepare("SELECT root, thread_id, harness FROM thread_events WHERE kind = 'resume' AND at >= ?")
      .all(since) as { root: string; thread_id: number | null; harness: string }[];
    for (const row of resumeRows) note(row.root, row.thread_id, row.harness);
    const crossVendorThreads = [...harnessesByThread.values()].filter((set) => set.size >= 2).length;
    const count = (sql: string, ...params: unknown[]): number =>
      (this.db.prepare(sql).get(...params) as { n: number }).n;
    return {
      cross_vendor_threads_30d: crossVendorThreads,
      handoffs_saved_30d: count(
        "SELECT COUNT(*) AS n FROM ingest_sessions WHERE deleted = 0 AND handoff = 1 AND ingested_at >= ?",
        since
      ),
      handoffs_resumed_cross_vendor_30d: count(
        `SELECT COUNT(*) AS n FROM thread_events WHERE kind = 'resume' AND at >= ? AND handoff_harness IS NOT NULL
           AND handoff_harness != harness AND at - handoff_at <= ?`,
        since,
        7 * DAY_MS
      ),
      resumes_with_prompt_30d: count(
        "SELECT COUNT(*) AS n FROM thread_events WHERE kind = 'resume' AND at >= ? AND had_prompt = 1",
        since
      ),
    };
  }

  /** Case-insensitive find-or-create; titles are redacted like all content.
      Re-using a tombstoned (deleted) title resurrects that row — clearing
      `deleted` — rather than bumping its clock while it stays deleted (which
      would attach a session to an invisible thread and re-push a tombstone with
      a newer clock). Where an older build made two threads of one title, the
      private one is used. */
  ensureThread(root: string, title: string, now = Date.now()): { id: number; title: string; created: boolean } {
    // Another program must not make the same thread between the look and the insert.
    return this.db
      .transaction(() => {
        const existing = this.findThread(root, title);
        if (existing) {
          this.db
            .prepare("UPDATE threads SET last_active = MAX(last_active + deleted, ?), deleted = 0 WHERE id = ?")
            .run(now, existing.id);
          // A resurrected thread counts as "created": it is reappearing.
          return { id: existing.id, title: existing.title, created: existing.deleted === 1 };
        }
        const cleanTitle = cleanThreadTitle(title);
        const info = this.db
          .prepare("INSERT INTO threads (root, title, created_at, last_active) VALUES (?, ?, ?, ?)")
          .run(root, cleanTitle, now, now);
        return { id: Number(info.lastInsertRowid), title: cleanTitle, created: true };
      })
      .immediate();
  }

  /** The thread with this name, deleted or not. */
  private findThread(root: string, title: string): FoundThread | null {
    return (this.db.prepare(`SELECT id, title, deleted, private FROM threads ${BY_TITLE}`).get(root, cleanThreadTitle(title)) as FoundThread | undefined) ?? null;
  }

  /** The threads a save has to do with. It goes to the one it names, or else
      where its session is already, or else, so that lineage carries on, where
      the session it continues is. */
  private threadsOfSave(root: string, { source, session }: IngestInput, sessionId: string): { goesTo: FoundThread | null; all: (FoundThread | null)[] } {
    const threadOf = (where: string, ...params: string[]): FoundThread | null =>
      (this.db
        .prepare(
          `SELECT t.id, t.title, t.deleted, t.private FROM ingest_sessions s JOIN threads t ON t.id = s.thread_id
           WHERE s.root = ? AND ${where} ORDER BY s.updated_at DESC, s.id DESC LIMIT 1`
        )
        .get(root, ...params) as FoundThread | undefined) ?? null;
    const isIn = threadOf("s.harness = ? AND s.session_id = ?", source.harness, sessionId);
    const continued = session.continues_from ? threadOf("s.session_id = ?", session.continues_from) : null;
    const named = session.thread?.trim() ? this.findThread(root, session.thread) : null;
    return { goesTo: session.thread?.trim() ? named : (isIn ?? continued), all: [named, isIn, continued] };
  }

  /** The newest automatic save where this one would go, for the debounce. */
  latestAutoBefore(root: string, input: IngestInput): IngestedSession | null {
    const { goesTo } = this.threadsOfSave(root, input, ingestSessionId(input));
    return goesTo ? this.latestAutoForThread(root, goesTo.title) : null;
  }

  /** Upsert on (root, harness, session_id): re-ingest updates with history.
      user_directives ride along as pending project-scope instruction memory.
      An automatic save that has to do with a private thread throws. */
  ingest(root: string, input: IngestInput, now = Date.now(), door: IngestDoor = "ingest_context"): IngestResult {
    return this.db.transaction(() => this.save(root, input, now, door)).immediate();
  }

  private save(root: string, input: IngestInput, now: number, door: IngestDoor): IngestResult {
    const threads = this.threadsOfSave(root, input, ingestSessionId(input));
    if (input.session.trigger === "auto" && threads.all.some((thread) => thread?.private === 1)) throw new PrivateThreadError();
    const result = this.upsertSession(root, input, now, door, threads.goesTo);
    const directives = input.session.user_directives ?? [];
    if (directives.length === 0) return result;
    const imported = this.memory.import(
      root,
      {
        ctxfile_memory_schema: MEMORY_SCHEMA_VERSION,
        source: input.source,
        scope: "project",
        complete: true,
        entries: directives.map((text) => ({ category: "instruction", text, verbatim: true, origin: "stored", date: null })),
      },
      now,
      result.threadId
    );
    return { ...result, directives: imported };
  }

  /** The id a save gets. One for another thread takes nothing out of a private
      thread: it becomes a session of its own. */
  private freeSessionId(root: string, input: IngestInput, goesTo: FoundThread | null): string {
    const named = input.session.thread?.trim();
    let id = ingestSessionId(input);
    if (!named || goesTo?.private === 1) return id;
    const isTaken = this.db.prepare(
      "SELECT 1 FROM ingest_sessions s JOIN threads t ON t.id = s.thread_id WHERE s.root = ? AND s.harness = ? AND s.session_id = ? AND s.deleted = 0 AND t.private = 1"
    );
    while (isTaken.get(root, input.source.harness, id)) id = ownSessionId(id, cleanThreadTitle(named));
    return id;
  }

  private upsertSession(root: string, input: IngestInput, now: number, door: IngestDoor, goesTo: FoundThread | null): IngestResult {
    const sessionId = this.freeSessionId(root, input, goesTo);
    // Everything ingested is redacted at write, like every other connector.
    const session = input.session;
    const summary = redact(session.summary);
    const keyDecisions = JSON.stringify(redactList(session.key_decisions));
    const filesTouched = JSON.stringify(redactList(session.files_touched));
    const openItems = JSON.stringify(redactList(session.open_items));
    const state = session.state ? redact(session.state) : null;
    const gotchas = JSON.stringify(redactList(session.gotchas ?? []));
    const artifacts = JSON.stringify(
      (session.artifacts ?? []).map((a) => ({ ref: redact(a.ref), role: redact(a.role) }))
    );
    const suggestedFirstPrompt = session.suggested_first_prompt ? redact(session.suggested_first_prompt) : null;
    // COALESCE on update: a revision that omits the transcript (e.g. a
    // retro-threading re-save) must not destroy a previously stored one.
    const transcript = session.transcript ? redact(session.transcript) : null;
    const startedAt = session.started_at ?? null;
    const endedAt = session.ended_at ?? null;
    const continuesFrom = session.continues_from ?? null;
    const handoff = session.handoff === true ? 1 : 0;
    const trigger = session.trigger === "auto" ? "auto" : "manual";
    const harnessVersion = input.source.harness_version ?? null;

    const existing = this.db
      .prepare(
        "SELECT id, revision, summary, updated_at, history, deleted, thread_id, moved_at FROM ingest_sessions WHERE root = ? AND harness = ? AND session_id = ?"
      )
      .get(root, input.source.harness, sessionId) as
      | (Pick<Row, "id" | "revision" | "summary" | "updated_at" | "deleted" | "thread_id" | "moved_at"> & { history: string })
      | undefined;
    const updatedAt = existing ? clockAfter(existing.updated_at, now) : now;

    const thread = session.thread?.trim() ? this.ensureThread(root, session.thread, updatedAt) : goesTo;
    if (thread) this.db.prepare("UPDATE threads SET last_active = MAX(last_active, ?) WHERE id = ?").run(updatedAt, thread.id);
    const threadId = thread?.id ?? null;
    const threadTitle = thread?.title ?? null;

    if (existing) {
      if (existing.deleted === 1) this.eraseText(existing.id);
      const history = existing.deleted === 1 ? [] : parseHistory(existing.history);
      if (existing.deleted === 0) history.unshift({ summary: existing.summary, updatedAt: new Date(existing.updated_at).toISOString() });
      this.db
        .prepare(
          `UPDATE ingest_sessions SET harness_version = ?, started_at = ?, ended_at = ?, summary = ?,
             key_decisions = ?, files_touched = ?, open_items = ?, thread_id = ?, continues_from = ?,
             handoff = ?, state = ?, gotchas = ?, artifacts = ?, suggested_first_prompt = ?, door = ?,
             capture_trigger = ?, transcript = COALESCE(?, transcript),
             updated_at = ?, moved_at = ?, revision = revision + 1, history = ?, deleted = 0
           WHERE id = ?`
        )
        .run(
          harnessVersion,
          startedAt,
          endedAt,
          summary,
          keyDecisions,
          filesTouched,
          openItems,
          threadId,
          continuesFrom,
          handoff,
          state,
          gotchas,
          artifacts,
          suggestedFirstPrompt,
          door,
          trigger,
          transcript,
          updatedAt,
          threadId === existing.thread_id ? existing.moved_at : updatedAt,
          JSON.stringify(history.slice(0, HISTORY_CAP)),
          existing.id
        );
      return {
        id: existing.id,
        sessionId,
        revision: existing.revision + 1,
        action: "updated",
        threadId,
        threadTitle,
      };
    }

    const info = this.db
      .prepare(
        `INSERT INTO ingest_sessions
           (root, harness, session_id, harness_version, started_at, ended_at,
            summary, key_decisions, files_touched, open_items, thread_id, continues_from,
            handoff, state, gotchas, artifacts, suggested_first_prompt, door, capture_trigger, transcript, ingested_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        root,
        input.source.harness,
        sessionId,
        harnessVersion,
        startedAt,
        endedAt,
        summary,
        keyDecisions,
        filesTouched,
        openItems,
        threadId,
        continuesFrom,
        handoff,
        state,
        gotchas,
        artifacts,
        suggestedFirstPrompt,
        door,
        trigger,
        transcript,
        now,
        now
      );
    return {
      id: Number(info.lastInsertRowid),
      sessionId,
      revision: 1,
      action: "created",
      threadId,
      threadTitle,
    };
  }

  /** Newest-first records for this project. */
  list(root: string, limit = 50): IngestedSession[] {
    const rows = this.db
      .prepare(`${SESSION_SELECT} WHERE s.root = ? AND s.deleted = 0 ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`)
      .all(root, limit) as Row[];
    return rows.map(rowToSession);
  }

  /** Newest-first records for whoever didn't name a private thread. */
  listPublic(root: string, limit = 50): IngestedSession[] {
    const rows = this.db
      .prepare(
        `${SESSION_SELECT} WHERE s.root = ? AND s.deleted = 0 AND COALESCE(t.private, 0) = 0 ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`
      )
      .all(root, limit) as Row[];
    return rows.map(rowToSession);
  }

  /** The sessions in private threads, so that nobody shows them by another way. */
  privateSessionIds(root: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT s.session_id FROM ingest_sessions s JOIN threads t ON t.id = s.thread_id WHERE s.root = ? AND t.private = 1 ORDER BY s.session_id"
      )
      .all(root) as { session_id: string }[];
    return rows.map((row) => row.session_id);
  }

  /** All threads for this project, most recently active first. */
  listThreads(root: string): ThreadSummary[] {
    const rows = this.db
      .prepare(`${THREAD_SELECT} WHERE t.root = ? AND t.deleted = 0 ORDER BY t.last_active DESC, t.id DESC`)
      .all(root) as ThreadRow[];
    return rows.map(rowToThread);
  }

  /** A thread's sessions in chronological (oldest-first) order. */
  threadSessions(root: string, threadId: number): IngestedSession[] {
    const rows = this.db
      .prepare(
        `${SESSION_SELECT} WHERE s.root = ? AND s.thread_id = ? AND s.deleted = 0 ORDER BY s.updated_at ASC, s.id ASC`
      )
      .all(root, threadId) as Row[];
    return rows.map(rowToSession);
  }

  /** The newest auto checkpoint on a thread, for the behavior-layer debounce
      (§4.2: reject unchanged checkpoints inside the window). */
  latestAutoForThread(root: string, threadTitle: string): IngestedSession | null {
    const rows = this.db
      .prepare(
        `${SESSION_SELECT}
         WHERE s.root = ? AND s.deleted = 0 AND s.capture_trigger = 'auto' AND t.title IS NOT NULL AND folded(t.title) = folded(?)
         ORDER BY s.updated_at DESC, s.id DESC LIMIT 1`
      )
      .all(root, threadTitle) as Row[];
    const row = rows[0];
    return row ? rowToSession(row) : null;
  }

  /** Marks a thread private (excluded from auto-capture) or public again. */
  setThreadPrivate(root: string, threadId: number, isPrivate: boolean, now = Date.now()): boolean {
    // Always advance last_active by at least one tick so the change carries a
    // newer clock and syncs (thread sync blobs are versioned by last_active
    // under LWW). MAX(last_active + 1, now) also moves forward when the stored
    // clock is already ahead of this device (skew after syncing from another).
    return this.db
      .transaction(() => {
        const info = this.db
          .prepare(
            "UPDATE threads SET private = ?, private_at = MAX(private_at + 1, ?), last_active = MAX(last_active + 1, ?) WHERE root = ? AND id = ? AND deleted = 0"
          )
          .run(isPrivate ? 1 : 0, now, now, root, threadId);
        if (info.changes > 0 && !isPrivate) this.shareAgain(root, threadId);
        return info.changes > 0;
      })
      .immediate();
  }

  /** What the vault got no details of while the thread was private is newer now than what it has. */
  private shareAgain(root: string, threadId: number): void {
    const others = this.db.prepare("SELECT id, harness, session_id FROM ingest_sessions WHERE thread_id = ? AND other_at > 0").all(threadId) as {
      id: number;
      harness: string;
      session_id: string;
    }[];
    const { title } = this.db.prepare("SELECT title FROM threads WHERE id = ?").get(threadId) as { title: string };
    const isTaken = this.db.prepare("SELECT 1 FROM ingest_sessions WHERE root = ? AND harness = ? AND session_id = ?");
    for (const { id, harness, session_id } of others) {
      let own = ownSessionId(session_id, title);
      while (isTaken.get(root, harness, own)) own = ownSessionId(own, title);
      this.db.prepare("UPDATE ingest_sessions SET session_id = ?, other_at = 0 WHERE id = ?").run(own, id);
    }
    this.db.prepare("UPDATE ingest_sessions SET updated_at = updated_at + 1 WHERE thread_id = ? AND moved_at > 0 AND deleted = 0").run(threadId);
    this.tasks.shareAgain(root, title);
  }

  /** Whether the (case-insensitive) titled thread is private; false when the
      thread does not exist yet. */
  threadIsPrivate(root: string, title: string): boolean {
    const found = this.findThread(root, title);
    return found !== null && found.deleted === 0 && found.private === 1;
  }

  /** Deletes one record by numeric id (as shown by `ctxfile ingest list`).
      A tombstone, not a hard delete, so the deletion syncs like any write. */
  remove(root: string, id: number, now = Date.now()): boolean {
    return this.db
      .transaction(() => {
        const row = this.db.prepare("SELECT updated_at, other_at FROM ingest_sessions WHERE root = ? AND id = ? AND deleted = 0").get(root, id) as
          | Pick<Row, "updated_at" | "other_at">
          | undefined;
        if (!row) return false;
        if (row.other_at > 0) {
          // What the vault has under this id is another session. A tombstone would remove that one.
          this.db.prepare("DELETE FROM ingest_sessions WHERE id = ?").run(id);
          return true;
        }
        this.db.prepare("UPDATE ingest_sessions SET deleted = 1, updated_at = ? WHERE id = ?").run(clockAfter(row.updated_at, now, true), id);
        this.eraseText(id);
        return true;
      })
      .immediate();
  }

  /** Of a removed session only that it is removed stays, or its text would be back once its id is used again. */
  private eraseText(id: number): void {
    this.db
      .prepare(
        `UPDATE ingest_sessions SET summary = '', key_decisions = '[]', files_touched = '[]', open_items = '[]', state = NULL,
           gotchas = '[]', artifacts = '[]', suggested_first_prompt = NULL, transcript = NULL, history = '[]' WHERE id = ?`
      )
      .run(id);
  }

  // -------------------------------------------------------------------------
  // Sync (M2): this store as a LocalBlobSource. Export serializes every record
  // (tombstones included) with its own updated-at clock as the version. Import
  // takes a session if it is newer, verbatim, and merges threads: activity by
  // activity, and what the user decided by when they decided it. Two stores
  // that sync through the same vault converge regardless of order.
  // -------------------------------------------------------------------------

  /** Everything syncable for this root, tombstones included (plus global
      memory). What is in a private thread is marked to stay on this device.
      Only what the vault knew before gets the news that it is private,
      removed, over or frozen, and nothing else with it. */
  exportSyncEntries(root: string): SyncEntry[] {
    const privateThreads = this.db.prepare("SELECT id FROM threads WHERE private = 1").all() as { id: number }[];
    const entries: SyncEntry[] = this.memory.exportSyncEntries(root, new Set(privateThreads.map(({ id }) => id)));
    const sessionRows = this.db.prepare(`${SESSION_SELECT} WHERE s.root = ?`).all(root) as Row[];
    const hidden = this.privateTitles(root);
    for (const row of sessionRows) {
      const isHidden = row.thread_title !== null && hidden.has(row.thread_title.toLowerCase());
      const naturalId = `session:${row.harness}:${row.session_id}`;
      const payload: SessionSyncPayload = {
        kind: "session",
        harness: row.harness,
        harness_version: row.harness_version,
        session_id: row.session_id,
        door: row.door,
        started_at: row.started_at,
        ended_at: row.ended_at,
        summary: row.summary,
        key_decisions: parseList(row.key_decisions),
        files_touched: parseList(row.files_touched),
        open_items: parseList(row.open_items),
        thread_title: row.thread_title,
        continues_from: row.continues_from,
        handoff: row.handoff === 1,
        state: row.state,
        gotchas: parseList(row.gotchas),
        artifacts: parseArtifacts(row.artifacts),
        suggested_first_prompt: row.suggested_first_prompt,
        transcript: row.transcript,
        trigger: row.capture_trigger === "auto" ? "auto" : "manual",
        ingested_at: row.ingested_at,
        updated_at: row.updated_at,
        revision: row.revision,
        deleted: row.deleted === 1,
      };
      if (row.deleted === 1) {
        entries.push({ naturalId, version: row.updated_at, deleted: true, payload: encode(tombstone(payload, isHidden ? "removed" : undefined)), onlyWith: naturalId });
      } else if (isHidden) {
        // Only from its old thread it has to go, if the vault still has it there.
        entries.push({
          naturalId,
          version: Math.max(row.updated_at, row.other_at),
          deleted: true,
          payload: encode(tombstone(payload, "moved")),
          onlyWith: naturalId,
          onlyOver: row.moved_at,
        });
      } else {
        entries.push({ naturalId, version: row.updated_at, deleted: false, payload: encode(payload) });
      }
    }
    // Of two threads with one place in the vault, the last one counts.
    const threadRows = this.db.prepare("SELECT * FROM threads WHERE root = ? ORDER BY private, id").all(root) as {
      title: string;
      status: string;
      tags: string;
      created_at: number;
      last_active: number;
      deleted: number;
      private: number;
      private_at: number;
    }[];
    for (const row of threadRows) {
      const payload: ThreadSyncPayload = {
        kind: "thread",
        title: row.title,
        status: row.status,
        tags: parseList(row.tags),
        created_at: row.created_at,
        last_active: row.last_active,
        deleted: row.deleted === 1,
        private: row.private === 1,
        private_at: markedAt(row),
      };
      const naturalId = `thread:${row.title.toLowerCase()}`;
      entries.push({
        naturalId,
        version: row.last_active,
        deleted: row.deleted === 1,
        merges: true,
        payload: textEncoder.encode(JSON.stringify(payload)),
        ...(row.private === 1 ? { onlyWith: naturalId } : {}),
      });
    }
    entries.push(...this.tasks.exportSyncEntries(root, hidden), ...this.tasks.exportFreezeEntries(root, hidden));
    return entries;
  }

  /** Lowercased, as in the vault's ids. */
  privateTitles(root: string): Set<string> {
    const rows = this.db.prepare("SELECT title FROM threads WHERE root = ? AND private = 1").all(root) as { title: string }[];
    return new Set(rows.map(({ title }) => title.toLowerCase()));
  }

  /** Applies decrypted sync entries; returns how many changed local state.
      Content was redacted before it was first stored, and blobs are
      AEAD-authenticated, so imports apply verbatim. One write transaction, or
      a decision made meanwhile in another process would be overwritten by
      what was read before it. */
  importSyncEntries(root: string, entries: SyncEntry[]): number {
    const parsed = entries.flatMap(({ payload, blobId, version }) => {
      const value = parseSyncPayload(payload);
      return value ? [{ payload: value, blobId, version }] : [];
    });
    return this.db
      .transaction(() => {
        // A private thread that was never here is none of this computer's business, whatever the vault still has of it.
        const unheard = new Set(
          parsed.flatMap(({ payload }) => (payload.kind === "thread" && payload.private === true && !this.findThread(root, payload.title) ? [payload.title.toLowerCase()] : []))
        );
        const incoming = parsed.filter(({ payload }) => !unheard.has(threadNameOf(payload)?.toLowerCase() ?? ""));
        let applied = 0;
        // Threads first: a session's ensureThread would otherwise create a bare
        // thread, and its activity would count before what the thread itself says.
        for (const { payload } of incoming) {
          if (payload.kind === "thread") applied += this.applyThreadPayload(root, payload);
        }
        for (const { payload } of incoming) {
          if (payload.kind === "session") applied += this.applySessionPayload(root, payload);
          else if (payload.kind === "memory") applied += this.memory.applySyncPayload(root, payload);
          else if (payload.kind === "task") applied += this.tasks.applySyncPayload(root, payload);
          else if (payload.kind === "task_freeze") applied += this.tasks.applyFreezePayload(root, payload);
        }
        this.tasks.endFrozenTasks(root);
        const agree = this.db.prepare("INSERT OR REPLACE INTO sync_agreed (root, blob_id, version) VALUES (?, ?, ?)");
        for (const { payload, blobId, version } of incoming) {
          if (blobId !== undefined && isMerged(payload)) agree.run(root, blobId, version);
        }
        return applied;
      })
      .immediate();
  }

  /** This store, adapted to the SyncClient contract for one root. */
  syncSource(root: string): LocalBlobSource {
    return {
      snapshot: async () => this.exportSyncEntries(root),
      apply: async (entries) => this.importSyncEntries(root, entries),
      classify: (payload) => {
        const kind = syncPayloadKind(payload);
        return { known: kind !== null && (SYNC_PAYLOAD_KINDS as readonly string[]).includes(kind), kind };
      },
      skipped: async () => this.skippedBlobs(),
      recordSkipped: async (entries) => this.recordSkippedBlobs(entries),
      takeConflicts: () => this.tasks.takeConflicts(),
      agreed: async () => {
        const rows = this.db.prepare("SELECT blob_id, version FROM sync_agreed WHERE root = ?").all(root) as { blob_id: string; version: number }[];
        return new Map(rows.map((row) => [row.blob_id, row.version]));
      },
      markSending: async ({ payload }) => this.tasks.markSending(root, payload),
      markSynced: async (entries) => {
        // Another process may have gone further by now, so this only moves forward.
        const agree = this.db.prepare(
          `INSERT INTO sync_agreed (root, blob_id, version) VALUES (?, ?, ?)
           ON CONFLICT (root, blob_id) DO UPDATE SET version = MAX(version, excluded.version)`
        );
        for (const { naturalId, version, blobId } of entries) {
          if (naturalId.startsWith("task:")) this.tasks.markSynced(root, naturalId.slice("task:".length), version);
          else if (blobId !== undefined) agree.run(root, blobId, version);
        }
      },
    };
  }

  /** Blobs this build downloaded and could not use. Rows for kinds it now
      understands (after an upgrade) are dropped, so those blobs sync again. */
  private skippedBlobs(): Map<string, number> {
    const rows = this.db.prepare("SELECT blob_id, version, kind FROM sync_skipped").all() as {
      blob_id: string;
      version: number;
      kind: string | null;
    }[];
    const map = new Map<string, number>();
    for (const row of rows) {
      if (row.kind !== null && (SYNC_PAYLOAD_KINDS as readonly string[]).includes(row.kind)) {
        this.db.prepare("DELETE FROM sync_skipped WHERE blob_id = ?").run(row.blob_id);
        continue;
      }
      map.set(row.blob_id, row.version);
    }
    return map;
  }

  private recordSkippedBlobs(entries: { blobId: string; version: number; kind: string | null }[]): void {
    const insert = this.db.prepare(
      `INSERT INTO sync_skipped (blob_id, version, kind) VALUES (?, ?, ?)
       ON CONFLICT (blob_id) DO UPDATE SET version = MAX(version, excluded.version), kind = excluded.kind`
    );
    for (const entry of entries) insert.run(entry.blobId, entry.version, entry.kind);
  }

  /** The thread goes by its latest activity, the private mark by when it was
      last set. Otherwise a device that went on in the thread without knowing
      about the mark would make it public again everywhere. Whatever the vault's
      record lacks or has older goes out again: the thread's clock then moves
      past that record, even if nobody was active in the thread. */
  private applyThreadPayload(root: string, payload: ThreadSyncPayload): number {
    const existing = this.db
      .prepare(`SELECT id, status, tags, last_active, deleted, private, private_at FROM threads ${BY_TITLE}`)
      .get(root, payload.title) as ThreadClocks | undefined;
    const theirs = { private: payload.private ? 1 : 0, private_at: markedAt(payload) };
    const own = existing ? { private: existing.private, private_at: markedAt(existing) } : { private: 0, private_at: 0 };
    // An older build says only that a thread is private, not since when. That
    // tells us nothing new about one that is private here as well.
    const undated = !(payload.private_at ?? 0);
    const later = theirs.private_at > own.private_at && !(undated && own.private === 1);
    // Set at the very same time, private wins.
    const adopts = later || (theirs.private_at === own.private_at && theirs.private > own.private);
    const mark = adopts ? theirs : own;
    const outdated = mark.private !== theirs.private || mark.private_at !== (payload.private_at ?? 0);
    const lastActive = Math.max(existing?.last_active ?? 0, payload.last_active + (outdated ? 1 : 0));
    const record = { status: payload.status, tags: JSON.stringify(payload.tags), deleted: payload.deleted ? 1 : 0 };
    if (!existing) {
      this.db
        .prepare("INSERT INTO threads (root, title, status, tags, created_at, last_active, deleted, private, private_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(root, payload.title, record.status, record.tags, payload.created_at, lastActive, record.deleted, mark.private, mark.private_at);
      return 1;
    }
    // Where both were active at the very same time, the vault decides.
    const kept = payload.last_active >= existing.last_active ? record : existing;
    this.db
      .prepare("UPDATE threads SET status = ?, tags = ?, deleted = ?, last_active = ?, private = ?, private_at = ? WHERE id = ?")
      .run(kept.status, kept.tags, kept.deleted, lastActive, mark.private, mark.private_at, existing.id);
    if (existing.private === 1 && mark.private === 0) this.shareAgain(root, existing.id);
    const same = kept.status === existing.status && kept.tags === existing.tags && kept.deleted === existing.deleted;
    return adopts || payload.last_active > existing.last_active || !same ? 1 : 0;
  }

  private applySessionPayload(root: string, received: SessionSyncPayload): number {
    // Older versions send the whole text along with the news that it was removed.
    const payload = received.deleted ? tombstone(received) : received;
    const existing = this.db
      .prepare(
        `SELECT s.id, s.updated_at, s.thread_id, s.deleted, t.private FROM ingest_sessions s LEFT JOIN threads t ON t.id = s.thread_id
         WHERE s.root = ? AND s.harness = ? AND s.session_id = ?`
      )
      .get(root, payload.harness, payload.session_id) as (Pick<Row, "id" | "updated_at" | "thread_id" | "deleted"> & { private: number | null }) | undefined;
    if (existing && payload.updated_at <= existing.updated_at) return 0;
    const gone = payload.deleted ? payload.gone : undefined;
    if (existing?.private === 1 && existing.deleted === 0 && gone !== "removed") {
      const isSame = payload.thread_title !== null && this.findThread(root, payload.thread_title)?.id === existing.thread_id;
      // From another thread, it says nothing about the one in the private thread here.
      if (!isSame) {
        if (gone === undefined) this.db.prepare("UPDATE ingest_sessions SET other_at = MAX(other_at, ?) WHERE id = ?").run(payload.updated_at, existing.id);
        return 0;
      }
    }
    // What was removed stays where it is known to be: its record doesn't name a private thread.
    const stays = payload.deleted ? (existing?.thread_id ?? null) : null;
    const threadId = payload.thread_title ? this.ensureThread(root, payload.thread_title, payload.updated_at).id : stays;
    if (existing?.deleted === 1 || (existing && payload.deleted)) this.eraseText(existing.id);
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO ingest_sessions
             (root, harness, session_id, harness_version, started_at, ended_at,
              summary, key_decisions, files_touched, open_items, thread_id, continues_from,
              handoff, state, gotchas, artifacts, suggested_first_prompt, door, capture_trigger,
              transcript, ingested_at, updated_at, revision, deleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          root,
          payload.harness,
          payload.session_id,
          payload.harness_version,
          payload.started_at,
          payload.ended_at,
          payload.summary,
          JSON.stringify(payload.key_decisions),
          JSON.stringify(payload.files_touched),
          JSON.stringify(payload.open_items),
          threadId,
          payload.continues_from,
          payload.handoff ? 1 : 0,
          payload.state,
          JSON.stringify(payload.gotchas),
          JSON.stringify(payload.artifacts),
          payload.suggested_first_prompt,
          payload.door,
          payload.trigger === "auto" ? "auto" : "manual",
          payload.transcript ?? null,
          payload.ingested_at,
          payload.updated_at,
          payload.revision,
          payload.deleted ? 1 : 0
        );
      return 1;
    }
    this.db
      .prepare(
        `UPDATE ingest_sessions SET harness_version = ?, started_at = ?, ended_at = ?, summary = ?,
           key_decisions = ?, files_touched = ?, open_items = ?, thread_id = ?, continues_from = ?,
           handoff = ?, state = ?, gotchas = ?, artifacts = ?, suggested_first_prompt = ?, door = ?,
           capture_trigger = ?, transcript = COALESCE(?, transcript), updated_at = ?, other_at = 0, revision = ?, deleted = ?
         WHERE id = ?`
      )
      .run(
        payload.harness_version,
        payload.started_at,
        payload.ended_at,
        payload.summary,
        JSON.stringify(payload.key_decisions),
        JSON.stringify(payload.files_touched),
        JSON.stringify(payload.open_items),
        threadId,
        payload.continues_from,
        payload.handoff ? 1 : 0,
        payload.state,
        JSON.stringify(payload.gotchas),
        JSON.stringify(payload.artifacts),
        payload.suggested_first_prompt,
        payload.door,
        payload.trigger === "auto" ? "auto" : "manual",
        payload.transcript ?? null,
        payload.updated_at,
        payload.revision,
        payload.deleted ? 1 : 0,
        existing.id
      );
    return 1;
  }

  mapRows(now: number, present: (task: TaskRecord) => TaskRecord): MapRows {
    const threads = this.db
      .prepare("SELECT id, root, title, last_active AS at FROM threads WHERE deleted = 0 AND private = 0 ORDER BY last_active DESC, id DESC")
      .all() as MapRows["threads"];
    const entries = this.db
      .prepare(
        `SELECT s.id, s.thread_id AS threadId, s.harness, s.session_id AS sessionId, s.summary, s.key_decisions AS decisions, s.updated_at AS at
         FROM ingest_sessions s JOIN threads t ON t.id = s.thread_id AND t.root = s.root
         WHERE s.deleted = 0 AND t.deleted = 0 AND t.private = 0 ORDER BY s.updated_at DESC, s.id DESC`
      )
      .all() as (Omit<MapRows["entries"][number], "decisions"> & { decisions: string })[];
    const facts = this.db
      .prepare(
        `SELECT m.id, m.root, m.text, m.status, m.sources, m.updated_at AS at FROM memories m LEFT JOIN threads t ON t.id = m.thread_id
         WHERE m.deleted = 0 AND COALESCE(t.private, 0) = 0 ORDER BY m.updated_at DESC, m.id DESC`
      )
      .all() as (Omit<MapRows["facts"][number], "sources"> & { sources: string })[];
    return {
      threads,
      entries: entries.map((row) => ({ ...row, decisions: parseList(row.decisions) })),
      facts: facts.map((row) => ({ ...row, sources: parseList(row.sources) })),
      tasks: this.tasks.listEverywhere(now, present).map(({ root, task }) => ({ root, at: task.updated_at, task })),
    };
  }

  close(): void {
    this.db.close();
  }
}

/** When a thread became private or public. Builds that don't keep the time
    say only that it is private, which then counts as of its last activity. */
function markedAt(thread: { private?: boolean | number; private_at?: number; last_active: number }): number {
  const at = thread.private_at;
  if (typeof at === "number" && Number.isFinite(at) && at > 0) return at;
  return thread.private ? thread.last_active : 0;
}

function encode(payload: SessionSyncPayload): Uint8Array {
  return textEncoder.encode(JSON.stringify(payload));
}

/** An entry that is gone says only that, and never the name of a private thread. */
function tombstone(payload: SessionSyncPayload, gone?: SessionSyncPayload["gone"]): SessionSyncPayload {
  return {
    ...payload,
    ...(gone ? { thread_title: null, continues_from: null, deleted: true, gone } : {}),
    summary: "",
    key_decisions: [],
    files_touched: [],
    open_items: [],
    state: null,
    gotchas: [],
    artifacts: [],
    suggested_first_prompt: null,
    transcript: null,
  };
}

/** Records that are merged field by field, so each version of them counts. */
function isMerged({ kind }: SyncPayload): boolean {
  return kind === "thread" || kind === "task_freeze" || kind === "memory";
}

function parseHistory(json: string): { summary: string; updatedAt: string }[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed)
      ? (parsed as { summary: string; updatedAt: string }[]).filter(
          (h) => typeof h?.summary === "string" && typeof h?.updatedAt === "string"
        )
      : [];
  } catch {
    return [];
  }
}
