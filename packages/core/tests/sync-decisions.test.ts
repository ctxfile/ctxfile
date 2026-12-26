import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestInputSchema } from "../src/ingest.js";
import { memoryId, memoryInputSchema } from "../src/memory.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { SyncClient } from "../src/sync/client.js";
import { decryptBlob, deriveBlobId, encryptBlob } from "../src/sync/crypto.js";
import { postTaskSchema, type TaskActor } from "../src/tasks.js";
import { TestRelay } from "./support/relay.js";

// What the user decided (private or not, frozen or not) has to reach every
// computer in the vault, in whatever order the computers sync and wherever a
// sync is cut off.

const root = "/projects/shop";
const AGENT: TaskActor = { kind: "agent", harness: "claude", door: "post_task", client: null, token: null };
let dir: string;
let key: Uint8Array;
let relay: TestRelay;
let opened: IngestStore[];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-decisions-"));
  key = new Uint8Array(randomBytes(32));
  relay = new TestRelay();
  opened = [];
});

afterEach(() => {
  for (const store of opened) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function computer(name: string) {
  const store = new IngestStore(path.join(dir, `${name}.db`));
  opened.push(store);
  const client = new SyncClient(store.syncSource(root), relay, key);
  const thread = (title: string) => {
    const found = store.listThreads(root).find((t) => t.title === title);
    if (!found) throw new Error(`${name} has no thread ${title}`);
    return found;
  };
  const fact = (text: string) => {
    const found = store.memory.list(root).find((f) => f.text === text);
    if (!found) throw new Error(`${name} doesn't know ${text}`);
    return found;
  };
  return {
    store,
    client,
    sync: () => client.sync(),
    save: (title: string, id: string, at: number) =>
      store.ingest(
        root,
        ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary: `About ${id}`, thread: title } }),
        at,
        "save_session"
      ),
    mark: (title: string, isPrivate: boolean, at: number) => expect(store.setThreadPrivate(root, thread(title).id, isPrivate, at)).toBe(true),
    isPrivate: (title: string) => thread(title).private,
    active: (title: string) => Date.parse(thread(title).lastActiveAt),
    learn: (text: string, at: number, category: "preference" | "instruction" = "preference") =>
      store.memory.import(root, memoryInputSchema.parse({ ctxfile_memory_schema: "1", source: { harness: "claude" }, scope: "project", complete: true, entries: [{ category, text, origin: "stored", date: null }] }), at),
    reject: (text: string, at: number) => expect(store.memory.reject(root, fact(text).id, at)).toBe(true),
    approve: (text: string, at: number) => expect(store.memory.approve(root, fact(text).id, at)).toBe(true),
    facts: () => Object.fromEntries(store.memory.list(root).map(({ text, status }) => [text, status])),
    post: (thread: string, title: string, at: number) => {
      const posted = store.tasks.post(root, postTaskSchema.parse({ thread, title, instructions: "Do it.", assignee: "any" }), AGENT, { now: at });
      if (!posted.ok) throw new Error(posted.error);
      return posted.task.task_id;
    },
    act: (id: string, action: "claim" | "renew" | "release", now: number) =>
      store.tasks.agentAction(root, { task_id: id, action }, { now, harness: "claude", sessionId: null, proposals: "ask" }),
    cancel: (id: string, now: number) => expect(store.tasks.humanAction(root, id, { kind: "cancel" }, { now, via: "cli" }).ok).toBe(true),
    freeze: (title: string, frozen: boolean, now: number) => store.tasks.freezeThread(root, title, frozen, { now, via: "cli" }),
    task: (id: string, now: number) => store.tasks.get(root, id, now),
    sessions: () => store.list(root).map(({ sessionId }) => sessionId).sort(),
  };
}

type Computer = ReturnType<typeof computer>;

async function rounds(computers: Computer[], count = 2): Promise<void> {
  for (let i = 0; i < count; i += 1) for (const { sync } of computers) await sync();
}

