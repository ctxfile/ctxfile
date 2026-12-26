import { decryptBlob, deriveBlobId, encryptBlob } from "./crypto.js";

/**
 * The Sync mailbox protocol, client side (M2). Push/pull of encrypted blobs
 * with tombstones. The relay implements RelayStore (M3: Fly.io/R2; tests: an
 * in-memory stub) and only ever sees opaque ids, version numbers, and
 * ciphertext. Versions are the source records' own updated-at clocks and
 * apply() is idempotent. Three kinds of record converge in three ways:
 *
 * - Last write wins (sessions): the higher version replaces the lower one.
 * - Merged (`merges`: threads, freezes, memories): they carry decisions of the
 *   user next to fields that change with every use, so the higher version alone
 *   says nothing about whose decision is newer. Each device remembers which
 *   version of the relay it has merged (`agreed`), looks at any other one, and
 *   pushes with compare-and-set on it. A refused push merges and tries again.
 * - The relay decides (`baseVersion`: tasks, where two devices must never both
 *   win a claim): a push is a compare-and-set too, but a refused one is
 *   replaced by the relay's version.
 */

/** What the relay sees per blob: opaque id, version, deletion flag. */
export interface SyncBlobMeta {
  id: string;
  version: number;
  deleted: boolean;
}

export interface RelayPutOptions {
  /** Compare-and-set: the version the relay must currently hold, or null
      when the blob must not exist yet. Omitted means plain last-write-wins. */
  ifVersion?: number | null;
}

/** Thrown by RelayStore.put when a compare-and-set finds a different version. */
export class RelayConflictError extends Error {
  constructor(
    readonly blobId: string,
    readonly current: SyncBlobMeta | null
  ) {
    super(`relay holds a different version of blob ${blobId.slice(0, 8)}`);
    this.name = "RelayConflictError";
  }
}

/** Thrown by RelayStore.put for a record that the relay doesn't take because of its size. */
export class RecordTooLargeError extends Error {
  constructor() {
    super("the relay doesn't take a record of this size");
    this.name = "RecordTooLargeError";
  }
}

/** Thrown by RelayStore.put when the relay takes no more for now. Waiting is left
    to the caller, as what it wanted to send may be private by then. */
export class RelayBusyError extends Error {
  constructor(message: string, readonly wait: () => Promise<void>) {
    super(message);
    this.name = "RelayBusyError";
  }
}

/** The relay contract. M3 implements this over HTTP + R2; the same shape
    self-hosts as the Team hub's storage. */
export interface RelayStore {
  list(): Promise<SyncBlobMeta[]>;
  get(id: string): Promise<{ meta: SyncBlobMeta; data: Uint8Array } | null>;
  /** Resolves false when the relay kept a newer version instead (plain
      last-write-wins refusal); void counts as stored. */
  put(id: string, meta: SyncBlobMeta, data: Uint8Array, options?: RelayPutOptions): Promise<boolean | void>;
}

/** One syncable record, plaintext side. The payload carries its own natural
    identity, so tombstones and cross-device applies never depend on ids the
    relay can read. */
export interface SyncEntry {
  naturalId: string;
  /** LWW clock: the record's own updated-at, in ms. */
  version: number;
  deleted: boolean;
  payload: Uint8Array;
  /** Set where the relay decides: the relay version this record was last in
      agreement with (null: never pushed). */
  baseVersion?: number | null;
  /** The source merges this record field by field. Merging a version of the
      relay leaves the record at that version if nothing in it differs any
      more, and above it if the relay has yet to hear of something. */
  merges?: boolean;
  /** Stays on this device. It is in the snapshot all the same, so that a pull
      can tell what is here already. */
  withheld?: boolean;
  /** Goes out only if the relay already holds the record with this natural id, */
  onlyWith?: string;
  /** and if what it holds there is older than this. */
  onlyOver?: number;
  /** Set on entries from the relay: the opaque id they are kept under there. */
  blobId?: string;
}

/** How a local source classifies a decrypted payload it was handed. */
export interface PayloadClass {
  /** False when this build does not understand the payload's kind. */
  known: boolean;
  kind: string | null;
}

export interface LocalBlobSource {
  snapshot(): Promise<SyncEntry[]>;
  /** Applies remote entries by the source's own rules, and remembers for
      merged records which version that was; returns how many changed local state. */
  apply(entries: SyncEntry[]): Promise<number>;
  /** For sources with merged records: the relay versions last merged or
      pushed, by blob id. */
  agreed?(): Promise<Map<string, number>>;
  /** Optional: tells the client which payloads this build cannot use. */
  classify?(payload: Uint8Array): PayloadClass;
  /** Optional: blob ids already downloaded and found unusable, with the
      version seen. Only kinds this build still does not know are returned. */
  skipped?(): Promise<Map<string, number>>;
  /** Optional: remembers unusable blobs so they are not downloaded again. */
  recordSkipped?(entries: { blobId: string; version: number; kind: string | null }[]): Promise<void>;
  /** Optional: a record goes out now where the relay decides. If the answer
      gets lost, the source can tell its own version from another device's. */
  markSending?(entry: SyncEntry): Promise<void>;
  /** Optional: a compare-and-set push succeeded; the relay now holds `version`. */
  markSynced?(entries: { naturalId: string; version: number; blobId?: string }[]): Promise<void>;
  /** Optional: how many local, never-pushed changes the last applies replaced
      with the relay's version (they lost a race); resets the count. */
  takeConflicts?(): number;
}

