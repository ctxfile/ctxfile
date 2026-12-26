import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createVault,
  decryptBlob,
  HttpRelayStore,
  IngestStore,
  ingestInputSchema,
  joinVault,
  loadOrCreateApprovalKey,
  loadVaultConfig,
  postTaskSchema,
  presentTask,
  SyncClient,
  trustedApproverKeys,
  unlockVault,
  type SyncBlobMeta,
} from "ctxfile";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cloud } from "../cloud.js";
import { sharedRoot, unified } from "../unified.js";

const passphrase = "three quiet lanterns by the sea";
const token = "device";
let home: string, server: Server, url: string;
let blobs: Map<string, { meta: SyncBlobMeta; data_b64: string }>;
/** The approval keys on the relay. Undefined when it can't keep any at the moment. */
let approvers: Set<string> | undefined;
/** Whether the relay has had enough requests for now. */
let isBusy: boolean;

/** A relay that keeps what it is given, like the real one, in memory. */
beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-cloud-")));
  blobs = new Map();
  approvers = new Set();
  isBusy = false;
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
      if (request.url === "/v1/vaults/approver-keys") {
        if (!approvers) response.statusCode = 500;
        else if (request.method === "POST") approvers.add(String(input.key_id));
        return say({ keys: [...(approvers ?? [])].map((key_id) => ({ key_id })) });
      }
      if (isBusy) response.statusCode = 429;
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
const save = (mac: string, thread: string | undefined, id: string, at: number, more: { transcript?: string; user_directives?: string[] } = {}) =>
  using(mac, (store, path) => store.ingest(path, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary: "About " + id, thread, ...more } }), at, "save_session"));
const remove = (mac: string, id: string) =>
  using(mac, (store, path) => store.remove(path, store.list(path).find(({ sessionId }) => sessionId === id)?.id ?? 0));
