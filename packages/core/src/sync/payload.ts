import type { IngestArtifact, IngestedSession, ThreadSummary } from "../ingest.js";
import { cleanMemoryText, MEMORY_CATEGORIES, type MemoryCategory, type MemoryRecord } from "../memory.js";
import { parseTaskRecord, type TaskRecord } from "../tasks.js";

/**
 * The plaintext shapes that travel inside encrypted sync blobs, shared by the
 * local store (export/import) and the relay (which reconstructs a vault view
 * from decrypted payloads to serve the MCP tools in Standard mode).
 * Every payload carries its own natural identity, so applies are
 * order-independent and never depend on relay-visible ids.
 */

export interface SessionSyncPayload {
  kind: "session";
  harness: string;
  harness_version: string | null;
  session_id: string;
  door: string;
  started_at: string | null;
  ended_at: string | null;
  summary: string;
  key_decisions: string[];
  files_touched: string[];
  open_items: string[];
  thread_title: string | null;
  continues_from: string | null;
  handoff: boolean;
  state: string | null;
  gotchas: string[];
  artifacts: IngestArtifact[];
  suggested_first_prompt: string | null;
  /** Opt-in full conversation text; absent in pre-transcript payloads. */
  transcript?: string | null;
  /** Behavior-layer provenance; absent in pre-v1 payloads means manual. */
  trigger?: "auto" | "manual";
  ingested_at: number;
  updated_at: number;
  revision: number;
  deleted: boolean;
  /** Of a session that isn't in the vault any more: whether the user removed it
      from a private thread, or it moved to one and lives on there. */
  gone?: "removed" | "moved";
}

export interface ThreadSyncPayload {
  kind: "thread";
  title: string;
  status: string;
  tags: string[];
  created_at: number;
  last_active: number;
  deleted: boolean;
  /** Local auto-capture exclusion, synced so it holds across devices. Absent
      in pre-v1 payloads means public. */
  private?: boolean;
  /** When the thread last became private or public, in ms. The latest wins,
      whatever else happened in the thread. Absent from older builds. */
  private_at?: number;
}

/** `ctxfile tasks freeze` for one thread, as its own record: the latest
    freeze and unfreeze times, versioned by whichever is later. It syncs apart
    from the thread record, so ordinary activity on the thread (which wins
    last-write-wins there) can never carry a freeze away. */
export interface TaskFreezeSyncPayload {
  kind: "task_freeze";
  thread: string;
  frozen_at: number;
  unfrozen_at: number;
}

export function freezePayloadFrozen(p: Pick<TaskFreezeSyncPayload, "frozen_at" | "unfrozen_at">): boolean {
  return p.frozen_at > p.unfrozen_at;
}

/** One imported memory. `scope` routes it on apply: global memories land in
    the device's person-level store whichever vault carried them. */
export interface MemorySyncPayload {
  kind: "memory";
  scope: "global" | "project";
  memory_id: string;
  category: string;
  text: string;
  verbatim: boolean;
  origin: "stored" | "inferred";
  date: string | null;
  project: string | null;
  status: "pending" | "active";
  sources: string[];
  seen_count: number;
  created_at: number;
  updated_at: number;
  deleted: boolean;
  /** When the user last approved or rejected it, in ms; 0 when they never did.
      The latest wins, whatever else happened to it. Absent from older builds. */
  decided_at?: number;
}

/** One cross-agent task: the full record, exactly as the local store keeps it. */
export type TaskSyncPayload = { kind: "task" } & TaskRecord;

const textDecoder = new TextDecoder();

export type SyncPayload = SessionSyncPayload | ThreadSyncPayload | MemorySyncPayload | TaskSyncPayload | TaskFreezeSyncPayload;

/** Payload kinds this build understands. A device skips (and remembers) blobs
    of any other kind instead of downloading them again on every sync. */
export const SYNC_PAYLOAD_KINDS = ["session", "thread", "memory", "task", "task_freeze"] as const;

/** The kind field of a decrypted payload, or null when it is not JSON. */
export function syncPayloadKind(payload: Uint8Array): string | null {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(payload));
    if (typeof parsed !== "object" || parsed === null) return null;
    const kind = (parsed as { kind?: unknown }).kind;
    return typeof kind === "string" ? kind : null;
  } catch {
    return null;
  }
}

