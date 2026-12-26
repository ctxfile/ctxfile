import { randomBytes } from "node:crypto";
import {
  buildVaultView,
  cleanMemoryText,
  decryptBlob,
  deriveBlobId,
  encryptBlob,
  initialMemoryStatus,
  memoryId,
  parseSyncPayload,
  parseTaskRecord,
  redactContent,
  type MemoryImportResult,
  type MemoryInput,
  type MemorySyncPayload,
  type SessionSyncPayload,
  type SyncPayload,
  type TaskRecord,
  type TaskSyncPayload,
  type ThreadSyncPayload,
  type VaultView,
} from "ctxfile";
import type { KeyProvider } from "./keyring.js";
import type { RelayDb, VaultRow } from "./store.js";

/**
 * Standard-mode serving (§3): unwrap the vault's data key via the keyring,
 * decrypt blobs IN MEMORY for the lifetime of one request, and give the MCP
 * layer the same view a local IngestStore would. Nothing decrypted is ever
 * persisted or logged; strict vaults never reach this module because they
 * have no enrolled key to unwrap.
 */

export function unwrapDataKey(keyring: KeyProvider, vault: VaultRow): Uint8Array {
  if (!vault.wrapped_data_key_b64) {
    throw new Error("strict vault: this relay holds no key and cannot read the data");
  }
  return keyring.unwrap(vault.wrapped_data_key_b64);
}

export async function loadVaultPayloads(db: RelayDb, dataKey: Uint8Array, vault: VaultRow): Promise<SyncPayload[]> {
  const payloads: SyncPayload[] = [];
  for (const meta of db.listBlobs(vault.id)) {
    const blob = db.getBlob(vault.id, meta.id);
    if (!blob) continue;
    // A blob that fails auth-decryption is treated as absent, not fatal: one
    // corrupted row must not take the whole vault offline.
    try {
      const plaintext = await decryptBlob(dataKey, blob.data, meta.id);
      const payload = parseSyncPayload(plaintext);
      if (payload) payloads.push(payload);
    } catch {
      console.error(`ctxfile-relay: skipping undecryptable blob ${meta.id} in vault ${vault.id}`);
    }
  }
  return payloads;
}

/**
 * A short-lived cache of decrypted payloads per vault. Inbox-on-load adds a
 * list_tasks call to every session start, and decrypting a whole vault per
 * call does not scale. Entries are keyed on a fingerprint of the vault's blob
 * set (any write invalidates them), are dropped a minute after they were
 * decrypted whether or not anybody asks again (also when an operator's own
 * command deleted the vault), and are bounded in number. Plaintext stays in
 * process memory only.
 */
const VIEW_CACHE_TTL_MS = 60_000;
const VIEW_CACHE_MAX_VAULTS = 200;
const viewCache = new Map<string, { fingerprint: string; payloads: SyncPayload[]; expiry: NodeJS.Timeout }>();

/** Drops cached plaintext: for one vault (after it is deleted), or all. */
export function clearViewCache(vaultId?: string): void {
  for (const id of vaultId === undefined ? [...viewCache.keys()] : [vaultId]) {
    clearTimeout(viewCache.get(id)?.expiry);
    viewCache.delete(id);
  }
}

/** The vaults that have decrypted records in memory at this moment. */
export function cachedVaults(): string[] {
  return [...viewCache.keys()];
}

async function cachedPayloads(db: RelayDb, keyring: KeyProvider, vault: VaultRow): Promise<SyncPayload[]> {
  const dataKey = unwrapDataKey(keyring, vault);
  const fingerprint = db.blobFingerprint(vault.id);
  const hit = viewCache.get(vault.id);
  if (hit && hit.fingerprint === fingerprint) return hit.payloads;
  const payloads = await loadVaultPayloads(db, dataKey, vault);
  clearViewCache(vault.id);
  const expiry = setTimeout(() => viewCache.delete(vault.id), VIEW_CACHE_TTL_MS);
  expiry.unref();
  viewCache.set(vault.id, { fingerprint, payloads, expiry });
  const [oldest] = viewCache.keys();
  if (viewCache.size > VIEW_CACHE_MAX_VAULTS) clearViewCache(oldest);
  return payloads;
}

