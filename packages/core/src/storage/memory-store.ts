import type Database from "better-sqlite3";
import {
  buildContextMemory,
  GLOBAL_MEMORY_ROOT,
  initialMemoryStatus,
  MEMORY_CATEGORIES,
  memoryId,
  type ContextMemory,
  type MemoryCategory,
  type MemoryImportResult,
  type MemoryInput,
  type MemoryOrigin,
  type MemoryRecord,
  type MemoryScope,
  type MemoryStatus,
} from "../memory.js";
import { redactContent } from "../redact.js";
import { setUp } from "./database.js";
import type { SyncEntry } from "../sync/client.js";
import type { MemorySyncPayload } from "../sync/payload.js";

/**
 * Persistence for imported memory, in the same SQLite file as sessions and
 * threads (the IngestStore owns the connection and hands it here). Global
 * memories live under GLOBAL_MEMORY_ROOT; project memories under their root.
 * Rejection is a tombstone so it syncs, and so a later re-import of the same
 * fact cannot quietly bring it back. What the user decided has its own time,
 * so that hearing of the same fact again on another device can't either.
 */

export type { MemoryImportResult } from "../memory.js";

export type MemoryListScope = MemoryScope | "all";
export type MemoryListStatus = MemoryStatus | "all";

interface MemoryRow {
  id: number;
  root: string;
  memory_id: string;
  category: string;
  text: string;
  verbatim: number;
  origin: string;
  date: string | null;
  project: string | null;
  status: string;
  sources: string;
  seen_count: number;
  created_at: number;
  updated_at: number;
  deleted: number;
  /** When the user last approved or rejected it; 0 when they never did. */
  decided_at: number;
  /** The thread it was said in, if it is known from nowhere else. */
  thread_id: number | null;
}

type Decision = Pick<MemoryRow, "decided_at" | "deleted" | "status">;

/** Which of two decisions holds: the later one. At the same time, or without a
    time from an older build, no goes before yes and yes before nothing. */
function holding(own: Decision, theirs: Decision): Decision {
  const weight = ({ deleted, status }: Decision): number => (deleted === 1 ? 2 : status === "active" ? 1 : 0);
  const isTheirs = theirs.decided_at === own.decided_at ? weight(theirs) > weight(own) : theirs.decided_at > own.decided_at;
  return isTheirs ? theirs : own;
}

/** An older build says only that something was rejected, which it was by its last change. */
function decisionOf(payload: MemorySyncPayload): Decision {
  const at = Number.isFinite(payload.decided_at) ? (payload.decided_at ?? 0) : 0;
  return {
    decided_at: at > 0 || !payload.deleted ? at : payload.updated_at,
    deleted: payload.deleted ? 1 : 0,
    status: payload.status === "pending" ? "pending" : "active",
  };
}

/** Not said in a thread that is private now. */
const IS_PUBLIC = "NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = memories.thread_id AND t.private = 1)";

const textEncoder = new TextEncoder();

/** Steers a terminal, turns the order of letters around, or spells out words nobody sees. People approve a
    memory by reading it. The joiners that some languages and emoji are written with stay. */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;

/** Hidden characters go first, since one inside a secret would keep it from being recognized. */
function clean(text: string): string {
  return redactContent(text.replace(HIDDEN, "")).text;
}

function parseSources(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function toCategory(value: string): MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(value) ? (value as MemoryCategory) : "fact";
}

function rowToRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    root: row.root,
    scope: row.root === GLOBAL_MEMORY_ROOT ? "global" : "project",
    memoryId: row.memory_id,
    category: toCategory(row.category),
    text: row.text,
    verbatim: row.verbatim === 1,
    origin: row.origin === "stored" ? "stored" : "inferred",
    date: row.date,
    project: row.project,
    status: row.status === "pending" ? "pending" : "active",
    sources: parseSources(row.sources),
    seenCount: row.seen_count,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function scopeRoot(root: string, scope: MemoryScope): string {
  return scope === "global" ? GLOBAL_MEMORY_ROOT : root;
}

