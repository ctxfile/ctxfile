import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOrCreateApprovalKey } from "../src/approval-keys.js";
import { loadConfig } from "../src/config.js";
import type { SnapshotService } from "../src/engine/service.js";
import { ingestInputSchema } from "../src/ingest.js";
import { GLOBAL_MEMORY_ROOT, memoryInputSchema } from "../src/memory.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { postTaskSchema, type TaskRecord } from "../src/tasks.js";
import { arrange, type Unplaced } from "../src/ui/memory-map-layout.js";
import { memoryMap, type MapPoint, type MemoryMap } from "../src/ui/memory-map.js";
import { createUiServer, listenOnAvailablePort } from "../src/ui/server.js";

const NOW = Date.parse("2026-12-20T10:00:00Z");
const HOUR = 3_600_000;

let dir: string;
let store: IngestStore;
let server: Server | null;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-ui-map-"));
  store = new IngestStore(path.join(dir, "ingest.db"));
  server = null;
});
afterEach(async () => {
  const current = server;
  if (current) await new Promise((resolve) => current.close(resolve));
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const folder = (name: string): string => {
  const root = path.join(dir, name);
  mkdirSync(root, { recursive: true });
  return root;
};
function save(root: string, thread: string, harness: string, overrides: Record<string, unknown> = {}, at = NOW): void {
  const session = { session_id: `${thread}-${harness}-${at}`, summary: `Worked on ${thread}`, thread, ...overrides };
  const input = ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness }, session });
  store.ingest(root, input, at);
}
function remember(root: string, text: string, harness: string, category = "fact"): void {
  const scope = root === GLOBAL_MEMORY_ROOT ? "global" : "project";
  const input = { ctxfile_memory_schema: "1", source: { harness }, scope, complete: true, entries: [{ category, text }] };
  store.memory.import(root, memoryInputSchema.parse(input), NOW);
}
function post(root: string, title: string, assignee: string, thread: string): void {
  const input = postTaskSchema.parse({ thread, title, instructions: "Do it.", assignee, capabilities: ["read:thread"] });
  const result = store.tasks.post(root, input, { kind: "agent", harness: "grok", door: "post_task", client: null, token: null }, { now: NOW });
  if (!result.ok) throw new Error(result.error);
}
const asStored = (task: TaskRecord): TaskRecord => task;
const rows = (now = NOW, present = asStored) => store.mapRows(now, present);
const build = (homedir = dir): MemoryMap => memoryMap(rows(), { cacheDir: path.join(dir, "cache"), homedir, now: NOW });
function named(map: MemoryMap, title: string): MapPoint {
  const point = map.points.find((item) => item.title === title);
  if (point === undefined) throw new Error(`nothing on the map is called ${title}`);
  return point;
}
function tied(map: MemoryMap, a: string, b: string): boolean {
  const [from, to] = [named(map, a), named(map, b)].map((point) => map.points.indexOf(point));
  return map.links.some(([x, y]) => (x === from && y === to) || (x === to && y === from));
}

