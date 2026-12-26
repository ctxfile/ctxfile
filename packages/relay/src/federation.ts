import { createHash } from "node:crypto";
import { deriveBlobId, encryptBlob, type SessionSyncPayload, type SyncPayload, type ThreadSyncPayload } from "ctxfile";
import { z } from "zod";
import type { KeyProvider } from "./keyring.js";
import { signRedemption, type FederationGrantDoc, type OrgIdentity } from "./org.js";
import type { RelayDb } from "./store.js";
import {
  inThread,
  MAX_SESSION_ID,
  readSession,
  redact,
  storedThreadTitle,
  unwrapDataKey,
  WRITE_ATTEMPTS,
  type OpenVault,
  type StoredSession,
} from "./vault-view.js";

/**
 * The redeeming side of federation (pull model): hub B
 * presents a grant signed by hub A's org, proves it holds the audience org's
 * key, receives the granted thread's payloads, and stores them into its own
 * vault re-encrypted under its own key with the ORIGINAL clocks, so LWW stays
 * coherent if the grant is redeemed again later. Inbound content keeps its
 * provenance (harness, door, org attribution in the audit) and is served with
 * the same untrusted-data labels as everything else — a partner org's
 * compromise must not become yours. So an import only adds to the granted
 * thread and updates what came from the same vault before: the vault's own
 * records, and what was changed or deleted here since, stay as they are.
 * Imported sessions get an id of their own, because a session with the same id
 * can also be on a computer that has not synced it, or keeps it private.
 */

export interface RedeemOptions {
  db: RelayDb;
  keyring: KeyProvider;
  org: OrgIdentity;
  grantB64: string;
  targetVaultId: string;
  fetchImpl?: typeof fetch;
}

export interface RedeemResult {
  thread: string;
  imported: number;
  /** Records that do not belong to the granted thread or cannot be read. */
  skipped: number;
}

type ThreadRecord = ThreadSyncPayload | SessionSyncPayload;

const textEncoder = new TextEncoder();
const DAY_MS = 86_400_000;

// ---- what a partner sends -------------------------------------------------------

/** A clock may be somewhat ahead; a record from the far future would stay "the newest" for good. */
const clock = z.number().int().nonnegative().refine((ms) => ms <= Date.now() + DAY_MS);
const text = (max: number) => z.string().max(max).transform(redact);
const textOrNull = (max: number) => text(max).nullish().transform((value) => value ?? null);
const texts = z.array(text(4_000)).max(500).default([]);

const sessionRecord = z.object({
  kind: z.literal("session"),
  harness: z.string().min(1).max(64),
  harness_version: textOrNull(64),
  session_id: z.string().min(1).max(200),
  door: z.string().max(64),
  started_at: textOrNull(64),
  ended_at: textOrNull(64),
  summary: text(40_000),
  key_decisions: texts,
  files_touched: texts,
  open_items: texts,
  thread_title: z.string().max(1_000).transform(storedThreadTitle),
  continues_from: textOrNull(200),
  handoff: z.boolean(),
  state: textOrNull(40_000),
  gotchas: texts,
  artifacts: z.array(z.object({ ref: text(4_000), role: text(4_000) })).max(500).default([]),
  suggested_first_prompt: textOrNull(40_000),
  transcript: textOrNull(1_000_000),
  trigger: z.enum(["auto", "manual"]).default("manual"),
  ingested_at: clock,
  updated_at: clock,
  revision: z.number().int().nonnegative(),
  deleted: z.boolean(),
});

// Without the private mark: whether agents may save to a thread by themselves is decided here.
const threadRecord = z.object({
  kind: z.literal("thread"),
  title: z.string().max(1_000).transform(storedThreadTitle),
  status: text(64),
  tags: z.array(text(200)).max(200).default([]),
  created_at: clock,
  last_active: clock,
  deleted: z.boolean(),
});

const federatedRecord = z.discriminatedUnion("kind", [sessionRecord, threadRecord]);

/** A partner's record, if it is one of the granted thread. A grant is one
    thread and its sessions; memory and tasks (and task freezes) are never
    federated, even if a peer sends them (a read grant must not turn into
    cross-org tasks as a side effect). */
function readRecord(raw: unknown, thread: string): ThreadRecord | null {
  const parsed = federatedRecord.safeParse(raw);
  if (!parsed.success) return null;
  const record = parsed.data;
  return inThread(record.kind === "thread" ? record.title : record.thread_title, thread) ? record : null;
}

const grantDoc = z.object({
  doc: z.object({ gid: z.string(), issuer_org: z.string(), issuer_url: z.string(), vault_id: z.string(), thread_title: z.string() }),
});

function readGrant(grantB64: string): Pick<FederationGrantDoc, "gid" | "issuer_org" | "issuer_url" | "vault_id" | "thread_title"> {
  try {
    return grantDoc.parse(JSON.parse(Buffer.from(grantB64, "base64url").toString("utf8"))).doc;
  } catch {
    throw new Error("not a valid federation grant blob");
  }
}