export async function loadView(db: RelayDb, keyring: KeyProvider, vault: VaultRow): Promise<VaultView> {
  return buildVaultView(await cachedPayloads(db, keyring, vault));
}

const textEncoder = new TextEncoder();

export function redact(text: string): string {
  return redactContent(text).text;
}

/** The title a thread is stored under: trimmed and redacted, as devices store it. */
export function storedThreadTitle(title: string): string {
  return redact(title.trim());
}

/** Whether a record is filed under a thread. Case does not count, as in the
    thread's place in the vault. */
export function inThread(title: string | null | undefined, thread: string): boolean {
  return typeof title === "string" && title.toLowerCase() === thread.toLowerCase();
}

export interface WriteSessionInput {
  harness: string;
  harness_version?: string | null;
  /** The id the caller chose; null to have one made. */
  session_id: string | null;
  door: "save_session" | "ingest_context";
  started_at?: string | null;
  ended_at?: string | null;
  summary: string;
  key_decisions: string[];
  files_touched: string[];
  open_items: string[];
  thread_title: string | null;
  continues_from?: string | null;
  handoff: boolean;
  state?: string | null;
  gotchas: string[];
  artifacts: { ref: string; role: string }[];
  suggested_first_prompt?: string | null;
  trigger?: "auto" | "manual";
  /** Opt-in full conversation text; never rendered into digests. */
  transcript?: string | null;
  /** Set for a handoff grant, which may touch only what is in `thread_title`. */
  threadOnly?: boolean;
}

export interface WrittenSession {
  sessionId: string;
  revision: number;
  threadTitle: string | null;
  /** The thread of another session that has the id the caller chose; it was left
      alone. Never set for a grant, which must not learn of it. */
  idTakenBy: string | null;
}

/** The relay-side write path (chat surfaces saving through /mcp): redact,
    build payloads, encrypt under the vault key, store with LWW versions —
    exactly what a device's own sync push would have produced. */
export function writeSession(
  db: RelayDb,
  keyring: KeyProvider,
  vault: VaultRow,
  input: WriteSessionInput,
  now = Date.now()
): Promise<WrittenSession> {
  return withVaultLock(vault.id, async () => {
    const open: OpenVault = { db, vault, dataKey: unwrapDataKey(keyring, vault) };
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const written = await tryWriteSession(open, input, now);
      if (!written) continue;
      if (written.threadTitle) await upsertThreadBlob(open, written.threadTitle, now);
      return written;
    }
    throw new Error("the session kept changing on another device; nothing was saved, try again");
  });
}

/** A device's push can land between reading a record and writing it. The write
    is then refused, and the next attempt sees what the device stored. */
export const WRITE_ATTEMPTS = 3;
/** The longest session id the ingest schema takes. */
export const MAX_SESSION_ID = 128;

/** A vault whose data key is in hand, for the time of one request. */
export interface OpenVault {
  db: RelayDb;
  vault: VaultRow;
  dataKey: Uint8Array;
}

export interface StoredSession {
  version: number;
  /** Null when the blob cannot be read. */
  payload: SessionSyncPayload | null;
}

interface SessionPlace {
  sessionId: string;
  blobId: string;
  stored: StoredSession | null;
  idTakenBy: string | null;
}

export async function readSession({ db, vault, dataKey }: OpenVault, blobId: string): Promise<StoredSession | null> {
  const blob = db.getBlob(vault.id, blobId);
  if (!blob) return null;
  try {
    const parsed = parseSyncPayload(await decryptBlob(dataKey, blob.data, blobId));
    return { version: blob.meta.version, payload: parsed?.kind === "session" ? parsed : null };
  } catch {
    return { version: blob.meta.version, payload: null };
  }
}

/** Whether a save may become the next revision of a stored session: only within
    one thread. A save that names no thread stays in the session's own, and a
    session without a thread can be given one. */
function mayRevise({ payload }: StoredSession, thread: string | null, threadOnly: boolean): boolean {
  if (threadOnly) return thread !== null && payload !== null && !payload.deleted && inThread(payload.thread_title, thread);
  // Nothing can be lost of a blob that nobody can read.
  if (payload === null) return true;
  return payload.thread_title === null || thread === null || inThread(payload.thread_title, thread);
}