/** Nothing is left to send or fetch, for anybody. */
async function settled(computers: Computer[]): Promise<void> {
  for (const { sync } of computers) expect(await sync()).toEqual({ pushed: 0, applied: 0, conflicts: 0 });
}

async function onRelay(naturalId: string): Promise<Record<string, unknown> | null> {
  const id = await deriveBlobId(key, naturalId);
  const blob = relay.blobs.get(id);
  return blob ? (JSON.parse(new TextDecoder().decode(await decryptBlob(key, blob.data, id))) as Record<string, unknown>) : null;
}

/** What a computer with an older ctxfile leaves on the relay. */
async function olderBuildWrites(naturalId: string, version: number, payload: Record<string, unknown>): Promise<void> {
  const id = await deriveBlobId(key, naturalId);
  await relay.put(id, { id, version, deleted: payload.deleted === true }, await encryptBlob(key, new TextEncoder().encode(JSON.stringify(payload)), id));
}

describe("the private mark of a thread", () => {
  async function sharedBy(...names: string[]): Promise<Computer[]> {
    const computers = names.map(computer);
    computers[0]?.save("Plan", "first", 1_000);
    await rounds(computers);
    return computers;
  }

  it("follows the newest decision, whatever the activity in the thread", async () => {
    const [a, b, c] = (await sharedBy("a", "b", "c")) as [Computer, Computer, Computer];
    c.mark("Plan", true, 1_500);
    await rounds([c, a, b]);
    a.mark("Plan", false, 1_700);
    a.mark("Plan", true, 3_000);
    b.mark("Plan", false, 2_000);
    c.store.ensureThread(root, "Plan", 4_000);
    await c.sync();
    await rounds([a, b, c], 1);
    expect([a, b, c].map(({ isPrivate }) => isPrivate("Plan"))).toEqual([true, true, true]);
    expect(await onRelay("thread:plan")).toMatchObject({ private: true, private_at: 3_000 });
    await settled([a, b, c]);
  });

  it("arrives in the end, wherever the upload was cut off", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    for (const through of [0, 1, 2, 3]) {
      const title = `Plan ${through}`;
      const at = 10_000 * (through + 1);
      a.save(title, `${title} first`, at);
      await rounds([a, b]);
      a.save("Plan", `more ${through}`, at + 1);
      a.mark(title, true, at + 2);
      a.save(title, `${title} second`, at + 3);
      // Some records get through, then the connection is gone.
      const before = relay.stored;
      relay.beforePut = () => {
        if (relay.stored - before >= through) throw new Error("connection lost");
      };
      await a.sync().catch((error: unknown) => expect(error).toMatchObject({ message: "connection lost" }));
      relay.beforePut = () => undefined;
      await b.sync();
      await rounds([a, b]);
      expect([a.isPrivate(title), b.isPrivate(title)]).toEqual([true, true]);
      await settled([a, b]);
    }
  });

  it("is not missed when an entry of an older build came without its thread", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    const session = await onRelay("session:claude:first");
    a.mark("Plan", true, 3_000);
    // Older builds send the entries first, and the thread when all else is done.
    await olderBuildWrites("session:claude:second", 3_000, { ...session, session_id: "second", updated_at: 3_000 });
    await b.sync();
    expect(b.active("Plan")).toBe(3_000);
    await rounds([a, b]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
  });

  it("wins when both decided or went on in the very same millisecond", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    a.mark("Plan", true, 5_000);
    b.save("Plan", "second", 5_000);
    await rounds([b, a]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
    a.mark("Plan", false, 6_000);
    await rounds([a, b]);
    a.mark("Plan", true, 7_000);
    b.mark("Plan", false, 7_000);
    await rounds([b, a]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
    await settled([a, b]);
  });

  it("is not overwritten by a computer that read the relay before it arrived", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    a.mark("Plan", true, 2_000);
    b.save("Plan", "second", 3_000);
    let done = false;
    relay.beforePut = async () => {
      if (done) return;
      done = true;
      await a.sync();
    };
    await b.sync();
    expect(b.isPrivate("Plan")).toBe(true);
    expect(await onRelay("thread:plan")).toMatchObject({ private: true, private_at: 2_000 });
    await rounds([a, b]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
    await settled([a, b]);
  });

  it("is not undone by an older build that knows nothing of its time", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    a.mark("Plan", true, 2_000);
    await rounds([a, b]);
    const { private_at: _, ...old } = (await onRelay("thread:plan")) as Record<string, unknown>;
    await olderBuildWrites("thread:plan", 9_000, { ...old, private: false, last_active: 9_000 });
    await rounds([b, a]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
    // The older build takes the mark from here, as this is newer than its own.
    const back = await onRelay("thread:plan");
    expect(back).toMatchObject({ private: true, private_at: 2_000 });
    expect(back?.last_active).toBeGreaterThan(9_000);
    await settled([a, b]);
  });

  it("can still be set by an older build, and lifted again here", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    const { private_at: _, ...old } = (await onRelay("thread:plan")) as Record<string, unknown>;
    await olderBuildWrites("thread:plan", 2_000, { ...old, private: true, last_active: 2_000 });
    await rounds([a, b]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
    b.mark("Plan", false, 3_000);
    await rounds([b, a]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([false, false]);
    await settled([a, b]);
  });

  it("doesn't get a newer time from an older build that merely went on in the thread", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    a.mark("Plan", true, 2_000);
    await rounds([a, b]);
    const { private_at: _, ...old } = (await onRelay("thread:plan")) as Record<string, unknown>;
    await olderBuildWrites("thread:plan", 9_000, { ...old, last_active: 9_000 });
    await a.sync();
    b.mark("Plan", false, 5_000);
    await rounds([b, a]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([false, false]);
    await settled([a, b]);
  });

  it("settles computers that already disagreed before this version", async () => {
    const [a, b] = (await sharedBy("a", "b")) as [Computer, Computer];
    // Left behind by the version before: the same clock, but not the same mark.
    for (const [name, isPrivate] of [["a", 1], ["b", 0]] as const) {
      const db = new Database(path.join(dir, `${name}.db`));
      db.prepare("UPDATE threads SET private = ?, private_at = ?, last_active = 4000").run(isPrivate, isPrivate ? 4_000 : 0);
      db.exec("DELETE FROM sync_agreed");
      db.close();
    }
    await rounds([a, b]);
    expect([a.isPrivate("Plan"), b.isPrivate("Plan")]).toEqual([true, true]);
  });

  it("is not lost to a sync that read the thread just before the user set it", async () => {
    const [a] = (await sharedBy("a", "b")) as [Computer, Computer];
    const old = await onRelay("thread:plan");
    const payload = new TextEncoder().encode(JSON.stringify({ ...old, private: false, private_at: 2_000, last_active: 2_000 }));
    // Another process of the same computer sets the mark while the sync looks at the thread.
    const other = new Database(path.join(dir, "a.db"), { timeout: 0 });
    const mark = other.prepare("UPDATE threads SET private = 1, private_at = 3000, last_active = 3000");
    let blocked = false;
    const { db } = a.store as unknown as { db: Database.Database };
    db.function("folded", { deterministic: true }, (text: unknown) => {
      try {
        mark.run();
      } catch {
        blocked = true;
      }
      return String(text).toLowerCase();
    });
    a.store.importSyncEntries(root, [{ naturalId: "", version: 2_000, deleted: false, payload }]);
    if (blocked) mark.run();
    other.close();
    expect(a.isPrivate("Plan")).toBe(true);
  });
});

describe("the text of a removed session", () => {
  const told = (store: IngestStore, summary: string, at: number, transcript?: string) =>
    store.ingest(
      root,
      ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: "talk", summary, thread: "Work", ...(transcript ? { transcript } : {}) } }),
      at,
      "save_session"
    );
  const raw = (name: string) => {
    const db = new Database(path.join(dir, `${name}.db`), { readonly: true });
    const rows = JSON.stringify(db.prepare("SELECT * FROM ingest_sessions").all());
    db.close();
    return rows;
  };

  it("is gone on every computer, and doesn't return when its id is used again", async () => {
    const [a, b] = [computer("a"), computer("b")];
    told(a.store, "Our salaries", 1_000, "Everybody earns the same.");
    told(a.store, "Our salaries, revised", 1_100);
    await rounds([a, b]);
    expect(raw("b")).toContain("Everybody earns the same.");
    expect(a.store.remove(root, a.store.list(root)[0]!.id, 2_000)).toBe(true);
    expect(raw("a")).not.toMatch(/salaries|Everybody/);
    await rounds([a, b]);
    expect(raw("b")).not.toMatch(/salaries|Everybody/);
    told(a.store, "The weather", 3_000);
    await rounds([a, b]);
    for (const { store } of [a, b]) {
      expect(store.list(root)).toMatchObject([{ summary: "The weather", transcript: null }]);
    }
    expect(raw("a") + raw("b")).not.toMatch(/salaries|Everybody/);
  });

  it("isn't taken over from an older version that sends it along with the news", async () => {
    const [a, b] = [computer("a"), computer("b")];
    told(a.store, "Our salaries", 1_000, "Everybody earns the same.");
    await a.sync();
    const id = await deriveBlobId(key, "session:claude:talk");
    const blob = relay.blobs.get(id)!;
    const payload = JSON.parse(new TextDecoder().decode(await decryptBlob(key, blob.data, id))) as Record<string, unknown>;
    const removed = new TextEncoder().encode(JSON.stringify({ ...payload, deleted: true, updated_at: 2_000 }));
    relay.blobs.set(id, { ...blob, data: await encryptBlob(key, removed, id), meta: { ...blob.meta, version: 2_000, deleted: true } });
    await b.sync();
    expect(raw("b")).toContain("talk");
    expect(raw("b")).not.toMatch(/salaries|Everybody/);
  });

  it("doesn't return either when an older version removed it and kept the text", async () => {
    const [a, b] = [computer("a"), computer("b")];
    for (const { store } of [a, b]) told(store, "Our salaries", 1_000, "Everybody earns the same.");
    for (const name of ["a", "b"]) {
      const db = new Database(path.join(dir, `${name}.db`));
      db.exec("UPDATE ingest_sessions SET deleted = 1, updated_at = 2000");
      db.close();
    }
    told(a.store, "The weather", 3_000);
    await rounds([a, b]);
    expect(raw("a") + raw("b")).not.toMatch(/salaries|Everybody/);
  });
});