describe("memory map: what is on it", () => {
  it("ties decisions to threads, threads to projects, and agents to what they added", () => {
    const shop = folder("shop");
    save(shop, "Checkout", "claude-code", { key_decisions: ["Pay first, sign up after"] }, NOW - 2 * HOUR);
    save(shop, "Checkout", "codex", { key_decisions: ["Drop the address step", "Pay first, sign up after"] }, NOW - HOUR);
    const map = build();
    expect(map.points[0]).toMatchObject({ id: "core", kind: "core", place: [0, 0, 0] });
    expect(named(map, "shop")).toMatchObject({ kind: "project", root: shop, note: `~${path.sep}shop` });
    expect(named(map, "Checkout")).toMatchObject({ kind: "thread", note: "2 entries with ChatGPT and Claude", text: "Worked on Checkout", at: NOW - HOUR });
    expect(named(map, "Pay first, sign up after").note).toBe("Decided in Checkout by ChatGPT");
    expect(map.points.filter(({ kind }) => kind === "decision")).toHaveLength(2);
    for (const [a, b] of [["Every project", "shop"], ["shop", "Checkout"], ["Checkout", "Drop the address step"], ["Checkout", "Claude"], ["Checkout", "ChatGPT"]] as const) {
      expect(tied(map, a, b)).toBe(true);
    }
    expect(named(map, "Claude")).toMatchObject({ kind: "agent", agent: "claude", note: "Added 1 entry" });
    expect(map.hidden).toBe(0);
  });

  it("shows facts from one project, facts for every project, and those waiting for approval", () => {
    const shop = folder("shop");
    remember(shop, "Launch is on 3 March", "grok");
    remember(GLOBAL_MEMORY_ROOT, "Prefers short answers", "claude-code");
    remember(GLOBAL_MEMORY_ROOT, "Always answer in Dutch", "chatgpt", "instruction");
    const map = build();
    expect(named(map, "Launch is on 3 March")).toMatchObject({ kind: "fact", note: "Shared in shop", root: shop });
    expect(named(map, "Prefers short answers").note).toBe("Shared with every project");
    expect(named(map, "Prefers short answers").root).toBeUndefined();
    expect(named(map, "Always answer in Dutch")).toMatchObject({ waiting: true, note: "Shared with every project, once you approve it" });
    expect(tied(map, "Every project", "Prefers short answers")).toBe(true);
    expect(tied(map, "shop", "Launch is on 3 March")).toBe(true);
    expect(tied(map, "Launch is on 3 March", "Grok")).toBe(true);
  });

  it("shows open tasks with whoever posted them and whoever they are for", () => {
    const shop = folder("shop");
    save(shop, "Checkout", "claude-code");
    post(shop, "Check the totals", "claude-code", "Checkout");
    const map = build();
    expect(named(map, "Check the totals")).toMatchObject({ kind: "task", waiting: true, note: "Task for Claude, waiting for you" });
    expect(tied(map, "Checkout", "Check the totals")).toBe(true);
    expect(tied(map, "Check the totals", "Grok")).toBe(true);
    expect(tied(map, "Check the totals", "Claude")).toBe(true);
  });

  it("counts for an agent only what it added, not what waits for it", () => {
    const shop = folder("shop");
    post(shop, "Check the totals", "claude-code", "Checkout");
    post(shop, "Check the texts", "grok", "Checkout");
    const map = build();
    expect(named(map, "Claude").note).toBe("Nothing added yet");
    expect(tied(map, "Check the totals", "Claude")).toBe(true);
    expect(named(map, "Grok").note).toBe("Added 2 entries");
  });

  it("keeps a task that is in two copies of a project apart", () => {
    const [shop, copy] = [folder("shop"), folder("copy")];
    save(shop, "Checkout", "codex");
    save(copy, "Payment", "claude-code");
    post(shop, "Check the totals", "claude-code", "Checkout");
    const found = rows();
    const [first] = found.tasks;
    found.tasks.push({ ...first!, root: copy, task: { ...first!.task, thread: "Payment", title: "Check the totals again" } });
    const map = memoryMap(found, { cacheDir: path.join(dir, "cache"), homedir: dir, now: NOW });
    expect(new Set(map.points.map(({ id }) => id)).size).toBe(map.points.length);
    expect(named(map, "Check the totals").place).not.toEqual(named(map, "Check the totals again").place);
    expect(tied(map, "Checkout", "Check the totals")).toBe(true);
    expect(tied(map, "Payment", "Check the totals again")).toBe(true);
    expect(tied(map, "Check the totals", "Claude") && tied(map, "Check the totals again", "Claude")).toBe(true);
  });

  it("drops tasks that are finished or have expired, without changing the store", () => {
    const shop = folder("shop");
    post(shop, "Old work", "any", "Checkout");
    const later = NOW + 60 * 24 * HOUR;
    expect(rows().tasks).toHaveLength(1);
    expect(rows(later).tasks).toHaveLength(0);
    expect(rows().tasks[0]?.task.state).toBe("proposed");
  });

  it("leaves private and deleted threads out, with everything in them", () => {
    const shop = folder("shop");
    save(shop, "Salaries", "claude-code", { key_decisions: ["Raise in May"], user_directives: ["Never name an amount"] });
    post(shop, "Pay everyone", "claude-code", "Salaries");
    save(shop, "Launch", "codex");
    const secret = store.listThreads(shop).find(({ title }) => title === "Salaries");
    store.setThreadPrivate(shop, secret?.id ?? 0, true, NOW);
    expect(JSON.stringify(build())).not.toMatch(/Salaries|Raise in May|Pay everyone|Never name an amount|"Claude"/);
    const launch = store.list(shop).find(({ threadTitle }) => threadTitle === "Launch");
    store.remove(shop, launch?.id ?? 0, NOW);
    expect(build().points.filter(({ kind }) => kind === "decision" || kind === "agent")).toHaveLength(0);
  });

  it("never shows a secret, even one an older version saved", () => {
    const shop = folder("shop");
    const key = `sk-ant-${"a1B2c3D4".repeat(6)}`;
    const found = rows();
    found.threads.push({ id: 1, root: shop, title: `Rotate ${key}`, at: NOW });
    found.entries.push({ id: 1, threadId: 1, harness: "claude-code", sessionId: "s", summary: `The key is ${key}`, decisions: [`Use ${key}`], at: NOW });
    found.facts.push({ id: 1, root: shop, text: `Key: ${key}`, status: "active", sources: [], at: NOW });
    const text = JSON.stringify(memoryMap(found, { cacheDir: dir, homedir: dir, now: NOW }));
    expect(text).toContain("REDACTED");
    expect(text).not.toContain("a1B2c3D4");
  });

  it("never shows less than there is to read, since memories are approved here", () => {
    const shop = folder("shop");
    const hidden = "\u{e0041}\u200b\u202e";
    const found = rows();
    found.threads.push({ id: 1, root: shop, title: `Launch${hidden}`, at: NOW });
    found.entries.push({ id: 1, threadId: 1, harness: "claude-code", sessionId: "s", summary: `Planned${hidden}`, decisions: [`Friday${hidden}`], at: NOW });
    found.facts.push({ id: 1, root: shop, text: `Use tabs${hidden}`, status: "pending", sources: [], at: NOW });
    const text = JSON.stringify(memoryMap(found, { cacheDir: dir, homedir: dir, now: NOW }));
    for (const word of ["Launch", "Planned", "Friday", "Use tabs"]) expect(text).toContain(word);
    expect(text).not.toMatch(/[\u200b\u202e]|\u{e0041}/u);
  });

  it("names projects from Windows folders, folders that are gone, and chats without a project", () => {
    const cache = path.join(dir, "cache");
    save("C:\\Users\\ada\\code\\shop", "Launch", "cursor");
    save(path.join(cache, "Workspace"), "ctxfile-0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f", "custom:ctxfile-mac", {
      session_id: "mac:0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f:You:1",
      summary: "You · Plan my week",
    });
    const map = build("C:\\Users\\ada");
    expect(named(map, "shop").note).toBe("This folder was moved or deleted");
    expect(named(map, "shop").root).toBeUndefined();
    expect(named(map, "No project").kind).toBe("project");
    expect(named(map, "Plan my week").note).toBe("1 entry");
    expect(named(map, "Cursor")).toMatchObject({ kind: "agent" });
    expect(named(map, "Cursor").agent).toBeUndefined();
    expect(map.points.filter(({ kind }) => kind === "agent")).toHaveLength(1);
  });

  it("says how much it left out when there is more than fits", () => {
    const shop = folder("shop");
    save(shop, "Busy", "claude-code", { key_decisions: Array.from({ length: 12 }, (_, index) => `Decision number ${index}`) });
    const map = build();
    expect(map.points.filter(({ kind }) => kind === "decision")).toHaveLength(8);
    expect(map.hidden).toBe(4);
  });

  it("is only the middle when nothing is saved", () => {
    expect(build()).toMatchObject({ links: [], hidden: 0, points: [{ id: "core" }] });
  });
});

