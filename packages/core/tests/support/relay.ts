import { RelayConflictError, type RelayPutOptions, type RelayStore, type SyncBlobMeta } from "../../src/sync/client.js";

/** A relay that decides like the real one: a conditional write needs the
    version it names, and an older or equal version is never stored. */
export class TestRelay implements RelayStore {
  readonly blobs = new Map<string, { meta: SyncBlobMeta; data: Uint8Array }>();
  gets = 0;
  stored = 0;
  /** Runs before a write is looked at, to fail it or let another device in. */
  beforePut: (id: string) => void | Promise<void> = () => undefined;
  /** Runs once a write is stored, to lose the answer. */
  afterPut: (id: string) => void = () => undefined;

  async list(): Promise<SyncBlobMeta[]> {
    return [...this.blobs.values()].map(({ meta }) => ({ ...meta }));
  }

  async get(id: string): Promise<{ meta: SyncBlobMeta; data: Uint8Array } | null> {
    this.gets += 1;
    return this.blobs.get(id) ?? null;
  }

  async put(id: string, meta: SyncBlobMeta, data: Uint8Array, { ifVersion }: RelayPutOptions = {}): Promise<boolean> {
    await this.beforePut(id);
    const existing = this.blobs.get(id);
    if (ifVersion !== undefined && (existing?.meta.version ?? null) !== ifVersion) throw new RelayConflictError(id, existing?.meta ?? null);
    if (existing && existing.meta.version >= meta.version) return false;
    this.blobs.set(id, { meta: { ...meta }, data: new Uint8Array(data) });
    this.stored += 1;
    this.afterPut(id);
    return true;
  }
}
