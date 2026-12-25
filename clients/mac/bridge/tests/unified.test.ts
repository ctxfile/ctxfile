import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { IngestStore } from "ctxfile";
import { perform } from "../service.js";

let cacheDir: string, root: string;
const call = (request: unknown) =>
  perform(request, {
    cacheDir,
    request: async () => {
      throw Error("unexpected network");
    },
  });
const threadID = randomUUID();
const entry = { id: randomUUID(), speaker: "Claude", text: "The marker is blue" };
const exchange = (options: object = {}) => call({ action: "exchange", threadID, root, entries: [], ...options });
beforeEach(() => {
  cacheDir = realpathSync(mkdtempSync(join(tmpdir(), "mirror-")));
  root = join(cacheDir, "repo");
  mkdirSync(root);
});
afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

it("automatically resumes the latest shared project thread without crossing projects", async () => {
  const prior = await call({ action: "share", root, title: "Pilot", text: "Old client checkpoint" });
  const linked = await exchange({ discover: true });
  expect(linked.thread).toEqual(prior.thread);
  expect(linked.events?.map((e) => e.text)).toEqual(["Old client checkpoint"]);
  const other = join(cacheDir, "other");
  mkdirSync(other);
  expect((await exchange({ root: other, thread: prior.thread, entries: [entry] })).error).toBe("sync");
  expect((await exchange({ root: other, discover: true })).events).toEqual([]);
});

it("replays an offline write once, round trips it to MCP and imports a second agent's checkpoint", async () => {
  const first = await exchange({ entries: [entry] });
  expect(first.thread?.title).toBe("ctxfile-" + threadID);
  const second = await exchange({ entries: [entry] });
  expect(second.events).toHaveLength(1);
  expect(second.events?.[0]?.revision).toBe(1);
  const resume = await call({ action: "resume", root, id: first.thread?.id });
  expect(resume.text).toContain("The marker is blue");
  await call({ action: "share", root, title: first.thread?.title, text: "External update" });
  const read = await exchange({ thread: first.thread });
  expect(read.events?.map((e) => e.text)).toEqual(["The marker is blue", "External update"]);
});

it("skips private threads and never revives deleted events on retry", async () => {
  const a = await exchange({ entries: [entry] });
  const store = new IngestStore(join(cacheDir, "ingest.db"));
  try {
    const id = a.thread!.id;
    store.remove(root, store.threadSessions(root, id)[0]!.id);
    expect((await exchange({ entries: [entry], thread: a.thread })).events).toEqual([]);
    store.setThreadPrivate(root, id, true);
    expect((await exchange({ thread: a.thread, entries: [entry] })).error).toBe("sync");
    expect((await exchange({ threadID: randomUUID(), discover: true })).thread).toBeUndefined();
    expect(store.threadSessions(root, id)).toEqual([]);
  } finally {
    store.close();
  }
});

it("keeps projectless conversations separate, redacts secrets and limits auto discovery to projects", async () => {
  const secret = "sk-" + "X".repeat(36);
  const shared = await exchange({ root: undefined, entries: [{ ...entry, text: secret }] });
  expect(shared.events?.[0]?.text).toContain("REDACTED");
  expect(JSON.stringify(shared)).not.toContain(secret);
  expect((await exchange({ root: undefined, threadID: randomUUID(), discover: true })).events).toEqual([]);
});

it("lets Memory Center edit, export and forget a fact in the live MCP store", async () => {
  const memory = (options: object) => call({ action: "library", root, ...options });
  const start = await memory({ operation: "add", text: "Use blue" });
  expect(start.facts?.[0]?.text).toBe("Use blue");
  const original = start.facts![0]!;
  const updated = await memory({ operation: "edit", fact: original, text: "Use orange" });
  expect(updated.facts?.map((f) => f.text)).toEqual(["Use orange"]);
  expect((await call({ action: "memory", root })).text).toContain("Use orange");
  expect((await memory({ operation: "edit", fact: original, text: "stale" })).error).toBe("sync");
  expect((await memory({ operation: "forget", fact: updated.facts?.[0] })).facts).toEqual([]);
  expect((await call({ action: "memory", root })).text).toBe("");
});

it("only includes active facts in context and preserves long, multi-part answers", async () => {
  await call({ action: "library", root, operation: "add", text: "Pilot uses rust" });
  const text = "abc🌊 ".repeat(2000);
  const result = await exchange({ entries: [{ ...entry, speaker: "Custom API", text }] });
  expect(result.hints).toContain("Pilot uses rust");
  expect(result.events?.map((e) => e.text)).toEqual([text]);
});

it("honors MCP pause and replays once after resume", async () => {
  const { writeBehaviorState } = await import("ctxfile");
  writeBehaviorState(cacheDir, { autoCapture: true, paused: true });
  expect((await exchange({ entries: [entry] })).error).toBe("sync");
  writeBehaviorState(cacheDir, { autoCapture: true, paused: false });
  expect((await exchange({ entries: [entry] })).events).toHaveLength(1);
});

it("exposes no vault secrets and refuses changed destinations before connecting", async () => {
  const { saveVaultConfig } = await import("ctxfile");
  const file = join(cacheDir, "vault.json");
  const config = {
    name: "Test",
    vaultId: randomUUID(),
    mode: "strict" as const,
    relayUrl: "https://relay.invalid",
    token: "device-token",
  };
  expect((await call({ action: "vaultInfo" })).vault).toBeUndefined();
  saveVaultConfig(config, file);
  const info = await call({ action: "vaultInfo" });
  expect(info.vault?.vaultId).toEqual(config.vaultId);
  expect(JSON.stringify(info)).not.toContain(config.token);
  saveVaultConfig({ ...config, relayUrl: "https://changed.invalid" }, file);
  expect((await call({ action: "vaultSync", root, key: "synthetic", vault: info.vault })).error).toBe("sync");
  saveVaultConfig({ ...config, relayUrl: "http://example.org" }, file);
  expect((await call({ action: "vaultInfo" })).error).toBe("sync");
});

it("removes only the reviewed shared message, including every chunk, while preserving newer turns", async () => {
  const long = { ...entry, text: "ab".repeat(6700) };
  const other = { ...entry, id: randomUUID() };
  const data = await exchange({ entries: [long, other] });
  const remove = { action: "forgetTurn", thread: data.thread, root, eventKey: long.id, text: long.text };
  expect((await call({ ...remove, text: "changed" })).error).toBe("sync");
  expect((await exchange()).events).toHaveLength(2);
  expect((await call(remove)).error).toBeUndefined();
  expect((await exchange({ entries: [long] })).events?.map((e) => e.text)).toEqual([other.text]);
});

it("never tombstones a fact when an edit normalizes to the same MCP identity", async () => {
  const add = await call({ action: "library", root, operation: "add", text: "Keep this" });
  const fact = add.facts?.[0];
  const edited = await call({ action: "library", root, operation: "edit", text: "keep this.", fact });
  expect(edited.facts).toEqual([fact]);
  expect((await exchange()).hints).toContain("Keep this");
});
