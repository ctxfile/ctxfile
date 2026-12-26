import { Buffer } from "node:buffer";
import { setTimeout as delay } from "node:timers/promises";
import { RecordTooLargeError, RelayBusyError, RelayConflictError, WAITS, type RelayPutOptions, type RelayStore, type SyncBlobMeta } from "./client.js";
import { refusalOf } from "./refusal.js";

/**
 * RelayStore over HTTP: the client half of the relay's blob API. The wire
 * carries only opaque ids, versions, and base64 ciphertext; the bearer token
 * is the vault token minted at vault create/join.
 */

export interface HttpRelayStoreOptions {
  fetchImpl?: typeof fetch;
  /** False where the user is watching: then a relay that is busy is an error at once. */
  waits?: boolean;
  sleep?: (ms: number) => Promise<unknown>;
}

/** Relays up to 0.7 cut the connection when a request is larger. */
const OLD_BODY_LIMIT = 512 * 1024;
const LONGEST_WAIT_S = 60;
const USUAL_WAIT_S = 15;

export class HttpRelayStore implements RelayStore {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private warnedNoCas = false;
  private saidWaiting = false;

  constructor(relayUrl: string, private readonly token: string, private readonly options: HttpRelayStoreOptions = {}) {
    this.base = relayUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const send = (): Promise<Response> =>
      this.fetchImpl(`${this.base}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    let response = await send();
    for (let waits = 0; response.status === 429 && this.options.waits !== false; waits += 1) {
      const asked = Number(response.headers.get("retry-after"));
      const refusal = await refusalOf(response, path);
      if (init.method === "PUT") throw new RelayBusyError(refusal.message, () => this.wait(asked));
      if (waits >= WAITS) throw refusal;
      await this.wait(asked);
      response = await send();
    }
    if (response.status === 413) throw new RecordTooLargeError();
    if (!response.ok && response.status !== 404 && response.status !== 409) throw await refusalOf(response, path);
    return response;
  }

  private async wait(asked: number): Promise<void> {
    if (!this.saidWaiting) console.error("ctxfile sync: the relay takes only so many records a minute; waiting for it, this can take a while");
    this.saidWaiting = true;
    const seconds = asked > 0 ? Math.min(asked, LONGEST_WAIT_S) : USUAL_WAIT_S;
    await (this.options.sleep ?? delay)(seconds * 1000);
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
    const body = JSON.stringify({ version: meta.version, deleted: meta.deleted, data_b64: Buffer.from(data).toString("base64") });
    const response = await this.request(`/v1/blobs/${id}`, { method: "PUT", headers: conditional, body }).catch((error: unknown) => {
      throw error instanceof TypeError && body.length > OLD_BODY_LIMIT ? new RecordTooLargeError() : error;
    });
    if (response.status === 409) {
      const { current } = (await response.json().catch(() => ({}))) as { current?: SyncBlobMeta | null };
      throw new RelayConflictError(id, current ?? null);
    }
    // A relay that honors compare-and-set says so. One that does not (older
    // than 0.5.0) silently falls back to last-write-wins, so say so once.
    if (options.ifVersion !== undefined && response.headers.get("x-ctxfile-cas") !== "1" && !this.warnedNoCas) {
      this.warnedNoCas = true;
      console.error(
        "ctxfile sync: this relay ignores compare-and-set (upgrade it to @ctxfile/relay 0.5.0+); changes made on two devices at the same time can replace each other"
      );
    }
    const { stored } = (await response.json().catch(() => ({}))) as { stored?: boolean };
    return stored !== false;
  }
}