/** The id for a session that cannot have the one it came with. Always the same
    for one `owner`, so what comes next under that id finds this session. */
async function ownSessionId(dataKey: Uint8Array, sessionId: string, owner: string): Promise<string> {
  const mark = (await deriveBlobId(dataKey, `${owner}:${sessionId}`)).slice(0, 12);
  return `${sessionId.slice(0, MAX_SESSION_ID - mark.length - 1)}~${mark}`;
}

/** Where a save goes. An id that names a session of another thread is not
    reused: the save becomes a session of its own. A grant is treated like that
    for an id nobody uses as well, or the answer would tell it which ids exist
    elsewhere in the vault. */
async function placeSession(open: OpenVault, input: WriteSessionInput, thread: string | null, now: number): Promise<SessionPlace> {
  const threadOnly = input.threadOnly === true;
  let sessionId = input.session_id ?? `relay-${now.toString(36)}-${randomBytes(4).toString("hex")}`;
  let idTakenBy: string | null = null;
  // Ends at the first free id: every round tries one that was not tried before.
  for (;;) {
    const asChosen = sessionId === input.session_id;
    const blobId = await deriveBlobId(open.dataKey, `session:${input.harness}:${sessionId}`);
    const stored = await readSession(open, blobId);
    if (stored ? mayRevise(stored, thread, threadOnly) : !(threadOnly && asChosen)) return { sessionId, blobId, stored, idTakenBy };
    if (asChosen && !threadOnly && !stored?.payload?.deleted) idTakenBy = stored?.payload?.thread_title ?? null;
    sessionId = await ownSessionId(open.dataKey, sessionId, `session-in-thread:${(thread ?? "").toLowerCase()}`);
  }
}

/** One attempt at a save; null when a device changed the record meanwhile. */
async function tryWriteSession(open: OpenVault, input: WriteSessionInput, now: number): Promise<WrittenSession | null> {
  const { db, vault, dataKey } = open;
  const namedThread = storedThreadTitle(input.thread_title ?? "") || null;
  const { sessionId, blobId, stored, idTakenBy } = await placeSession(open, input, namedThread, now);
  const prior = stored?.payload ?? null;
  const threadTitle = namedThread ?? prior?.thread_title ?? null;
  // A revision that omits the transcript (e.g. a retro-threading re-save)
  // must not destroy a previously stored one: carry it forward, unless the
  // user deleted the session it belongs to.
  const priorTranscript = prior && !prior.deleted ? (prior.transcript ?? null) : null;
  // Later than what is stored even if the device that stored it has its clock ahead.
  const updatedAt = Math.max(now, (stored?.version ?? 0) + 1);
  const payload: SessionSyncPayload = {
    kind: "session",
    harness: input.harness,
    harness_version: input.harness_version ?? null,
    session_id: sessionId,
    door: input.door,
    started_at: input.started_at ?? null,
    ended_at: input.ended_at ?? null,
    summary: redact(input.summary),
    key_decisions: input.key_decisions.map(redact),
    files_touched: input.files_touched.map(redact),
    open_items: input.open_items.map(redact),
    thread_title: threadTitle,
    continues_from: input.continues_from ?? null,
    handoff: input.handoff,
    state: input.state ? redact(input.state) : null,
    gotchas: input.gotchas.map(redact),
    artifacts: input.artifacts.map((a) => ({ ref: redact(a.ref), role: redact(a.role) })),
    suggested_first_prompt: input.suggested_first_prompt ? redact(input.suggested_first_prompt) : null,
    transcript: input.transcript ? redact(input.transcript) : priorTranscript,
    trigger: input.trigger === "auto" ? "auto" : "manual",
    ingested_at: now,
    updated_at: updatedAt,
    revision: (prior?.revision ?? 0) + 1,
    deleted: false,
  };
  const data = await encryptBlob(dataKey, textEncoder.encode(JSON.stringify(payload)), blobId);
  const result = db.putBlobIf(vault.id, blobId, { id: blobId, version: updatedAt, deleted: false }, data, stored?.version ?? null);
  return result === "stored" ? { sessionId, revision: payload.revision, threadTitle, idTakenBy } : null;
}