describe("memory map: where things are", () => {
  const many = (projects: number, threads: number): Unplaced[] => [
    { id: "core", kind: "core", title: "", note: "" },
    ...Array.from({ length: projects }, (_, p): Unplaced => ({ id: `p${p}`, kind: "project", title: "", note: "", home: "core", weight: threads })),
    ...Array.from({ length: projects * threads }, (_, t): Unplaced => ({ id: `t${t}`, kind: "thread", title: "", note: "", home: `p${t % projects}`, weight: 3 })),
    ...Array.from({ length: 5 }, (_, a): Unplaced => ({ id: `a${a}`, kind: "agent", title: "", note: "", ties: [`t${a}`] })),
  ];
  it.each([[1, 1], [3, 4], [24, 10]])("keeps %i projects with %i threads apart and above the water", (projects, threads) => {
    const map = arrange(many(projects, threads));
    const big = map.points.filter(({ kind }) => kind !== "agent");
    big.forEach((a, index) => {
      expect(a.place[1]).toBeGreaterThan(-1.42);
      for (const b of big.slice(index + 1)) {
        expect(Math.hypot(a.place[0] - b.place[0], a.place[1] - b.place[1], a.place[2] - b.place[2])).toBeGreaterThan(a.size + b.size);
      }
    });
    for (const { place, size } of map.points) expect(Math.hypot(...place) + size).toBeLessThanOrEqual(map.reach + 0.002);
  });
  it("gives the same map for the same memory", () => {
    expect(arrange(many(3, 4))).toEqual(arrange(many(3, 4)));
  });
});