export interface SyncResult {
  pushed: number;
  applied: number;
  /** Compare-and-set pushes the relay refused because another device changed
      the record first; the relay's version was applied locally instead. */
  conflicts: number;
  /** Set when this sync found records in the vault that can't be read here. They are left out. */
  unreadable?: number;
  /** Set when records stay here because the relay finds them too large. */
  tooLarge?: number;
}

/** How often one push starts over because other devices keep changing the
    same record. Whatever is left goes out with the next sync. */
const MERGE_ATTEMPTS = 5;
/** How often in a row to wait for a relay that takes nothing. Together longer than the minute it counts by. */
export const WAITS = 6;

export class SyncClient {
  private unreadable = 0;
  private tooLarge = 0;

  constructor(
    private readonly local: LocalBlobSource,
    private readonly relay: RelayStore,
    private readonly key: Uint8Array
  ) {}

  private async localEntries(): Promise<Map<string, SyncEntry>> {
    const map = new Map<string, SyncEntry>();
    for (const entry of await this.local.snapshot()) {
      map.set(await deriveBlobId(this.key, entry.naturalId), entry);
    }
    return map;
  }

  private async agreed(): Promise<Map<string, number>> {
    return (await this.local.agreed?.()) ?? new Map<string, number>();
  }

  private async upload(id: string, entry: SyncEntry, options?: RelayPutOptions): Promise<boolean> {
    const data = await encryptBlob(this.key, entry.payload, id);
    return (await this.relay.put(id, { id, version: entry.version, deleted: entry.deleted }, data, options)) !== false;
  }

  /** Uploads what the relay doesn't have yet. `conflicts` counts the records
      where the relay's version replaced a local change. */
  async push(): Promise<{ pushed: number; conflicts: number }> {
    const done = { pushed: 0, conflicts: 0 };
    for (let waits = 0; ; waits += 1) {
      const before = done.pushed + done.conflicts;
      try {
        await this.pushOnce(done);
        return done;
      } catch (error) {
        if (!(error instanceof RelayBusyError)) throw error;
        if (done.pushed + done.conflicts > before) waits = 0;
        if (waits >= WAITS) throw error;
        await error.wait();
      }
    }
  }

  private async pushOnce(done: { pushed: number; conflicts: number }): Promise<void> {
    this.tooLarge = 0;
    const remote = new Map((await this.relay.list()).map((m) => [m.id, m]));
    // The merged records go first. They decide about the others: whether a
    // thread is private, whether it still takes tasks.
    const agreed = await this.agreed();
    const mayLeave = async ({ withheld, onlyWith, onlyOver = Infinity }: SyncEntry): Promise<boolean> =>
      withheld !== true && (onlyWith === undefined || (remote.get(await deriveBlobId(this.key, onlyWith))?.version ?? Infinity) < onlyOver);
    for (const [id, entry] of await this.localEntries()) {
      if (!entry.merges || !(await mayLeave(entry))) continue;
      const isStored = await this.unlessTooLarge(() => this.pushMerged(id, entry, remote.get(id)?.version ?? null, agreed.get(id)));
      if (isStored) done.pushed += 1;
    }
    for (const [id, entry] of await this.localEntries()) {
      if (entry.merges || !(await mayLeave(entry))) continue;
      const theirs = remote.get(id)?.version ?? null;
      const outcome = await this.unlessTooLarge(() =>
        entry.baseVersion !== undefined ? this.pushArbitrated(id, entry, theirs) : this.pushNewer(id, entry, theirs)
      );
      if (outcome === "stored") done.pushed += 1;
      if (outcome === "conflict") done.conflicts += 1;
    }
  }

  /** One record that is too large doesn't keep the others here. */
  private async unlessTooLarge<T>(push: () => Promise<T>): Promise<T | null> {
    try {
      return await push();
    } catch (error) {
      if (!(error instanceof RecordTooLargeError)) throw error;
      this.tooLarge += 1;
      return null;
    }
  }

  /** Null for a record that is damaged, or encrypted with another key. */
  private async open(id: string, data: Uint8Array): Promise<Uint8Array | null> {
    try {
      return await decryptBlob(this.key, data, id);
    } catch {
      return null;
    }
  }

  /** Last write wins. */
  private async pushNewer(id: string, entry: SyncEntry, theirs: number | null): Promise<"stored" | "unchanged"> {
    if (theirs !== null && theirs >= entry.version) return "unchanged";
    return (await this.upload(id, entry)) ? "stored" : "unchanged";
  }