export class MemoryStore {
  constructor(private readonly db: Database.Database) {
    setUp(db, () => this.createTables());
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        category TEXT NOT NULL,
        text TEXT NOT NULL,
        verbatim INTEGER NOT NULL DEFAULT 0,
        origin TEXT NOT NULL DEFAULT 'inferred',
        date TEXT,
        project TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        sources TEXT NOT NULL DEFAULT '[]',
        seen_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (root, memory_id)
      );
      CREATE INDEX IF NOT EXISTS idx_memories_root_status ON memories (root, deleted, status);
    `);
    const columns = new Set((this.db.prepare("PRAGMA table_info(memories)").all() as { name: string }[]).map(({ name }) => name));
    if (!columns.has("decided_at")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN decided_at INTEGER NOT NULL DEFAULT 0");
      this.db.exec("UPDATE memories SET decided_at = updated_at WHERE deleted = 1");
    }
    if (!columns.has("thread_id")) this.db.exec("ALTER TABLE memories ADD COLUMN thread_id INTEGER");
  }

  /** Upserts a validated batch. Same fact again = merge (sources, seen count,
      stronger origin), never a duplicate; status is preserved on merge.
      `saidIn` is the thread it comes from: while that is private, what is known
      from nowhere else stays on this computer. */
  import(root: string, input: MemoryInput, now = Date.now(), saidIn: number | null = null): MemoryImportResult {
    const target = scopeRoot(root, input.scope);
    const harness = input.source.harness;
    const result: MemoryImportResult = { created: 0, merged: 0, pending: 0, skippedRejected: 0 };
    const select = this.db.prepare(
      "SELECT id, verbatim, origin, date, sources, deleted, thread_id FROM memories WHERE root = ? AND memory_id = ?"
    );
    const insert = this.db.prepare(
      `INSERT INTO memories (root, memory_id, category, text, verbatim, origin, date, project, status, sources, created_at, updated_at, thread_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const update = this.db.prepare(
      `UPDATE memories SET verbatim = ?, origin = ?, date = ?, sources = ?, seen_count = seen_count + 1,
         updated_at = MAX(updated_at + 1, ?), thread_id = ? WHERE id = ?`
    );
    const isPrivate = saidIn !== null && this.db.prepare("SELECT 1 FROM threads WHERE id = ? AND private = 1").get(saidIn) !== undefined;
    const apply = this.db.transaction(() => {
      for (const entry of input.entries) {
        const text = clean(entry.text);
        const project = entry.project ? clean(entry.project) : null;
        const id = memoryId(input.scope, entry.category, text);
        const existing = select.get(target, id) as
          | Pick<MemoryRow, "id" | "verbatim" | "origin" | "date" | "sources" | "deleted" | "thread_id">
          | undefined;
        if (existing?.deleted === 1) {
          result.skippedRejected += 1;
          continue;
        }
        if (existing) {
          const sources = parseSources(existing.sources);
          if (!sources.includes(harness)) sources.push(harness);
          const origin: MemoryOrigin = existing.origin === "stored" || entry.origin === "stored" ? "stored" : "inferred";
          update.run(
            existing.verbatim === 1 || entry.verbatim ? 1 : 0,
            origin,
            existing.date ?? entry.date,
            JSON.stringify(sources),
            now,
            isPrivate || saidIn === existing.thread_id ? existing.thread_id : null,
            existing.id
          );
          result.merged += 1;
          continue;
        }
        const status = initialMemoryStatus(entry.category);
        insert.run(
          target,
          id,
          entry.category,
          text,
          entry.verbatim ? 1 : 0,
          entry.origin,
          entry.date,
          project,
          status,
          JSON.stringify([harness]),
          now,
          now,
          saidIn
        );
        result.created += 1;
        if (status === "pending") result.pending += 1;
      }
    });
    apply();
    return result;
  }