it("doesn't mention what was removed before it was ever shared", async () => {
  const a = computer("a");
  a.save("Plan", "draft", 1_000);
  expect(a.store.remove(root, a.store.list(root)[0]!.id, 2_000)).toBe(true);
  await a.sync();
  expect(relay.blobs.has(await deriveBlobId(key, "session:claude:draft"))).toBe(false);
  expect(relay.blobs.has(await deriveBlobId(key, "thread:plan"))).toBe(true);
});

describe("what is in a private thread", () => {
  const post = ({ store }: Computer, title: string, now: number) => {
    const posted = store.tasks.post(
      root,
      { thread: "Plan", title, instructions: `${title} at once`, input_artifacts: [], assignee: "any", capabilities: ["read:thread"] },
      { kind: "agent", harness: "claude", door: "stdio", client: null, token: null },
      { now }
    );
    if (!posted.ok) throw new Error(posted.error);
    return posted.task.task_id;
  };
  /** Everything someone with the key could read on the relay. */
  async function kept(): Promise<string> {
    const texts = await Promise.all([...relay.blobs].map(async ([id, { data }]) => new TextDecoder().decode(await decryptBlob(key, data, id))));
    return texts.join("\n");
  }

  it("never gets into the vault, and neither does its name", async () => {
    const a = computer("a");
    a.save("Plan", "gift", 1_000);
    post(a, "Order the cake", 1_100);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 1_200, via: "cli" });
    a.mark("Plan", true, 1_300);
    a.save("Work", "report", 1_400);
    await a.sync();
    expect(await kept()).toContain("report");
    expect(await kept()).not.toMatch(/Plan|gift|cake/);
    await settled([a]);
  });

  it("stays on this computer from then on, when the vault knew the thread before", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "first", 1_000);
    await rounds([a, b]);
    a.mark("Plan", true, 2_000);
    a.save("Plan", "second", 3_000);
    a.save("Plan", "first", 3_100);
    post(a, "Order the cake", 3_200);
    await rounds([a, b]);
    expect(b.isPrivate("Plan")).toBe(true);
    expect(b.sessions()).toEqual(["first"]);
    expect(await kept()).not.toMatch(/second|cake/);
    expect(await onRelay("session:claude:first")).toMatchObject({ updated_at: 1_000 });
    b.save("Plan", "third", 4_000);
    await rounds([b, a]);
    expect(await kept()).not.toContain("third");
    await settled([a, b]);
    // Shared again, all of it.
    a.mark("Plan", false, 5_000);
    await rounds([a, b]);
    expect(a.sessions()).toEqual(["first", "second", "third"]);
    expect(b.sessions()).toEqual(["first", "second", "third"]);
    await settled([a, b]);
  });

  it("isn't named when something that was shared moved there and is removed", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Work", "gift", 1_000);
    await rounds([a, b]);
    a.save("Plan", "other", 1_900);
    a.mark("Plan", true, 2_000);
    a.save("Plan", "gift", 3_000);
    expect(a.store.remove(root, a.store.list(root).find(({ sessionId }) => sessionId === "gift")!.id, 4_000)).toBe(true);
    await rounds([a, b]);
    expect(b.sessions()).toEqual([]);
    expect(await kept()).not.toContain("Plan");
    expect(b.store.listThreads(root).map(({ title }) => title)).toEqual(["Work"]);
    await settled([a, b]);
  });

  it("doesn't come to a computer that has never heard of it", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "gift", 1_000);
    a.save("Plan", "gone", 1_010);
    a.save("Work", "report", 1_050);
    post(a, "Order the cake", 1_100);
    await a.sync();
    a.mark("Plan", true, 2_000);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 2_100, via: "cli" });
    expect(a.store.remove(root, a.store.list(root).find(({ sessionId }) => sessionId === "gone")!.id, 2_200)).toBe(true);
    await rounds([a, b]);
    expect(b.store.listThreads(root).map(({ title }) => title)).toEqual(["Work"]);
    expect(b.sessions()).toEqual(["report"]);
    expect(b.store.tasks.list(root)).toEqual([]);
    // Once there is a thread of that name, it is private there too.
    b.save("Plan", "mine", 3_000);
    await b.sync();
    expect(b.isPrivate("Plan")).toBe(true);
    expect(await kept()).not.toContain("mine");
    a.mark("Plan", false, 4_000);
    await rounds([a, b]);
    expect(b.sessions()).toEqual(["gift", "mine", "report"]);
    await settled([a, b]);
  });

  it("isn't left either by what is removed on another computer", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "gift", 1_000);
    a.mark("Plan", true, 2_000);
    a.mark("Plan", false, 2_100);
    await rounds([a, b]);
    a.mark("Plan", true, 3_000);
    expect(a.store.remove(root, a.store.list(root)[0]!.id, 4_000)).toBe(true);
    await rounds([a, b]);
    expect(b.sessions()).toEqual([]);
    // An agent that goes on there without naming the thread is still kept out.
    expect(b.store.privateSessionIds(root)).toEqual(["gift"]);
    await settled([a, b]);
  });

  it("keeps the rules the user stated there on this computer too", async () => {
    const [a, b] = [computer("a"), computer("b")];
    const say = (title: string, id: string, rule: string, at: number) => {
      const session = { session_id: id, summary: `About ${id}`, thread: title, user_directives: [rule] };
      a.store.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session }), at, "save_session");
    };
    a.save("Plan", "first", 1_000);
    a.mark("Plan", true, 2_000);
    say("Plan", "second", "Never mention the cake", 3_000);
    say("Plan", "third", "Always run the tests", 3_100);
    say("Work", "fourth", "Always run the tests", 3_200);
    await rounds([a, b]);
    expect(Object.keys(a.facts())).toHaveLength(2);
    expect(b.facts()).toEqual({ "Always run the tests": "pending" });
    a.approve("Never mention the cake", 4_000);
    await rounds([a, b]);
    expect(await kept()).not.toContain("cake");
    expect(a.store.memory.contextMemory(root)?.project.map(({ text }) => text)).toEqual(["Never mention the cake"]);
    await settled([a, b]);
    a.mark("Plan", false, 5_000);
    await rounds([a, b]);
    expect(b.facts()).toEqual({ "Always run the tests": "pending", "Never mention the cake": "active" });
  });

  it("can still be removed, stopped and frozen everywhere, without a new word about it", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "first", 1_000);
    const task = post(a, "Order the cake", 1_100);
    await rounds([a, b]);
    a.mark("Plan", true, 2_000);
    a.save("Plan", "second", 2_500);
    for (const { id } of a.store.list(root)) a.store.remove(root, id, 3_000);
    expect(a.store.tasks.humanAction(root, task, { kind: "cancel", reason: "because of the surprise" }, { now: 3_100, via: "cli" }).ok).toBe(true);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 3_200, via: "cli" });
    await rounds([a, b]);
    expect(b.sessions()).toEqual([]);
    expect(b.store.tasks.get(root, task, 3_300)?.state).toBe("canceled");
    expect(b.store.tasks.isFrozen(root, "Plan")).toBe(true);
    expect(await kept()).not.toMatch(/About first|second|surprise/);
    await settled([a, b]);
  });

  it("isn't uploaded when the thread became private while the sync was running", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "first", 1_000);
    await rounds([a, b]);
    a.mark("Plan", true, 2_000);
    b.save("Plan", "second", 3_000);
    let done = false;
    relay.beforePut = async () => {
      if (done) return;
      done = true;
      await a.sync();
    };
    await b.sync();
    expect(b.isPrivate("Plan")).toBe(true);
    expect(await kept()).not.toContain("second");
  });
});