/** Creates a thread's record or notes that it was used. Should devices keep
    changing it meanwhile, theirs stands: the thread is also known by its sessions. */
async function upsertThreadBlob({ db, vault, dataKey }: OpenVault, title: string, now: number): Promise<void> {
  const blobId = await deriveBlobId(dataKey, `thread:${title.toLowerCase()}`);
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    let payload: ThreadSyncPayload = {
      kind: "thread",
      title,
      status: "active",
      tags: [],
      created_at: now,
      last_active: now,
      deleted: false,
    };
    const existing = db.getBlob(vault.id, blobId);
    if (existing) {
      try {
        const prior = parseSyncPayload(await decryptBlob(dataKey, existing.data, blobId));
        if (prior?.kind === "thread") {
          payload = { ...prior, last_active: Math.max(prior.last_active, now), deleted: false };
        }
      } catch {
        /* unreadable prior blob: replace */
      }
    }
    const data = await encryptBlob(dataKey, textEncoder.encode(JSON.stringify(payload)), blobId);
    const meta = { id: blobId, version: payload.last_active, deleted: false };
    if (db.putBlobIf(vault.id, blobId, meta, data, existing?.meta.version ?? null) !== "conflict") return;
  }
}

/** The relay-side memory write path (chat surfaces importing through /mcp):
    same semantics as the local MemoryStore — merge duplicates, keep status,
    never resurrect a rejected (tombstoned) memory, stage instructions and
    identity as pending. Approval happens on the user's own device and syncs. */
export function writeMemories(
  db: RelayDb,
  keyring: KeyProvider,
  vault: VaultRow,
  input: MemoryInput,
  now = Date.now()
): Promise<MemoryImportResult> {
  return withVaultLock(vault.id, async () => {
    const open: OpenVault = { db, vault, dataKey: unwrapDataKey(keyring, vault) };
    const result: MemoryImportResult = { created: 0, merged: 0, pending: 0, skippedRejected: 0 };
    for (const entry of input.entries) {
      let outcome: MemoryOutcome | null = null;
      for (let attempt = 0; attempt < WRITE_ATTEMPTS && !outcome; attempt += 1) outcome = await tryWriteMemory(open, input, entry, now);
      if (!outcome) throw new Error("the memory kept changing on another device; send this batch again");
      if (outcome === "rejected") result.skippedRejected += 1;
      else if (outcome === "merged") result.merged += 1;
      else result.created += 1;
      if (outcome === "pending") result.pending += 1;
    }
    return result;
  });
}

/** "pending" is a new memory that waits for the user's approval. */
type MemoryOutcome = "created" | "pending" | "merged" | "rejected";

/** One attempt at one memory; null when a device changed it meanwhile. */
async function tryWriteMemory(
  { db, vault, dataKey }: OpenVault,
  input: MemoryInput,
  entry: MemoryInput["entries"][number],
  now: number
): Promise<MemoryOutcome | null> {
  const harness = input.source.harness;
  const text = cleanMemoryText(entry.text);
  const id = memoryId(input.scope, entry.category, text);
  const blobId = await deriveBlobId(dataKey, `memory:${input.scope}:${id}`);
  let prior: MemorySyncPayload | null = null;
  const existing = db.getBlob(vault.id, blobId);
  if (existing) {
    try {
      const parsed = parseSyncPayload(await decryptBlob(dataKey, existing.data, blobId));
      if (parsed?.kind === "memory") prior = parsed;
    } catch {
      /* unreadable prior blob: replace it */
    }
  }
  if (prior?.deleted) return "rejected";
  const status = initialMemoryStatus(entry.category);
  const payload: MemorySyncPayload = prior
    ? {
        ...prior,
        verbatim: prior.verbatim || entry.verbatim,
        origin: prior.origin === "stored" || entry.origin === "stored" ? "stored" : "inferred",
        date: prior.date ?? entry.date,
        sources: prior.sources.includes(harness) ? prior.sources : [...prior.sources, harness],
        seen_count: prior.seen_count + 1,
        updated_at: Math.max(prior.updated_at + 1, now),
      }
    : {
        kind: "memory",
        scope: input.scope,
        memory_id: id,
        category: entry.category,
        text,
        verbatim: entry.verbatim,
        origin: entry.origin,
        date: entry.date,
        project: entry.project ? cleanMemoryText(entry.project) : null,
        status,
        sources: [harness],
        seen_count: 1,
        created_at: now,
        updated_at: now,
        deleted: false,
      };
  const data = await encryptBlob(dataKey, textEncoder.encode(JSON.stringify(payload)), blobId);
  const meta = { id: blobId, version: payload.updated_at, deleted: false };
  if (db.putBlobIf(vault.id, blobId, meta, data, existing?.meta.version ?? null) === "conflict") return null;
  if (prior) return "merged";
  return status === "pending" ? "pending" : "created";
}