export function parseSyncPayload(payload: Uint8Array): SyncPayload | null {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(payload));
    if (typeof parsed !== "object" || parsed === null) return null;
    const kind = (parsed as { kind?: unknown }).kind;
    if (kind === "task") {
      const task = parseTaskRecord(parsed);
      return task ? { kind: "task", ...task } : null;
    }
    if (kind === "task_freeze") {
      const p = parsed as Partial<TaskFreezeSyncPayload>;
      const ok =
        typeof p.thread === "string" &&
        p.thread.length <= 400 &&
        typeof p.frozen_at === "number" &&
        Number.isFinite(p.frozen_at) &&
        typeof p.unfrozen_at === "number" &&
        Number.isFinite(p.unfrozen_at);
      return ok ? { kind: "task_freeze", thread: p.thread as string, frozen_at: p.frozen_at as number, unfrozen_at: p.unfrozen_at as number } : null;
    }
    return kind === "session" || kind === "thread" || kind === "memory" ? (parsed as SyncPayload) : null;
  } catch {
    return null;
  }
}

export function sessionPayloadToIngestedSession(payload: SessionSyncPayload, id: number, root = "vault"): IngestedSession {
  return {
    id,
    root,
    harness: payload.harness,
    harnessVersion: payload.harness_version,
    sessionId: payload.session_id,
    reportedBy: "agent",
    door: payload.door === "save_session" ? "save_session" : "ingest_context",
    trigger: payload.trigger === "auto" ? "auto" : "manual",
    startedAt: payload.started_at,
    endedAt: payload.ended_at,
    summary: payload.summary,
    keyDecisions: payload.key_decisions,
    filesTouched: payload.files_touched,
    openItems: payload.open_items,
    threadId: null,
    threadTitle: payload.thread_title,
    continuesFrom: payload.continues_from,
    handoff: payload.handoff,
    state: payload.state,
    gotchas: payload.gotchas,
    artifacts: payload.artifacts,
    suggestedFirstPrompt: payload.suggested_first_prompt,
    transcript: payload.transcript ?? null,
    ingestedAt: new Date(payload.ingested_at).toISOString(),
    updatedAt: new Date(payload.updated_at).toISOString(),
    revision: payload.revision,
  };
}

export function memoryPayloadToRecord(payload: MemorySyncPayload, id: number, root = "vault"): MemoryRecord {
  const category: MemoryCategory = (MEMORY_CATEGORIES as readonly string[]).includes(payload.category)
    ? (payload.category as MemoryCategory)
    : "fact";
  return {
    id,
    root,
    scope: payload.scope === "global" ? "global" : "project",
    memoryId: payload.memory_id,
    category,
    text: cleanMemoryText(payload.text),
    verbatim: payload.verbatim,
    origin: payload.origin === "stored" ? "stored" : "inferred",
    date: payload.date,
    project: payload.project === null ? null : cleanMemoryText(payload.project),
    status: payload.status === "pending" ? "pending" : "active",
    sources: payload.sources,
    seenCount: payload.seen_count,
    createdAt: new Date(payload.created_at).toISOString(),
    updatedAt: new Date(payload.updated_at).toISOString(),
  };
}

export interface VaultView {
  threads: ThreadSummary[];
  /** Live sessions, chronological (oldest first), threadTitle populated. */
  sessions: IngestedSession[];
  /** Live (non-rejected) memories, oldest first, both scopes. */
  memories: MemoryRecord[];
  /** Live tasks, newest first (not normalized: callers apply expiry). */
  tasks: TaskRecord[];
  /** Lowercased titles of threads frozen for tasks. */
  frozenThreads: string[];
  /** What is private: lowercased thread titles, and the ids of the sessions in
      those threads. None of it is in the rest of the view, and nothing may be
      added to it through the vault. */
  hidden: { threads: string[]; sessions: string[] };
}

