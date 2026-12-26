import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestInputSchema } from "../src/ingest.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { RecordTooLargeError, SyncClient } from "../src/sync/client.js";
import { decryptBlob, deriveBlobId } from "../src/sync/crypto.js";
import { HttpRelayStore } from "../src/sync/http-relay.js";
import { TestRelay } from "./support/relay.js";

/** What one bad record, or a relay that is busy, may do to all the others: nothing. */

const root = "/projects/shop";
let dir: string;
let key: Uint8Array;
let relay: TestRelay;
let store: IngestStore;
let said: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-obstacles-"));
  key = new Uint8Array(randomBytes(32));
  relay = new TestRelay();
  store = new IngestStore(path.join(dir, "ingest.db"));
  said = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  said.mockRestore();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const sync = (withKey = key) => new SyncClient(store.syncSource(root), relay, withKey).sync();
const save = (id: string, thread = "Work") =>
  store.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary: id, thread } }), 1_000);
const damage = (id: string, version: number) => relay.blobs.set(id, { meta: { id, version, deleted: false }, data: new Uint8Array([1, 2, 3]) });
const readable = async (naturalId: string) => {
  const id = await deriveBlobId(key, naturalId);
  return decryptBlob(key, relay.blobs.get(id)!.data, id).then(() => true, () => false);
};

describe("a record in the vault that can't be read", () => {
  it("is left out, once, and the rest goes on", async () => {
    save("a");
    await sync();
    damage("somebody-elses", 9_000);
    save("b");
    expect(await sync()).toMatchObject({ unreadable: 1, applied: 0 });
    expect(await readable("session:claude:b")).toBe(true);
    const before = relay.gets;
    expect(await sync()).toEqual({ pushed: 0, applied: 0, conflicts: 0 });
    expect(relay.gets).toBe(before);
  });

  it("is replaced where this computer has it too", async () => {
    save("a");
    await sync();
    damage(await deriveBlobId(key, "thread:work"), 1_500);
    store.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: "a", summary: "more", thread: "Work" } }), 2_000);
    await sync();
    expect(await readable("thread:work")).toBe(true);
  });

  it("stops everything when nothing at all can be read, as with the key of another vault", async () => {
    save("a");
    await sync();
    const other = new IngestStore(path.join(dir, "other.db"));
    const client = new SyncClient(other.syncSource(root), relay, new Uint8Array(randomBytes(32)));
    const held = relay.stored;
    await expect(client.sync()).rejects.toThrow("none of the vault's records can be read with this key");
    other.close();
    expect(relay.stored).toBe(held);
  });
});

describe("a record that the relay finds too large", () => {
  it("stays here, and the rest goes on", async () => {
    for (const id of ["a", "b", "c"]) save(id);
    const large = await deriveBlobId(key, "session:claude:b");
    relay.beforePut = (id) => {
      if (id === large) throw new RecordTooLargeError();
    };
    expect(await sync()).toMatchObject({ pushed: 3, tooLarge: 1 });
    expect(await readable("session:claude:a")).toBe(true);
    expect(await readable("session:claude:c")).toBe(true);
    relay.beforePut = () => undefined;
    expect(await sync()).toEqual({ pushed: 1, applied: 0, conflicts: 0 });
  });

  const put = (fetchImpl: typeof fetch, bytes: number) =>
    new HttpRelayStore("https://relay.example.com", "t", { fetchImpl }).put("id", { id: "id", version: 1, deleted: false }, new Uint8Array(bytes));
  const cutOff: typeof fetch = () => Promise.reject(new TypeError("fetch failed"));

  it("is told by the answer, or by a connection that an older relay cuts off", async () => {
    await expect(put(async () => new Response("{}", { status: 413 }), 10)).rejects.toBeInstanceOf(RecordTooLargeError);
    await expect(put(cutOff, 500_000)).rejects.toBeInstanceOf(RecordTooLargeError);
    await expect(put(cutOff, 10)).rejects.toThrow("fetch failed");
  });
});