// ---------------------------------------------------------------------------
// Tasks. Relay-side writes serialize per vault (one async queue per vault, so
// a read-modify-write cannot interleave with another on this process) and are
// compare-and-set against the stored version (so a device push that lands in
// between makes the relay write fail and retry, never clobber).
// ---------------------------------------------------------------------------

const vaultQueues = new Map<string, Promise<unknown>>();

export function withVaultLock<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
  const previous = vaultQueues.get(vaultId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  vaultQueues.set(vaultId, tail);
  void tail.then(() => {
    if (vaultQueues.get(vaultId) === tail) vaultQueues.delete(vaultId);
  });
  return run;
}

export async function taskBlobId(dataKey: Uint8Array, taskId: string): Promise<string> {
  return deriveBlobId(dataKey, `task:${taskId}`);
}

/** Whether the vault's devices made a thread private, straight from its record. */
export async function isThreadPrivate(db: RelayDb, keyring: KeyProvider, vault: VaultRow, title: string): Promise<boolean> {
  const dataKey = unwrapDataKey(keyring, vault);
  const blobId = await deriveBlobId(dataKey, `thread:${title.toLowerCase()}`);
  const blob = db.getBlob(vault.id, blobId);
  if (!blob) return false;
  try {
    const record = parseSyncPayload(await decryptBlob(dataKey, blob.data, blobId));
    return record?.kind === "thread" && record.private === true;
  } catch {
    return false; // Not readable, as for every other reader of the vault.
  }
}

/** One task straight from its blob (not the cache), with the version the
    relay holds, for a compare-and-set write. */
export async function readTask(
  db: RelayDb,
  keyring: KeyProvider,
  vault: VaultRow,
  taskId: string
): Promise<{ task: TaskRecord; version: number } | null> {
  const dataKey = unwrapDataKey(keyring, vault);
  const blobId = await taskBlobId(dataKey, taskId);
  const blob = db.getBlob(vault.id, blobId);
  if (!blob) return null;
  try {
    const parsed = parseSyncPayload(await decryptBlob(dataKey, blob.data, blobId));
    if (parsed?.kind !== "task") return null;
    const task = parseTaskRecord(parsed);
    return task ? { task, version: blob.meta.version } : null;
  } catch {
    return null;
  }
}

/** Writes a task blob. `expected` is the version the relay must still hold
    (null for a new task). Returns false when another writer got there first. */
export async function writeTask(
  db: RelayDb,
  keyring: KeyProvider,
  vault: VaultRow,
  task: TaskRecord,
  expected: number | null
): Promise<boolean> {
  const dataKey = unwrapDataKey(keyring, vault);
  const blobId = await taskBlobId(dataKey, task.task_id);
  const payload: TaskSyncPayload = { kind: "task", ...task };
  const data = await encryptBlob(dataKey, textEncoder.encode(JSON.stringify(payload)), blobId);
  const result = db.putBlobIf(vault.id, blobId, { id: blobId, version: task.updated_at, deleted: task.deleted }, data, expected);
  return result === "stored";
}

/** Creates (or touches) the thread a relay-posted task belongs to. */
export async function touchThread(db: RelayDb, keyring: KeyProvider, vault: VaultRow, title: string, now: number): Promise<void> {
  await upsertThreadBlob({ db, vault, dataKey: unwrapDataKey(keyring, vault) }, title, now);
}