/** The thread a record is about, or null when it is about none. */
export function threadNameOf(payload: SyncPayload): string | null {
  if (payload.kind === "memory") return null;
  return payload.kind === "thread" ? payload.title : payload.kind === "session" ? payload.thread_title : payload.thread;
}

/** Rebuilds the queryable view a local IngestStore would give, from nothing
    but decrypted payloads. Tombstoned records and private threads are dropped;
    a session whose thread payload never arrived still yields a thread summary. */
export function buildVaultView(everything: SyncPayload[]): VaultView {
  const privateTitles = new Set(everything.flatMap((p) => (p.kind === "thread" && p.private === true ? [p.title.toLowerCase()] : [])));
  const isHidden = (p: SyncPayload): boolean => {
    const title = threadNameOf(p);
    return title !== null && privateTitles.has(title.toLowerCase());
  };
  const payloads = everything.filter((p) => !isHidden(p));
  const hidden = {
    threads: [...privateTitles],
    sessions: everything.flatMap((p) => (p.kind === "session" && isHidden(p) ? [p.session_id] : [])),
  };
  const sessionPayloads = payloads
    .filter((p): p is SessionSyncPayload => p.kind === "session" && !p.deleted)
    .sort((a, b) => a.updated_at - b.updated_at || a.session_id.localeCompare(b.session_id));
  const sessions = sessionPayloads.map((p, index) => sessionPayloadToIngestedSession(p, index + 1));

  const threadMeta = new Map<string, ThreadSyncPayload>();
  for (const p of payloads) {
    if (p.kind === "thread" && !p.deleted) threadMeta.set(p.title.toLowerCase(), p);
  }
  const byTitle = new Map<string, { title: string; sessions: IngestedSession[] }>();
  for (const session of sessions) {
    if (!session.threadTitle) continue;
    const key = session.threadTitle.toLowerCase();
    const entry = byTitle.get(key) ?? { title: session.threadTitle, sessions: [] };
    entry.sessions.push(session);
    byTitle.set(key, entry);
  }
  for (const [key, meta] of threadMeta) {
    if (!byTitle.has(key)) byTitle.set(key, { title: meta.title, sessions: [] });
  }

  let nextId = 1;
  const threads: ThreadSummary[] = [...byTitle.entries()].map(([key, entry]) => {
    const meta = threadMeta.get(key);
    const newest = entry.sessions[entry.sessions.length - 1];
    const lastActive = Math.max(
      meta?.last_active ?? 0,
      newest ? Date.parse(newest.updatedAt) : 0
    );
    return {
      id: nextId++,
      title: meta?.title ?? entry.title,
      status: meta?.status ?? "active",
      tags: meta?.tags ?? [],
      private: meta?.private ?? false,
      createdAt: new Date(meta?.created_at ?? lastActive).toISOString(),
      lastActiveAt: new Date(lastActive).toISOString(),
      sessionCount: entry.sessions.length,
      lastHarness: newest?.harness ?? null,
    };
  });
  threads.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  const memories = payloads
    .filter((p): p is MemorySyncPayload => p.kind === "memory" && !p.deleted)
    .sort((a, b) => a.created_at - b.created_at || a.memory_id.localeCompare(b.memory_id))
    .map((p, index) => memoryPayloadToRecord(p, index + 1));
  const tasks = payloads
    .filter((p): p is TaskSyncPayload => p.kind === "task" && !p.deleted)
    .map(({ kind: _kind, ...task }) => task)
    .sort((a, b) => b.updated_at - a.updated_at || a.task_id.localeCompare(b.task_id));
  const freezes = new Map<string, { frozen_at: number; unfrozen_at: number }>();
  for (const p of payloads) {
    if (p.kind !== "task_freeze") continue;
    const key = p.thread.toLowerCase();
    const prior = freezes.get(key) ?? { frozen_at: 0, unfrozen_at: 0 };
    freezes.set(key, { frozen_at: Math.max(prior.frozen_at, p.frozen_at), unfrozen_at: Math.max(prior.unfrozen_at, p.unfrozen_at) });
  }
  const frozenThreads = [...freezes.entries()].filter(([, f]) => freezePayloadFrozen(f)).map(([key]) => key);
  return { threads, sessions, memories, tasks, frozenThreads, hidden };
}