  /** Live (non-rejected) memories visible from this root: its project scope
      and/or the global scope. */
  list(root: string, options: { scope?: MemoryListScope; status?: MemoryListStatus; withPrivate?: boolean } = {}): MemoryRecord[] {
    const scope = options.scope ?? "all";
    const status = options.status ?? "all";
    const roots = scope === "global" ? [GLOBAL_MEMORY_ROOT] : scope === "project" ? [root] : [GLOBAL_MEMORY_ROOT, root];
    const placeholders = roots.map(() => "?").join(", ");
    const statusClause = (status === "all" ? "" : " AND status = ?") + (options.withPrivate === false ? ` AND ${IS_PUBLIC}` : "");
    const params: string[] = status === "all" ? roots : [...roots, status];
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE root IN (${placeholders}) AND deleted = 0${statusClause} ORDER BY created_at ASC, id ASC`
      )
      .all(...params) as MemoryRow[];
    return rows.map(rowToRecord);
  }

  pendingCount(root: string, withPrivate = true): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM memories WHERE root IN (?, ?) AND deleted = 0 AND status = 'pending'${withPrivate ? "" : ` AND ${IS_PUBLIC}`}`)
      .get(GLOBAL_MEMORY_ROOT, root) as { n: number };
    return row.n;
  }

  /** Approves one pending memory visible from this root. */
  approve(root: string, id: number, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `UPDATE memories SET status = 'active', decided_at = MAX(decided_at + 1, ?), updated_at = MAX(updated_at + 1, ?)
           WHERE id = ? AND root IN (?, ?) AND deleted = 0 AND status = 'pending'`
        )
        .run(now, now, id, GLOBAL_MEMORY_ROOT, root).changes > 0
    );
  }

  approveAllPending(root: string, now = Date.now()): number {
    return this.db
      .prepare(
        `UPDATE memories SET status = 'active', decided_at = MAX(decided_at + 1, ?), updated_at = MAX(updated_at + 1, ?)
         WHERE root IN (?, ?) AND deleted = 0 AND status = 'pending'`
      )
      .run(now, now, GLOBAL_MEMORY_ROOT, root).changes;
  }

  /** Changes how one memory visible from this root is written. Only as far as
      its identity ignores (case, spaces, the final punctuation): with any
      other text it would be a different memory. */
  reword(root: string, id: number, text: string, now = Date.now()): boolean {
    const row = this.db.prepare("SELECT * FROM memories WHERE id = ? AND root IN (?, ?) AND deleted = 0").get(id, GLOBAL_MEMORY_ROOT, root) as MemoryRow | undefined;
    if (!row) return false;
    const { scope, category } = rowToRecord(row);
    const next = clean(text);
    if (memoryId(scope, category, next) !== row.memory_id) return false;
    this.db.prepare("UPDATE memories SET text = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?").run(next, now, id);
    return true;
  }

  /** Rejects (tombstones) one memory visible from this root, pending or active. */
  reject(root: string, id: number, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `UPDATE memories SET deleted = 1, decided_at = MAX(decided_at + 1, ?), updated_at = MAX(updated_at + 1, ?)
           WHERE id = ? AND root IN (?, ?) AND deleted = 0`
        )
        .run(now, now, id, GLOBAL_MEMORY_ROOT, root).changes > 0
    );
  }

  /** The `memory` block for this root's snapshots; undefined when empty. */
  contextMemory(root: string, withPrivate = true): ContextMemory | undefined {
    return buildContextMemory(
      this.list(root, { scope: "global", status: "active", withPrivate }),
      this.list(root, { scope: "project", status: "active", withPrivate }),
      this.pendingCount(root, withPrivate)
    );
  }

  // -------------------------------------------------------------------------
  // Sync: global memories ride every vault this device syncs; project
  // memories ride their own root's vault. Imports route by payload scope.
  // -------------------------------------------------------------------------

  /** `hidden` are the private threads: what was said only there stays on this
      device, unless the vault knew it before. */
  exportSyncEntries(root: string, hidden: ReadonlySet<number> = new Set()): SyncEntry[] {
    const rows = this.db
      .prepare("SELECT * FROM memories WHERE root IN (?, ?)")
      .all(GLOBAL_MEMORY_ROOT, root) as MemoryRow[];
    return rows.map((row) => {
      const record = rowToRecord(row);
      const payload: MemorySyncPayload = {
        kind: "memory",
        scope: record.scope,
        memory_id: row.memory_id,
        category: record.category,
        text: row.text,
        verbatim: row.verbatim === 1,
        origin: record.origin,
        date: row.date,
        project: row.project,
        status: record.status,
        sources: record.sources,
        seen_count: row.seen_count,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deleted: row.deleted === 1,
        decided_at: row.decided_at,
      };
      const naturalId = `memory:${record.scope}:${row.memory_id}`;
      return {
        naturalId,
        version: row.updated_at,
        deleted: row.deleted === 1,
        merges: true,
        payload: textEncoder.encode(JSON.stringify(payload)),
        ...(row.thread_id !== null && hidden.has(row.thread_id) ? { onlyWith: naturalId } : {}),
      };
    });
  }

  /** Merges one decrypted memory payload: the fact by its last change, and what
      the user decided by when they decided it. Whatever the vault's record
      lacks or has older goes out again. Returns 1 when local state changed. */
  applySyncPayload(root: string, payload: MemorySyncPayload): number {
    const target = scopeRoot(root, payload.scope === "global" ? "global" : "project");
    const existing = this.db.prepare("SELECT * FROM memories WHERE root = ? AND memory_id = ?").get(target, payload.memory_id) as MemoryRow | undefined;
    const theirs = decisionOf(payload);
    const decision = existing ? holding(existing, theirs) : theirs;
    const isOutdated =
      decision.decided_at !== (payload.decided_at ?? 0) || decision.deleted !== theirs.deleted || decision.status !== theirs.status;
    const updatedAt = Math.max(existing?.updated_at ?? 0, payload.updated_at + (isOutdated ? 1 : 0));
    if (existing && payload.updated_at < existing.updated_at) {
      this.db
        .prepare("UPDATE memories SET status = ?, deleted = ?, decided_at = ?, updated_at = ? WHERE id = ?")
        .run(decision.status, decision.deleted, decision.decided_at, updatedAt, existing.id);
      return decision === theirs ? 1 : 0;
    }
    const values = [
      toCategory(payload.category),
      payload.text,
      payload.verbatim ? 1 : 0,
      payload.origin === "stored" ? "stored" : "inferred",
      payload.date,
      payload.project,
      decision.status,
      JSON.stringify(payload.sources),
      payload.seen_count,
      payload.created_at,
      updatedAt,
      decision.deleted,
      decision.decided_at,
    ];
    if (existing) {
      this.db
        .prepare(
          `UPDATE memories SET category = ?, text = ?, verbatim = ?, origin = ?, date = ?, project = ?, status = ?,
             sources = ?, seen_count = ?, created_at = ?, updated_at = ?, deleted = ?, decided_at = ? WHERE id = ?`
        )
        .run(...values, existing.id);
      return decision === theirs || payload.updated_at > existing.updated_at ? 1 : 0;
    }
    this.db
      .prepare(
        `INSERT INTO memories (category, text, verbatim, origin, date, project, status, sources, seen_count,
           created_at, updated_at, deleted, decided_at, root, memory_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(...values, target, payload.memory_id);
    return 1;
  }
}