// ---- the ids of imported sessions -------------------------------------------------

const MARKED_ID = /^(.+)~[0-9a-f]{12}$/s;

/** The id a session of another vault gets here. Any vault can work it out, so
    each knows its own sessions when a partner hands them back. */
function importedId(vaultId: string, sessionId: string): string {
  const mark = createHash("sha256").update(JSON.stringify([vaultId, sessionId])).digest("hex").slice(0, 12);
  return `${sessionId.slice(0, MAX_SESSION_ID - mark.length - 1)}~${mark}`;
}

/** Under which other ids this vault may already have a session: without the
    marks of the vaults it came by, down to the id it has here. */
function earlierIds(vaultId: string, sessionId: string): string[] {
  const ids: string[] = [];
  let id = sessionId;
  for (;;) {
    const before = MARKED_ID.exec(id)?.[1];
    if (before === undefined) return ids;
    // An id with a mark means the same session everywhere, a plain one only in the vault that chose it.
    if (MARKED_ID.test(before) || importedId(vaultId, before) === id) ids.push(before);
    id = before;
  }
}

// ---- storing it -----------------------------------------------------------------

/** Where records come from, and what this vault had to do with that partner so far. */
interface Partner {
  source: string;
  vaultId: string;
  thread: string;
  /** When a relay up to 0.5.0 last imported this thread from there. It stored
      sessions under the ids they came with and noted that in the audit log only. */
  importedUntil: number | null;
  /** Whether sessions of this vault were ever given to a partner, who can hand them back. */
  gaveThreads: boolean;
}

function partnerOf({ db, vault }: OpenVault, source: string, doc: { issuer_org: string; vault_id: string }, thread: string): Partner {
  const until = db.unrecordedImports(vault.id, doc.issuer_org).filter((i) => inThread(storedThreadTitle(i.thread), thread));
  return {
    source,
    vaultId: doc.vault_id,
    thread,
    importedUntil: until.length > 0 ? Math.max(...until.map((i) => i.ts)) : null,
    gaveThreads: db.listFederationGrants(vault.id).length > 0,
  };
}

async function storeRecord(open: OpenVault, blobId: string, record: ThreadRecord, expected: number | null, source: string) {
  const version = record.kind === "thread" ? record.last_active : record.updated_at;
  const data = await encryptBlob(open.dataKey, textEncoder.encode(JSON.stringify(record)), blobId);
  return open.db.putImportedBlob(open.vault.id, { id: blobId, version, deleted: record.deleted }, data, expected, source);
}

/** A thread's own record is taken if this vault has none, or still the one it got from there. */
async function importThread(open: OpenVault, thread: ThreadSyncPayload, source: string): Promise<boolean> {
  if (thread.deleted) return false;
  const { db, vault, dataKey } = open;
  const blobId = await deriveBlobId(dataKey, `thread:${thread.title.toLowerCase()}`);
  const version = db.getBlobMeta(vault.id, blobId)?.version ?? null;
  const before = db.importOf(vault.id, blobId);
  if (version !== null && !(before?.source === source && before.version === version)) return false;
  return (await storeRecord(open, blobId, thread, version, source)) === "stored";
}

interface ImportPlace {
  sessionId: string;
  blobId: string;
  /** The version to replace; null for a new record. */
  expected: number | null;
}

/** What was imported into a blob, if it came from this partner. */
function importedFrom({ db, vault }: OpenVault, partner: Partner, blobId: string, sessionId: string, stored: StoredSession): { version: number } | null {
  const before = db.importOf(vault.id, blobId);
  if (before) return before.source === partner.source ? before : null;
  const untouched =
    partner.importedUntil !== null &&
    inThread(stored.payload?.thread_title, partner.thread) &&
    db.untouchedSince(vault.id, blobId, sessionId, partner.importedUntil);
  return untouched ? { version: stored.version } : null;
}

/** Where a partner's session goes: over the copy this vault got from there, or
    to a new one. Null when there is nothing to add. */