  private async pushMerged(id: string, entry: SyncEntry, theirs: number | null, agreed: number | undefined): Promise<boolean> {
    let mine: SyncEntry | undefined = entry;
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt += 1) {
      if (theirs !== null && theirs !== agreed) {
        theirs = await this.applyRemote(id);
        agreed = theirs ?? undefined;
        mine = (await this.localEntries()).get(id);
      }
      if (!mine || mine.version === theirs) return false;
      try {
        if (!(await this.upload(id, mine, { ifVersion: theirs }))) return false;
        await this.local.markSynced?.([{ naturalId: mine.naturalId, version: mine.version, blobId: id }]);
        return true;
      } catch (error) {
        if (!(error instanceof RelayConflictError)) throw error;
        theirs = error.current?.version ?? null;
      }
    }
    return false;
  }

  /** The relay decides. A record has news only if it moved past the version
      both sides agreed on. Comparing clocks instead would miss two devices
      that bumped the same base to the same number. A relay that doesn't have
      the record at all (another vault, a restore) gets it in any case. */
  private async pushArbitrated(id: string, entry: SyncEntry, theirs: number | null): Promise<"stored" | "unchanged" | "conflict"> {
    if (theirs !== null && entry.baseVersion === entry.version) return "unchanged";
    await this.local.markSending?.(entry);
    try {
      if (await this.upload(id, entry, { ifVersion: theirs === null ? null : (entry.baseVersion ?? null) })) {
        await this.local.markSynced?.([{ naturalId: entry.naturalId, version: entry.version, blobId: id }]);
        return "stored";
      }
    } catch (error) {
      if (!(error instanceof RelayConflictError)) throw error;
    }
    await this.applyRemote(id);
    return "conflict";
  }

  /** Applies what the relay holds now, and says which version that was. If it
      can't be read, this computer's own record may take its place. */
  private async applyRemote(id: string): Promise<number | null> {
    const blob = await this.relay.get(id);
    if (!blob) return null;
    const payload = await this.open(id, blob.data);
    if (payload) await this.local.apply([{ naturalId: id, blobId: id, version: blob.meta.version, deleted: blob.meta.deleted, payload }]);
    return blob.meta.version;
  }

  /** Whether the relay's version of a record is news here. */
  private isNews(mine: SyncEntry, theirs: number, agreed: number | undefined): boolean {
    if (mine.merges) return agreed !== theirs;
    // Where the relay decides, it has moved on if it holds anything newer than
    // the agreed version, whatever the local clock says.
    const known = mine.baseVersion !== undefined ? mine.baseVersion : mine.version;
    return known === null || known < theirs;
  }

  /** Downloads and applies every remote blob that is news here. Blobs of
      a kind this build does not understand, and those that can't be read, are
      downloaded once and then skipped until their version changes. */
  async pull(): Promise<number> {
    const local = await this.localEntries();
    const agreed = await this.agreed();
    const skipped = (await this.local.skipped?.()) ?? new Map<string, number>();
    const incoming: SyncEntry[] = [];
    const unusable: { blobId: string; version: number; kind: string | null }[] = [];
    const unreadable: typeof unusable = [];
    const remote = await this.relay.list();
    for (const meta of remote) {
      const mine = local.get(meta.id);
      if (mine && !this.isNews(mine, meta.version, agreed.get(meta.id))) continue;
      const skippedAt = skipped.get(meta.id);
      if (skippedAt !== undefined && skippedAt >= meta.version) continue;
      const blob = await this.relay.get(meta.id);
      if (!blob) continue;
      const payload = await this.open(meta.id, blob.data);
      if (!payload) {
        unreadable.push({ blobId: meta.id, version: meta.version, kind: null });
        continue;
      }
      const cls = this.local.classify?.(payload);
      if (cls && !cls.known) {
        unusable.push({ blobId: meta.id, version: meta.version, kind: cls.kind });
        continue;
      }
      incoming.push({
        // The payload carries the natural id; the source re-derives it there.
        naturalId: meta.id,
        blobId: meta.id,
        // What was downloaded may already be newer than what was listed.
        version: blob.meta.version,
        deleted: blob.meta.deleted,
        payload,
      });
    }
    // A record's id comes from the key as well, so with the right one something fits.
    if (unreadable.length > 0 && incoming.length + unusable.length === 0 && !remote.some(({ id }) => local.has(id))) {
      throw new Error("none of the vault's records can be read with this key");
    }
    this.unreadable += unreadable.length;
    if (unusable.length + unreadable.length > 0) await this.local.recordSkipped?.([...unusable, ...unreadable]);
    if (incoming.length === 0) return 0;
    return this.local.apply(incoming);
  }

  /** Pull first (so local state has seen the freshest remote), then push. */
  async sync(): Promise<SyncResult> {
    this.unreadable = this.tooLarge = 0;
    const applied = await this.pull();
    const result = await this.push();
    // A source that tallies replaced local changes counts both kinds: found on
    // pull, and found by a refused push (whose remote apply it also saw).
    const conflicts = this.local.takeConflicts ? this.local.takeConflicts() : result.conflicts;
    const { unreadable, tooLarge } = this;
    return { pushed: result.pushed, applied, conflicts, ...(unreadable > 0 ? { unreadable } : {}), ...(tooLarge > 0 ? { tooLarge } : {}) };
  }
}
