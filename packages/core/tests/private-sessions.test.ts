import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { ingestInputSchema } from "../src/ingest.js";
import { createRuntime } from "../src/runtime.js";
import { createServerForRuntime } from "../src/server.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { SyncClient } from "../src/sync/client.js";
import { decryptBlob } from "../src/sync/crypto.js";
import { closeRuntime } from "./support/runtime.js";
import { TestRelay } from "./support/relay.js";

const root = "/projects/shop";
let dir: string;
let key: Uint8Array;
let relay: TestRelay;
let opened: IngestStore[];
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-private-"));
  key = new Uint8Array(randomBytes(32));
  relay = new TestRelay();
  opened = [];
});
afterEach(() => {
  for (const store of opened) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function save(store: IngestStore, project: string, { thread, id, summary, at, transcript }: { thread?: string; id: string; summary: string; at: number; transcript?: string }) {
  const session = { session_id: id, summary, ...(thread ? { thread } : {}), ...(transcript ? { transcript } : {}) };
  return store.ingest(project, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session }), at, "save_session");
}

function computer(name: string) {
  const store = new IngestStore(path.join(dir, `${name}.db`));
  opened.push(store);
  const client = new SyncClient(store.syncSource(root), relay, key);
  const threadId = (title: string) => store.listThreads(root).find((thread) => thread.title === title)!.id;
  return {
    store,
    sync: () => client.sync(),
    save: (session: Parameters<typeof save>[2]) => save(store, root, session),
    remove: (id: string, at: number) => expect(store.remove(root, store.list(root).find(({ sessionId }) => sessionId === id)!.id, at)).toBe(true),
    mark: (title: string, isPrivate: boolean, at: number) => expect(store.setThreadPrivate(root, threadId(title), isPrivate, at)).toBe(true),
    sessions: () => store.list(root).map((s) => `${s.threadTitle}: ${s.summary}${s.transcript ? ` [${s.transcript}]` : ""}`).sort(),
  };
}

async function meet(...computers: { sync(): Promise<unknown> }[]): Promise<void> {
  for (let i = 0; i < 3; i += 1) for (const { sync } of computers) await sync();
}

/** All that the vault holds, as a chat app would get it from the relay. */
async function kept(): Promise<string> {
  const texts = await Promise.all([...relay.blobs].map(async ([id, { data }]) => new TextDecoder().decode(await decryptBlob(key, data, id))));
  return texts.join("\n");
}

describe("a session that moved to a private thread", () => {
  function moved() {
    const [a, b] = [computer("a"), computer("b")];
    a.save({ thread: "Work", id: "gift", summary: "Buying a ring for Kim.", at: 1_000 });
    a.save({ thread: "Diary", id: "x", summary: "x", at: 1_000 });
    return { a, b, move: () => a.save({ thread: "Diary", id: "gift", summary: "It is a gold ring.", at: 2_000 }) };
  }

  it("is no longer in the vault or on other computers under its old thread", async () => {
    const { a, b, move } = moved();
    a.mark("Diary", true, 1_100);
    await meet(a, b);
    expect(b.sessions()).toContain("Work: Buying a ring for Kim.");
    move();
    await meet(a, b);
    expect(await kept()).not.toMatch(/ring/);
    expect(b.sessions().join()).not.toContain("ring");
    expect(a.sessions()).toContain("Diary: It is a gold ring.");
  });

  it("is gone there as well when the thread became private only after the move", async () => {
    const { a, b, move } = moved();
    await meet(a, b);
    move();
    a.mark("Diary", true, 2_100);
    await meet(a, b);
    expect(await kept()).not.toMatch(/ring/);
  });

  it("comes back everywhere once the thread is public again", async () => {
    const { a, b, move } = moved();
    a.mark("Diary", true, 1_100);
    await meet(a, b);
    move();
    await meet(a, b);
    a.mark("Diary", false, 3_000);
    await meet(a, b);
    expect(b.sessions()).toContain("Diary: It is a gold ring.");
    expect(a.sessions()).toEqual(b.sessions());
  });

  it("stays on another computer where it is in that private thread too", async () => {
    const { a, b, move } = moved();
    await meet(a, b);
    a.mark("Diary", true, 1_100);
    await meet(a, b);
    b.save({ thread: "Diary", id: "gift", summary: "Kim's size is 52.", at: 1_900 });
    move();
    await meet(a, b);
    expect(b.sessions()).toContain("Diary: Kim's size is 52.");
    expect(a.sessions()).toContain("Diary: It is a gold ring.");
  });

  it("leaves what was synced before where it is while its thread is only marked private", async () => {
    const { a, b } = moved();
    await meet(a, b);
    a.mark("Work", true, 1_100);
    a.save({ thread: "Work", id: "gift", summary: "It is a gold ring.", at: 2_000 });
    await meet(a, b);
    expect(b.sessions()).toContain("Work: Buying a ring for Kim.");
    expect(await kept()).not.toContain("gold");
  });
});