describe("what the user said about a memory", () => {
  const naturalId = (text: string, category: "preference" | "instruction" = "preference") => `memory:project:${memoryId("project", category, text)}`;

  it("holds when another computer hears of the same thing again before it knows", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.learn("Likes tabs", 1_000);
    await rounds([a, b]);
    a.reject("Likes tabs", 2_000);
    await a.sync();
    b.learn("Likes tabs", 3_000);
    await rounds([b, a]);
    expect([a.facts(), b.facts()]).toEqual([{}, {}]);
    await settled([a, b]);
    expect(b.learn("Likes tabs", 4_000).skippedRejected).toBe(1);
  });

  it("is the last thing the user said, and no when it was said at the same time", async () => {
    const [a, b] = [computer("a"), computer("b")];
    for (const [text, no, yes, result] of [
      ["Use pnpm", 2_000, 3_000, { "Use pnpm": "active" }],
      ["Use yarn", 3_000, 2_000, {}],
      ["Use npm", 2_000, 2_000, {}],
    ] as const) {
      a.learn(text, 1_000, "instruction");
      await rounds([a, b]);
      a.reject(text, no);
      b.approve(text, yes);
      await rounds([a, b]);
      expect(a.facts()).toMatchObject(result);
      expect(b.facts()).toEqual(a.facts());
      expect(text in a.facts()).toBe(text in result);
      await settled([a, b]);
    }
  });

  it("isn't undone by an older build that heard of the same thing again", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.learn("Likes tabs", 1_000);
    a.learn("Use pnpm", 1_000, "instruction");
    await rounds([a, b]);
    a.reject("Likes tabs", 2_000);
    a.approve("Use pnpm", 2_000);
    await a.sync();
    // An older build takes no notice, and doesn't pass on, when something was decided.
    for (const [id, status] of [[naturalId("Likes tabs"), "active"], [naturalId("Use pnpm", "instruction"), "pending"]] as const) {
      await olderBuildWrites(id, 9_000, { ...(await onRelay(id)), deleted: false, status, updated_at: 9_000, decided_at: undefined });
    }
    await rounds([b, a]);
    expect([a.facts(), b.facts()]).toEqual([{ "Use pnpm": "active" }, { "Use pnpm": "active" }]);
    // The older build takes what has the higher version, so the decision has to be in there.
    expect(await onRelay(naturalId("Likes tabs"))).toMatchObject({ deleted: true, updated_at: 9_001 });
    expect(await onRelay(naturalId("Use pnpm", "instruction"))).toMatchObject({ status: "active", updated_at: 9_001 });
    await settled([a, b]);
  });

  it("can still be said on an older build", async () => {
    const a = computer("a");
    a.learn("Likes tabs", 1_000);
    a.learn("Use pnpm", 1_000, "instruction");
    await a.sync();
    for (const [id, said] of [[naturalId("Likes tabs"), { deleted: true }], [naturalId("Use pnpm", "instruction"), { status: "active" }]] as const) {
      await olderBuildWrites(id, 2_000, { ...(await onRelay(id)), ...said, updated_at: 2_000, decided_at: undefined });
    }
    await rounds([a]);
    expect(a.facts()).toEqual({ "Use pnpm": "active" });
    await settled([a]);
  });

  it("holds from before this version too", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.learn("Likes tabs", 1_000);
    await rounds([a, b]);
    a.reject("Likes tabs", 2_000);
    a.store.close();
    const db = new Database(path.join(dir, "a.db"));
    db.exec("ALTER TABLE memories DROP COLUMN decided_at");
    db.close();
    const upgraded = computer("a");
    b.learn("Likes tabs", 3_000);
    await rounds([b, upgraded]);
    expect([upgraded.facts(), b.facts()]).toEqual([{}, {}]);
    await settled([upgraded, b]);
  });
});