async function placeImport(open: OpenVault, session: SessionSyncPayload, partner: Partner): Promise<ImportPlace | null> {
  const blobOf = (id: string) => deriveBlobId(open.dataKey, `session:${session.harness}:${id}`);
  const isKnown = (stored: StoredSession | null) =>
    stored !== null && (stored.payload?.deleted === true || stored.version >= session.updated_at);
  // A deletion applies to an imported copy and nothing else.
  let nothingNew = session.deleted;
  for (const id of earlierIds(open.vault.id, session.session_id)) {
    if (isKnown(await readSession(open, await blobOf(id)))) nothingNew = true;
  }
  // Without a mark, the same id can be chance. It is not when this vault gave
  // its sessions away, or got some before imports had marks.
  const sameByItsId = MARKED_ID.test(session.session_id) || partner.gaveThreads || partner.importedUntil !== null;
  // Ends at the first free id: every round tries one that was not tried before.
  for (let sessionId = session.session_id; ; sessionId = importedId(partner.vaultId, sessionId)) {
    const asItCame = sessionId === session.session_id;
    const blobId = await blobOf(sessionId);
    const stored = await readSession(open, blobId);
    if (!stored) {
      if (asItCame) continue;
      return nothingNew ? null : { sessionId, blobId, expected: null };
    }
    const before = importedFrom(open, partner, blobId, sessionId, stored);
    if (before?.version === stored.version) {
      return session.updated_at > stored.version ? { sessionId, blobId, expected: stored.version } : null;
    }
    // Changed here since. It stays, and only later news from there is added.
    if (before && (session.updated_at <= before.version || stored.payload?.deleted)) nothingNew = true;
    if (!before && asItCame && sameByItsId && isKnown(stored)) nothingNew = true;
  }
}

/** The session that an imported one continues, by its id here. */
function continuedId(vaultId: string, partner: Partner, id: string | null): string | null {
  return id === null ? null : (earlierIds(vaultId, id).at(-1) ?? importedId(partner.vaultId, id));
}

async function importSession(open: OpenVault, session: SessionSyncPayload, partner: Partner): Promise<boolean> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const place = await placeImport(open, session, partner);
    if (!place) return false;
    const record = { ...session, session_id: place.sessionId, continues_from: continuedId(open.vault.id, partner, session.continues_from) };
    const result = await storeRecord(open, place.blobId, record, place.expected, partner.source);
    if (result !== "conflict") return result === "stored";
  }
  throw new Error("the vault kept changing during the import; run it again");
}

export async function redeemFederatedGrant(options: RedeemOptions): Promise<RedeemResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const doc = readGrant(options.grantB64);
  const issuerUrl = doc.issuer_url.replace(/\/+$/, "");
  const response = await fetchImpl(`${issuerUrl}/v1/federation/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_b64: options.grantB64,
      requester_org: options.org.orgId,
      redemption_sig_b64: signRedemption(options.org, doc.gid),
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`issuer hub refused the redemption: ${response.status} ${body.slice(0, 200)}`);
  }
  const { payloads } = (await response.json()) as { payloads?: unknown };
  if (!Array.isArray(payloads)) throw new Error("the issuer hub's answer holds no records");

  const vault = options.db.getVault(options.targetVaultId);
  if (!vault) throw new Error(`no such vault "${options.targetVaultId}" on this hub`);
  if (vault.mode !== "standard") throw new Error("importing requires a standard vault on this hub (the hub must be able to encrypt into it)");
  const open: OpenVault = { db: options.db, vault, dataKey: unwrapDataKey(options.keyring, vault) };

  const thread = storedThreadTitle(doc.thread_title);
  // By the address that answered: the names in a grant are whatever its writer chose.
  const partner = partnerOf(open, `${issuerUrl}/${doc.vault_id}`, doc, thread);
  let imported = 0;
  let skipped = 0;
  for (const raw of payloads as unknown[]) {
    const record = readRecord(raw, thread);
    if (!record) skipped += 1;
    else if (record.kind === "thread" ? await importThread(open, record, partner.source) : await importSession(open, record, partner)) imported += 1;
  }
  options.db.audit({
    vaultId: vault.id,
    actor: `org:${doc.issuer_org}`,
    action: "federation.import",
    detail: { gid: doc.gid, thread, imported, skipped },
    orgId: options.org.orgId,
  });
  return { thread, imported, skipped };
}

// ---- the issuing side -------------------------------------------------------------

export function isPrivateThread(payloads: SyncPayload[], title: string): boolean {
  const thread = storedThreadTitle(title);
  return payloads.some((p) => p.kind === "thread" && p.private === true && inThread(p.title, thread));
}

/** What a partner gets for a grant: the thread and its sessions, never imported
    memory. Of a deleted session only that it is deleted, not what it said. */
export function threadForPartner(payloads: SyncPayload[], title: string): ThreadRecord[] {
  const thread = storedThreadTitle(title);
  const shared: ThreadRecord[] = [];
  for (const p of payloads) {
    if (p.kind === "thread" && inThread(p.title, thread)) {
      const { private: _private, private_at: _privateAt, ...record } = p;
      shared.push(record);
    } else if (p.kind === "session" && inThread(p.thread_title, thread)) {
      shared.push(p.deleted ? withoutContent(p) : p);
    }
  }
  return shared;
}

function withoutContent(session: SessionSyncPayload): SessionSyncPayload {
  return {
    ...session,
    started_at: null,
    ended_at: null,
    summary: "",
    key_decisions: [],
    files_touched: [],
    open_items: [],
    continues_from: null,
    state: null,
    gotchas: [],
    artifacts: [],
    suggested_first_prompt: null,
    transcript: null,
  };
}
