import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, decryptBlob, HttpRelayStore, IngestStore, ingestInputSchema, joinVault, loadVaultConfig, SyncClient, unlockVault, type SyncBlobMeta } from "ctxfile";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cloud } from "../cloud.js";
import { sharedRoot } from "../unified.js";

const passphrase = "three quiet lanterns by the sea";
const token = "device";
let home: string, server: Server, url: string;
let blobs: Map<string, { meta: SyncBlobMeta; data_b64: string }>;

/** A relay that keeps what it is given, like the real one, in memory. */
beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-cloud-")));
  blobs = new Map();
  let vault: Record<string, unknown> = {};
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (data: Buffer) => (body += data.toString()));
    request.on("end", () => {
      const say = (value: unknown) => response.setHeader("content-type", "application/json").end(JSON.stringify(value));
      const input = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      if (request.url === "/v1/vaults") vault = { ...input, vault_id: "v1" };
      if (request.url === "/v1/vaults") return say({ vault_id: "v1", token });
      if (request.url === "/v1/vaults/me") return say(vault);
      if (request.url === "/v1/blobs") return say({ blobs: [...blobs.values()].map(({ meta }) => meta) });
      const id = request.url?.split("/").at(-1) ?? "";
      if (request.method === "PUT") blobs.set(id, { meta: { id, version: Number(input.version), deleted: !!input.deleted }, data_b64: String(input.data_b64) });
      const blob = blobs.get(id);
      if (!blob) response.statusCode = 404;
      say(blob ?? {});
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  url = "http://127.0.0.1:" + (address && typeof address === "object" ? address.port : 0);
  for (const name of ["studio", "laptop"]) mkdirSync(join(home, name, "shop"), { recursive: true });
  await createVault({ relayUrl: url, name: "Test", mode: "strict", passphrase, kdf: { opsLimit: 1, memLimit: 8192 }, configPath: join(home, "studio/vault.json") });
  await joinVault({ relayUrl: url, token, passphrase, configPath: join(home, "laptop/vault.json") });
});
afterEach(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
});

const place = (mac: string) => ({ cache: join(home, mac), root: join(home, mac, "shop") });
const sync = (mac: string) => cloud({ action: "vaultSync", vault: { vaultId: "v1", relayUrl: url, mode: "strict" }, root: place(mac).root, key: passphrase }, place(mac).cache);
function using<Result>(mac: string, work: (store: IngestStore, path: string) => Result): Result {
  const { cache, root } = place(mac);
  const store = new IngestStore(join(cache, "ingest.db"));
  try {
    return work(store, sharedRoot(cache, root));
  } finally {
    store.close();
  }
}
const save = (mac: string, thread: string, id: string, at: number) =>
  using(mac, (store, path) => store.ingest(path, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary: "About " + id, thread } }), at, "save_session"));
const mark = (mac: string, thread: string, isPrivate: boolean) =>
  using(mac, (store, path) => store.setThreadPrivate(path, store.listThreads(path).find(({ title }) => title === thread)?.id ?? 0, isPrivate));
const seen = (mac: string) =>
  using(mac, (store, path) => ({
    threads: Object.fromEntries(store.listThreads(path).map((thread) => [thread.title, thread.private])),
    sessions: store.list(path).map(({ sessionId }) => sessionId).sort(),
  }));
async function unlocked() {
  const config = loadVaultConfig(join(home, "studio/vault.json"));
  if (!config) throw new Error("No vault");
  return unlockVault(config, passphrase);
}
/** What someone with the key could read on the relay. */
async function kept() {
  const key = await unlocked();
  const texts = await Promise.all([...blobs].map(async ([id, { data_b64 }]) => new TextDecoder().decode(await decryptBlob(key, new Uint8Array(Buffer.from(data_b64, "base64")), id))));
  return texts.join("\n");
}

it("tells the other Macs that a shared thread is private now, and nothing that was added to it since", async () => {
  save("studio", "Plan", "first", 1_000);
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: { Plan: false }, sessions: ["first"] });
  mark("studio", "Plan", true);
  save("studio", "Plan", "second", 2_000);
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: { Plan: true }, sessions: ["first"] });
  expect(await kept()).not.toContain("second");
  // The laptop keeps to it as well.
  save("laptop", "Plan", "third", 3_000);
  await sync("laptop");
  expect(await kept()).not.toContain("third");
});

it("never mentions a thread that was private from the start", async () => {
  save("studio", "Surprise party", "gift", 1_000);
  mark("studio", "Surprise party", true);
  save("studio", "Plan", "first", 1_000);
  await sync("studio");
  expect(await kept()).not.toMatch(/Surprise|gift/);
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: { Plan: false }, sessions: ["first"] });
});

it("shares a thread again once it is no longer private, all at once", async () => {
  save("studio", "Plan", "first", 1_000);
  await sync("studio");
  await sync("laptop");
  mark("studio", "Plan", true);
  save("studio", "Plan", "second", 2_000);
  await sync("studio");
  await sync("laptop");
  mark("studio", "Plan", false);
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: { Plan: false }, sessions: ["first", "second"] });
});

it("doesn't forget that a thread is private when another Mac goes on in it", async () => {
  save("studio", "Plan", "first", 1_000);
  await sync("studio");
  await sync("laptop");
  mark("studio", "Plan", true);
  save("studio", "Plan", "second", Date.now() + 1_000);
  // The laptop doesn't know yet, and has the newer thread.
  save("laptop", "Plan", "third", Date.now() + 60_000);
  await sync("studio");
  await sync("laptop");
  await sync("studio");
  await sync("laptop");
  expect(seen("studio")).toEqual({ threads: { Plan: true }, sessions: ["first", "second"] });
  expect(seen("laptop")).toEqual({ threads: { Plan: true }, sessions: ["first", "third"] });
  expect(await kept()).not.toMatch(/second|third/);
});

it("keeps out of the vault what this Mac calls private, whatever the vault says", async () => {
  save("laptop", "Plan", "first", Date.now() + 60_000);
  await sync("laptop");
  save("studio", "Plan", "mine", 1_000);
  mark("studio", "Plan", true);
  await sync("studio");
  expect(seen("studio").threads).toEqual({ Plan: true });
  expect(await kept()).not.toContain("mine");
  await sync("laptop");
  expect(seen("laptop").threads).toEqual({ Plan: true });
});

it("keeps a private thread private however its name is written", async () => {
  save("studio", "Überraschung", "first", 1_000);
  await sync("studio");
  await sync("laptop");
  mark("studio", "Überraschung", true);
  save("studio", "überraschung", "gift", 2_000);
  await sync("studio");
  expect(await kept()).not.toContain("gift");
  await sync("laptop");
  expect(seen("laptop").threads).toEqual({ Überraschung: true });
});

it("leaves out what is in a private thread it has never heard of", async () => {
  const key = await unlocked();
  const { cache, root } = place("studio");
  async function commandLineSync() {
    const store = new IngestStore(join(cache, "ingest.db"));
    await new SyncClient(store.syncSource(sharedRoot(cache, root)), new HttpRelayStore(url, token), key).push().finally(() => store.close());
  }
  // It became private only after the command line had shared it.
  save("studio", "Surprise party", "gift", 1_000);
  await commandLineSync();
  mark("studio", "Surprise party", true);
  await commandLineSync();
  expect(await kept()).toContain("gift");
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: {}, sessions: [] });
});