describe("a session with the id of one in a private thread here", () => {
  it("neither replaces that one nor takes its conversation to the vault", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000, transcript: "USER: I am ill." });
    a.mark("Diary", true, 1_100);
    await meet(a);
    b.save({ thread: "Work", id: "monday", summary: "Weekly report.", at: 2_000 });
    await meet(b, a);
    expect(a.sessions()).toEqual(["Diary: Dear diary. [USER: I am ill.]"]);
    a.save({ thread: "Work", id: "monday", summary: "Weekly report, second part.", at: 3_000 });
    a.save({ thread: "Work", id: "monday", summary: "Weekly report, third part.", at: 4_000 });
    await meet(a, b);
    expect(await kept()).not.toMatch(/diary\.|ill/i);
    expect(a.sessions()).toEqual(["Diary: Dear diary. [USER: I am ill.]", "Work: Weekly report, third part."]);
    expect(b.sessions()).toEqual(["Work: Weekly report, third part.", "Work: Weekly report."]);
    a.mark("Diary", false, 5_000);
    await meet(a, b);
    expect(a.sessions()).toEqual(["Diary: Dear diary. [USER: I am ill.]", "Work: Weekly report, third part.", "Work: Weekly report."]);
    expect(b.sessions()).toEqual(a.sessions());
  });

  it("isn't removed with that one, and shows up here then", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000 });
    a.mark("Diary", true, 1_100);
    b.save({ thread: "Work", id: "monday", summary: "Weekly report.", at: 2_000 });
    await meet(b, a);
    a.remove("monday", 3_000);
    await meet(a, b);
    expect(b.sessions()).toEqual(["Work: Weekly report."]);
    expect(a.sessions()).toEqual(["Work: Weekly report."]);
  });

  it("can be removed for good once it took the id over", async () => {
    const [a, b, c] = [computer("a"), computer("b"), computer("c")];
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000 });
    await meet(a, c);
    a.mark("Diary", true, 1_100);
    await meet(a, c);
    b.save({ thread: "Work", id: "monday", summary: "Weekly report.", at: 2_000 });
    await b.sync();
    await a.sync();
    c.remove("monday", 3_000);
    await meet(c, a, b);
    a.save({ thread: "Work", id: "monday", summary: "Weekly report again.", at: 4_000 });
    await meet(a, b, c);
    a.remove("monday", 5_000);
    await meet(a, b, c);
    expect([a, b, c].map(({ sessions }) => sessions())).toEqual([[], [], []]);
  });

  it("keeps both once the private thread is shared, even if its new id is taken as well", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save({ thread: "Secret", id: "monday", summary: "Hush.", at: 1_000 });
    a.mark("Secret", true, 1_100);
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_200 });
    a.store.remove(root, a.store.list(root).find(({ threadTitle }) => threadTitle === "Secret")!.id, 1_300);
    a.save({ thread: "Diary", id: "monday", summary: "I am ill.", at: 1_400 });
    a.mark("Diary", true, 1_500);
    b.save({ thread: "Work", id: "monday", summary: "Weekly report.", at: 2_000 });
    await meet(b, a);
    a.mark("Diary", false, 3_000);
    await meet(a, b);
    const all = ["Diary: Dear diary.", "Diary: I am ill.", "Work: Weekly report."];
    expect([a.sessions(), b.sessions()]).toEqual([all, all]);
  });

  it("takes nothing out of a private thread by the id that it got here either", () => {
    const a = computer("a");
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000 });
    a.mark("Diary", true, 1_100);
    const { sessionId } = a.save({ thread: "Work", id: "monday", summary: "Weekly report.", at: 2_000 });
    a.save({ thread: "Diary", id: sessionId, summary: "I am ill.", at: 3_000 });
    a.save({ thread: "Work", id: "monday", summary: "Weekly report again.", at: 4_000 });
    expect(a.sessions()).toEqual(["Diary: Dear diary.", "Diary: I am ill.", "Work: Weekly report again."]);
  });

  it.each([undefined, "Work"])("doesn't take it along when it is removed elsewhere (thread %s)", async (thread) => {
    const [a, b] = [computer("a"), computer("b")];
    a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000 });
    a.mark("Diary", true, 1_100);
    b.save({ ...(thread ? { thread } : {}), id: "monday", summary: "Weekly report.", at: 2_000 });
    b.remove("monday", 3_000);
    // Only a session that the vault has can be removed there.
    relay.blobs.clear();
    await meet(b, a);
    b.save({ ...(thread ? { thread } : {}), id: "monday", summary: "Weekly report.", at: 4_000 });
    await meet(b, a);
    b.remove("monday", 5_000);
    await meet(b, a);
    expect(a.sessions()).toEqual(["Diary: Dear diary."]);
  });
});

