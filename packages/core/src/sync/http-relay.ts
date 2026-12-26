import { Buffer } from "node:buffer";
import { RelayConflictError, type RelayPutOptions, type RelayStore, type SyncBlobMeta } from "./client.js";

/**
 * RelayStore over HTTP: the client half of the relay's blob API. The wire
 * carries only opaque ids, versions, and base64 ciphertext; the bearer token
 * is the vault token minted at vault create/join.
 */

export interface HttpRelayStoreOptions {
  fetchImpl?: typeof fetch;
}

export class HttpRelayStore implements RelayStore {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private warnedNoCas = false;

  constructor(relayUrl: string, private readonly token: string, options: HttpRelayStoreOptions = {}) {
    this.base = relayUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetchImpl(`${this.base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok && response.status !== 404 && response.status !== 409) {
      const body = await response.text().catch(() => "");
      throw new Error(`relay ${init.method ?? "GET"} ${path} failed: ${response.status} ${body.slice(0, 200)}`);
    }
    return response;
  }

  async list(): Promise<SyncBlobMeta[]> {
    const response = await this.request("/v1/blobs");
    const body = (await response.json()) as { blobs: SyncBlobMeta[] };
    return body.blobs;
  }

  async get(id: string): Promise<{ meta: SyncBlobMeta; data: Uint8Array } | null> {
    const response = await this.request(`/v1/blobs/${id}`);
    if (response.status === 404) return null;
    const body = (await response.json()) as { meta: SyncBlobMeta; data_b64: string };
    // Node's base64 decoder is variant-lenient; the relay encodes standard.
    return { meta: body.meta, data: new Uint8Array(Buffer.from(body.data_b64, "base64")) };
  }

  async put(id: string, meta: SyncBlobMeta, data: Uint8Array, options: RelayPutOptions = {}): Promise<boolean> {
    // Compare-and-set rides standard conditional headers: If-Match names the
    // version the relay must still hold; If-None-Match: * means "must not
    // exist yet". Relays that predate compare-and-set ignore both.
    const conditional: Record<string, string> = {};
    if (options.ifVersion !== undefined) {
      if (options.ifVersion === null) conditional["if-none-match"] = "*";
      else conditional["if-match"] = `"${options.ifVersion}"`;
    }
    const response = await this.request(`/v1/blobs/${id}`, {
      method: "PUT",
      headers: conditional,
      body: JSON.stringify({
        version: meta.version,
        deleted: meta.deleted,
        data_b64: Buffer.from(data).toString("base64"),
      }),
    });
    if (response.status === 409) {
      const body = (await response.json().catch(() => ({}))) as { current?: SyncBlobMeta | null };
      throw new RelayConflictError(id, body.current ?? null);
    }
    // A relay that honors compare-and-set says so. One that does not (older
    // than 0.5.0) silently falls back to last-write-wins, so say so once.
    if (options.ifVersion !== undefined && response.headers.get("x-ctxfile-cas") !== "1" && !this.warnedNoCas) {
      this.warnedNoCas = true;
      console.error(
        "ctxfile sync: this relay ignores compare-and-set (upgrade it to @ctxfile/relay 0.5.0+); changes made on two devices at the same time can replace each other"
      );
    }
    const body = (await response.json().catch(() => ({}))) as { stored?: boolean };
    return body.stored !== false;
  }
}