describe("GET /api/internal/map", () => {
  async function start(withStore: boolean): Promise<{ url: string; token: string }> {
    const token = "t".repeat(43);
    const service: SnapshotService = {
      getContext: () => Promise.reject(new Error("not used")),
      getCached: () => null,
      rebuild: () => Promise.reject(new Error("not used")),
      latestCached: () => null,
      recentSnapshots: () => [],
    };
    const config = { ...loadConfig({ root: dir, env: {} }), cacheDir: path.join(dir, "cache") };
    server = createUiServer({ config, service, token, ingest: withStore ? store : null, now: () => NOW, homedir: dir });
    const port = await listenOnAvailablePort(server, 0);
    return { url: `http://127.0.0.1:${port}/api/internal/map`, token };
  }

  it("sends every project's memory, and only to whoever holds the token", async () => {
    save(folder("shop"), "Checkout", "claude-code");
    save(folder("blog"), "Launch post", "grok");
    const { url, token } = await start(true);
    expect((await fetch(url)).status).toBe(401);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const map = (await res.json()) as MemoryMap;
    expect(map.points.filter(({ kind }) => kind === "project").map(({ title }) => title).sort()).toEqual(["blog", "shop"]);
  });

  it("trusts an approval only when this computer can verify it, like the Tasks page", async () => {
    const shop = folder("shop");
    post(shop, "Mine", "claude-code", "Checkout");
    post(shop, "Forged", "claude-code", "Checkout");
    const { url, token } = await start(true);
    // The real key is the one the server uses. The other one comes from nowhere.
    const keys = { Mine: loadOrCreateApprovalKey(path.join(dir, "cache")), Forged: loadOrCreateApprovalKey(path.join(dir, "elsewhere")) };
    for (const { task } of rows().tasks) {
      const key = keys[task.title as keyof typeof keys];
      const signer = { key_id: key.keyId, public_key: key.publicKey, sign: key.sign };
      expect(store.tasks.humanAction(shop, task.task_id, { kind: "approve" }, { now: NOW, via: "dashboard", signer }).ok).toBe(true);
    }
    const map = (await (await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).json()) as MemoryMap;
    expect(named(map, "Mine").note).toBe("Task for Claude, not started");
    expect(named(map, "Mine").waiting).toBeUndefined();
    expect(named(map, "Forged")).toMatchObject({ waiting: true, note: "Task for Claude, waiting for you" });
  });

  it("says so when the local store is off", async () => {
    const { url, token } = await start(false);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "The map is unavailable in this run (the local store is off)." });
  });
});