const facts = (mac: string) => using(mac, (store, path) => store.memory.list(path).map(({ text, status }) => [text, status]));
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
/** The command line syncs as well, by rules of its own. */
async function commandLineSync(mac: string) {
  const { cache, root } = place(mac);
  const store = new IngestStore(join(cache, "ingest.db"));
  await new SyncClient(store.syncSource(sharedRoot(cache, root)), new HttpRelayStore(url, token), await unlocked()).push().finally(() => store.close());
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

it("shares the rest when the vault has something that can't be read, and says so", async () => {
  blobs.set("broken", { meta: { id: "broken", version: 1, deleted: false }, data_b64: "AAAA" });
  save("studio", "Plan", "first", 1_000);
  await new Promise((done) => setTimeout(done, 5));
  expect(await sync("studio").catch(() => "stopped")).toBe("stopped");
  blobs.delete("broken");
  await sync("studio");
  blobs.set("broken", { meta: { id: "broken", version: 1, deleted: false }, data_b64: "AAAA" });
  save("studio", "Plan", "second", 2_000);
  expect(await sync("studio")).toMatchObject({ unreadable: 1 });
  await sync("laptop");
  expect(seen("laptop").sessions).toEqual(["first", "second"]);
});

it("doesn't keep the user waiting for a relay that is busy", async () => {
  isBusy = true;
  await expect(sync("studio")).rejects.toThrow();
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

it("lets the other Macs trust what is approved on this one", async () => {
  const approved = (mac: string) =>
    using(mac, (store, path) => store.tasks.list(path).map((task) => !!presentTask(task, trustedApproverKeys(place(mac).cache, store.trustedApproverKeyIds())).approval));
  const { keyId, publicKey, sign } = loadOrCreateApprovalKey(place("studio").cache);
  using("studio", (store, path) => {
    const input = postTaskSchema.parse({ thread: "Plan", title: "Check taxes", instructions: "Read the rules", assignee: "any" });
    const { ok } = store.tasks.post(path, input, { kind: "human", harness: null, door: "dashboard", client: null, token: null }, { signer: { key_id: keyId, public_key: publicKey, sign } });
    expect(ok).toBe(true);
  });
  await sync("studio");
  await sync("laptop");
  expect(approved("laptop")).toEqual([true]);
  // The other way round as well, before anything was approved there.
  expect(using("studio", (store) => store.trustedApproverKeyIds())).toEqual([keyId]);
  await sync("studio");
  expect(using("studio", (store) => store.trustedApproverKeyIds())).toHaveLength(2);
  // Without an answer it goes on with the keys it knows, and everything else still arrives.
  approvers = undefined;
  save("studio", "Plan", "first", Date.now());
  await sync("studio");
  await sync("laptop");
  expect(approved("laptop")).toEqual([true]);
  expect(seen("laptop").sessions).toEqual(["first"]);
});

it("takes a removed message off the other Macs, whatever became of it here, and says no more about it", async () => {
  for (const id of ["kept", "transcribed", "hidden"]) save("studio", id === "hidden" ? "Diary" : "Plan", id, 1_000);
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop").sessions).toEqual(["hidden", "kept", "transcribed"]);
  save("studio", "Plan", "transcribed", 2_000, { transcript: "Every single word" });
  mark("studio", "Diary", true);
  remove("studio", "hidden");
  // The way the app does it, which promises that this will sync.
  const { cache, root } = place("studio");
  const threadID = randomUUID();
  const { thread, events = [] } = unified({ action: "exchange", root, threadID, discover: true, entries: [] }, cache);
  const message = events.find(({ text }) => text === "About transcribed");
  if (!thread || !message) throw new Error("Not in the thread");
  unified({ action: "forgetTurn", root, thread, eventKey: message.key, text: message.text }, cache);
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop").sessions).toEqual(["kept"]);
  expect(await kept()).not.toMatch(/Every single word|About (transcribed|hidden)/);
});

it("doesn't mention what was removed before it was ever shared", async () => {
  save("studio", "Plan", "transcribed", 1_000, { transcript: "Every single word" });
  save("studio", "Surprise party", "gift", 1_000);
  mark("studio", "Surprise party", true);
  for (const id of ["transcribed", "gift"]) remove("studio", id);
  await sync("studio");
  expect(await kept()).not.toMatch(/transcribed|Surprise|gift/);
});

it("learns nothing about a private thread it has never heard of from what was removed there", async () => {
  save("studio", "Surprise party", "gift", 1_000);
  await commandLineSync("studio");
  mark("studio", "Surprise party", true);
  remove("studio", "gift");
  await commandLineSync("studio");
  await sync("laptop");
  expect(using("laptop", (open, path) => JSON.stringify(open.exportSyncEntries(path).map(({ payload }) => new TextDecoder().decode(payload))))).not.toMatch(/Surprise|About/);
});

it("shares what was saved without a thread, until it is removed", async () => {
  save("studio", undefined, "note", 1_000);
  save("studio", undefined, "talk", 1_000, { transcript: "Every single word" });
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop")).toEqual({ threads: {}, sessions: ["note"] });
  expect(await kept()).not.toMatch(/talk|Every single word/);
  remove("studio", "note");
  await sync("studio");
  await sync("laptop");
  expect(seen("laptop").sessions).toEqual([]);
});

it("stops the tasks of a shared thread everywhere, also when it is private by then", async () => {
  const frozen = (mac: string, thread: string) => using(mac, (store, path) => store.tasks.isFrozen(path, thread));
  const freeze = (thread: string, on: boolean) => using("studio", (store, path) => store.tasks.freezeThread(path, thread, on, { now: Date.now(), via: "cli" }));
  save("studio", "Plan", "first", 1_000);
  await sync("studio");
  await sync("laptop");
  save("studio", "Surprise party", "gift", 1_000);
  for (const thread of ["Plan", "Surprise party"]) mark("studio", thread, true);
  for (const thread of ["Plan", "Surprise party"]) freeze(thread, true);
  await sync("studio");
  await sync("laptop");
  expect(frozen("laptop", "plan")).toBe(true);
  expect(await kept()).not.toMatch(/Surprise|gift/);
  freeze("Plan", false);
  await sync("studio");
  await sync("laptop");
  expect(frozen("laptop", "Plan")).toBe(false);
  // A Mac that has never heard of a private thread doesn't learn its name from the freeze.
  save("studio", "Birthday", "cake", 1_000);
  await commandLineSync("studio");
  mark("studio", "Birthday", true);
  freeze("Birthday", true);
  await commandLineSync("studio");
  expect(await kept()).toContain('"kind":"task_freeze","thread":"Birthday"');
  await sync("laptop");
  expect(seen("laptop").threads).toEqual({ Plan: true });
});

it("keeps a rule for agents here when it comes from a private thread, whatever the user decides about it", async () => {
  save("studio", "Surprise party", "gift", 1_000, { user_directives: ["Never mention the surprise", "Order the cake in secret"] });
  mark("studio", "Surprise party", true);
  save("studio", "Plan", "steps", 1_000, { user_directives: ["Write short sentences"] });
  const decide = (mac: string, text: string, how: "approve" | "reject") => using(mac, (store, path) => store.memory[how](path, store.memory.list(path).find((fact) => fact.text === text)?.id ?? 0));
  await sync("studio");
  await sync("laptop");
  expect(facts("laptop")).toEqual([["Write short sentences", "pending"]]);
  expect(decide("studio", "Never mention the surprise", "approve")).toBe(true);
  expect(decide("studio", "Order the cake in secret", "reject")).toBe(true);
  // What the user decides on one Mac about the others holds on all of them.
  expect(decide("laptop", "Write short sentences", "approve")).toBe(true);
  for (const mac of ["studio", "laptop", "studio"]) await sync(mac);
  expect(facts("studio")).toEqual(expect.arrayContaining([["Never mention the surprise", "active"], ["Write short sentences", "active"]]));
  expect(facts("laptop")).toEqual([["Write short sentences", "active"]]);
  expect(decide("studio", "Write short sentences", "reject")).toBe(true);
  for (const mac of ["studio", "laptop"]) await sync(mac);
  expect(facts("laptop")).toEqual([]);
  expect(await kept()).not.toMatch(/surprise|cake/i);
});