describe("a relay that takes only so many records a minute", () => {
  const busy = (times: number, headers: Record<string, string> = {}) => {
    let left = times;
    return vi.fn<typeof fetch>(async () => (left-- > 0 ? new Response("{}", { status: 429, headers }) : new Response('{"blobs":[]}')));
  };

  it("gets nothing after the wait that became private during it", async () => {
    save("a", "Work");
    save("b", "Diary");
    let isBusy = true;
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const id = String(input as string).split("/").at(-1)!;
      if (init?.method !== "PUT") return Response.json({ blobs: await relay.list() });
      if (isBusy) return new Response("{}", { status: 429 });
      sent.push(id);
      const { version, data_b64 } = JSON.parse(init.body as string) as { version: number; data_b64: string };
      return Response.json({ stored: await relay.put(id, { id, version, deleted: false }, Buffer.from(data_b64, "base64")) }, { headers: { "x-ctxfile-cas": "1" } });
    };
    const sleep = async () => {
      store.setThreadPrivate(root, store.listThreads(root).find(({ title }) => title === "Diary")!.id, true, 2_000);
      isBusy = false;
    };
    const http = new HttpRelayStore("https://relay.example.com", "t", { fetchImpl, sleep });
    expect(await new SyncClient(store.syncSource(root), http, key).push()).toEqual({ pushed: 2, conflicts: 0 });
    expect(sent.sort()).toEqual([await deriveBlobId(key, "session:claude:a"), await deriveBlobId(key, "thread:work")].sort());
  });

  it("gets everything in the end, however many waits that takes", async () => {
    for (let i = 0; i < 20; i += 1) save(`s${i}`);
    let left = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const id = String(input as string).split("/").at(-1)!;
      if (init?.method !== "PUT") return Response.json({ blobs: await relay.list() });
      if (left-- <= 0) return new Response("{}", { status: 429 });
      const { version, data_b64 } = JSON.parse(init.body as string) as { version: number; data_b64: string };
      return Response.json({ stored: await relay.put(id, { id, version, deleted: false }, Buffer.from(data_b64, "base64")) }, { headers: { "x-ctxfile-cas": "1" } });
    };
    const http = new HttpRelayStore("https://relay.example.com", "t", { fetchImpl, sleep: async () => void (left = 2) });
    expect(await new SyncClient(store.syncSource(root), http, key).push()).toEqual({ pushed: 21, conflicts: 0 });
    left = -1_000;
    save("more");
    const never = new HttpRelayStore("https://relay.example.com", "t", { fetchImpl, sleep: async () => undefined });
    await expect(new SyncClient(store.syncSource(root), never, key).push()).rejects.toThrow("429");
  });

  it("is given the time it asks for, and the user is told once", async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    const fetchImpl = busy(2, { "retry-after": "7" });
    const store = new HttpRelayStore("https://relay.example.com", "t", { fetchImpl, sleep });
    expect(await store.list()).toEqual([]);
    expect(sleep.mock.calls).toEqual([[7_000], [7_000]]);
    expect(said).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{}, 15_000],
    [{ "retry-after": "86400" }, 60_000],
    [{ "retry-after": "soon" }, 15_000],
  ])("is not waited for without end (%j)", async (headers, wait) => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    const store = new HttpRelayStore("https://relay.example.com", "t", { fetchImpl: busy(1_000, headers), sleep });
    await expect(store.list()).rejects.toThrow("429");
    expect(new Set(sleep.mock.calls.flat())).toEqual(new Set([wait]));
    expect(sleep.mock.calls.length).toBeLessThan(10);
  });

  it("isn't waited for where the user is watching", async () => {
    const fetchImpl = busy(1);
    await expect(new HttpRelayStore("https://relay.example.com", "t", { fetchImpl, waits: false }).list()).rejects.toThrow("429");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