describe("a freeze", () => {
  it("wins over an unfreeze of the very same time, and nobody disagrees for long", async () => {
    const [a, b] = [computer("a"), computer("b")];
    a.save("Plan", "first", 1_000);
    await rounds([a, b]);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 1_500, via: "cli" });
    await rounds([a, b]);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 2_000, via: "cli" });
    b.store.tasks.freezeThread(root, "Plan", false, { now: 2_000, via: "cli" });
    await rounds([a, b]);
    expect([a, b].map(({ store }) => store.tasks.isFrozen(root, "Plan"))).toEqual([true, true]);
    b.store.tasks.freezeThread(root, "Plan", false, { now: 3_000, via: "cli" });
    await rounds([b, a]);
    expect([a, b].map(({ store }) => store.tasks.isFrozen(root, "Plan"))).toEqual([false, false]);
    await settled([a, b]);
  });
});

describe("a task", () => {
  it("stays canceled when the upload before was cut off", async () => {
    const a = computer("a");
    const ids = [a.post("Plan", "One", 1_000), a.post("Plan", "Two", 1_001)];
    // The threads and one of the two tasks get through.
    const taskBlobs = new Set(await Promise.all(ids.map((id) => deriveBlobId(key, `task:${id}`))));
    let tasksSent = 0;
    relay.beforePut = (id) => {
      if (taskBlobs.has(id) && (tasksSent += 1) > 1) throw new Error("connection lost");
    };
    await expect(a.sync()).rejects.toThrow("connection lost");
    relay.beforePut = () => undefined;
    for (const id of ids) a.cancel(id, 2_000);
    expect((await a.sync()).conflicts).toBe(0);
    expect(ids.map((id) => a.task(id, 3_000)?.state)).toEqual(["canceled", "canceled"]);
    await settled([a]);
  });

  it("stays canceled when only the relay's answer got lost", async () => {
    const [a, b] = [computer("a"), computer("b")];
    const id = a.post("Plan", "One", 1_000);
    const blob = await deriveBlobId(key, `task:${id}`);
    relay.afterPut = (stored) => {
      if (stored === blob) throw new Error("connection lost");
    };
    await expect(a.sync()).rejects.toThrow("connection lost");
    relay.afterPut = () => undefined;
    a.cancel(id, 2_000);
    expect((await a.sync()).conflicts).toBe(0);
    await rounds([b, a]);
    expect([a, b].map((c) => c.task(id, 3_000)?.state)).toEqual(["canceled", "canceled"]);
    await settled([a, b]);
  });

  it("ends when its thread is frozen, even if it was claimed on a computer that was offline", async () => {
    const [a, b] = [computer("a"), computer("b")];
    const shared = a.post("Plan", "Known to both", 1_000);
    await rounds([a, b]);
    expect(b.act(shared, "claim", 1_500).ok).toBe(true);
    const own = b.post("Plan", "Posted offline", 1_600);
    expect(b.act(own, "claim", 1_700).ok).toBe(true);
    a.freeze("Plan", true, 2_000);
    await a.sync();
    await b.sync();
    for (const id of [shared, own]) expect(b.act(id, "renew", 2_100).ok).toBe(false);
    await rounds([a, b]);
    for (const { task } of [a, b]) {
      expect([shared, own].map((id) => task(id, 2_200))).toMatchObject([{ state: "canceled", lease: null }, { state: "canceled", lease: null }]);
      expect(task(own, 2_200)?.reason).toBe("thread frozen by the user");
    }
    await settled([a, b]);
  });

  it("isn't kept alive on a frozen thread by an older build", async () => {
    const [a, b] = [computer("a"), computer("b")];
    const id = a.post("Plan", "One", 1_000);
    expect(a.act(id, "claim", 1_100).ok).toBe(true);
    await rounds([a, b]);
    a.freeze("Plan", true, 2_000);
    await rounds([a, b]);
    const over = await onRelay(`task:${id}`);
    const lease = { harness: "claude", session_id: null, claimed_at: 1_100, expires_at: 9_000_000 };
    await olderBuildWrites(`task:${id}`, 5_000, { ...over, state: "claimed", lease, reason: null, updated_at: 5_000 });
    await rounds([b, a]);
    expect([a, b].map(({ task }) => task(id, 6_000)?.state)).toEqual(["canceled", "canceled"]);
    expect(await onRelay(`task:${id}`)).toMatchObject({ state: "canceled" });
    await settled([a, b]);
  });
});

describe("another vault", () => {
  it("gets everything, whatever the vault before had", async () => {
    const a = computer("a");
    a.save("Plan", "first", 1_000);
    a.store.tasks.freezeThread(root, "Plan", true, { now: 1_500, via: "cli" });
    a.store.tasks.freezeThread(root, "Plan", false, { now: 1_600, via: "cli" });
    const posted = a.store.tasks.post(
      root,
      { thread: "Plan", title: "Call them", instructions: "", input_artifacts: [], assignee: "any", capabilities: ["read:thread"] },
      { kind: "agent", harness: "claude", door: "stdio", client: null, token: null },
      { now: 2_000 }
    );
    expect(posted.ok).toBe(true);
    await a.sync();
    const all = relay.blobs.size;
    relay = new TestRelay();
    const next = new SyncClient(a.store.syncSource(root), relay, new Uint8Array(randomBytes(32)));
    await next.sync();
    expect(relay.blobs.size).toBe(all);
    expect(await next.sync()).toEqual({ pushed: 0, applied: 0, conflicts: 0 });
  });
});