it("removes a private session on every computer that has it", async () => {
  const [a, b] = [computer("a"), computer("b")];
  a.save({ thread: "Diary", id: "monday", summary: "Dear diary.", at: 1_000 });
  await meet(a, b);
  a.mark("Diary", true, 1_100);
  await meet(a, b);
  b.remove("monday", 2_000);
  await meet(b, a);
  expect(a.sessions()).toEqual([]);
  expect(await kept()).not.toContain("Dear diary");
});

it("agrees about a session that one computer removed and another changed while its clock was ahead", async () => {
  const [a, b] = [computer("a"), computer("b")];
  a.save({ thread: "Work", id: "s", summary: "Saved where the clock is an hour ahead.", at: 10_000_000 });
  a.save({ thread: "Work", id: "t", summary: "Saved a moment later.", at: 10_000_001 });
  await meet(a, b);
  for (const id of ["s", "t"]) {
    a.remove(id, 5_000);
    b.save({ thread: "Work", id, summary: "Went on here.", at: 6_000 });
  }
  await meet(a, b);
  expect(a.sessions()).toEqual(b.sessions());
});

it("brings along how a task ended in a private thread once the thread is public again", async () => {
  const [a, b] = [computer("a"), computer("b")];
  const input = { thread: "Plan", title: "Compare offers", instructions: "x", input_artifacts: [], assignee: "any", capabilities: ["read:thread" as const] };
  const posted = a.store.tasks.post(root, input, { kind: "agent", harness: "claude", door: "stdio", client: null, token: null }, { now: 1_000 });
  if (!posted.ok) throw new Error(posted.error);
  const { task_id } = posted.task;
  await meet(a, b);
  a.mark("Plan", true, 2_000);
  const agent = (now: number) => ({ now, harness: "claude", sessionId: null, proposals: "ask" as const });
  expect(a.store.tasks.agentAction(root, { task_id, action: "claim" }, agent(2_100)).ok).toBe(true);
  expect(a.store.tasks.agentAction(root, { task_id, action: "complete", result: { summary: "Offer B is cheaper.", artifacts: [] } }, agent(2_200)).ok).toBe(true);
  await meet(a, b);
  expect(b.store.tasks.get(root, task_id, 2_500)).toMatchObject({ state: "completed", result: null });
  a.mark("Plan", false, 3_000);
  await meet(a, b);
  expect(b.store.tasks.get(root, task_id, 4_000)?.result?.summary).toBe("Offer B is cheaper.");
  expect(a.store.tasks.takeConflicts() + b.store.tasks.takeConflicts()).toBe(0);
});

it("lets nobody pull a session out of a private thread by its id over HTTP", async () => {
  const [home, project] = [path.join(dir, "home"), mkdtempSync(path.join(dir, "project-"))];
  const config = loadConfig({ root: project, env: {}, homedir: home });
  const runtime = createRuntime(config, { homedir: home, summarizer: null });
  const store = runtime.ingest!;
  save(store, config.root, { thread: "Party", id: "cake", summary: "Ordered the cake.", at: Date.now() - 5_000, transcript: "USER: a secret cake" });
  store.setThreadPrivate(config.root, store.listThreads(config.root)[0]!.id, true);
  const server = createServerForRuntime(config, runtime, { surface: "http", scopes: ["write:sessions"] });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  const client = new Client({ name: "claude", version: "0" });
  await client.connect(local);
  try {
    for (const summary of ["Hello.", "Hello again."]) await client.callTool({ name: "save_session", arguments: { harness: "claude", session_id: "cake", summary, thread: "Work" } });
    const sessions = store.list(config.root).map(({ threadTitle, summary, transcript, revision }) => ({ threadTitle, summary, transcript, revision }));
    expect(sessions).toHaveLength(2);
    expect(sessions).toEqual(
      expect.arrayContaining([
        { threadTitle: "Party", summary: "Ordered the cake.", transcript: "USER: a secret cake", revision: 1 },
        { threadTitle: "Work", summary: "Hello again.", transcript: null, revision: 2 },
      ])
    );
  } finally {
    await client.close();
    closeRuntime(runtime);
  }
});
