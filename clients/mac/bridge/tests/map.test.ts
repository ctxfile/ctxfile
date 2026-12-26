import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IngestStore, ingestInputSchema, loadOrCreateApprovalKey, memoryInputSchema } from "ctxfile";
import type { MapPoint, MemoryMap } from "../../shared/voice.js";
import { arrange, type Unplaced } from "../map-layout.js";
import { memoryMap } from "../map.js";
import { perform } from "../service.js";
import { sampleMap } from "./support/sample-map.js";

let home: string;
let cache: string;
let shop: string;
let site: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-map-")));
  [cache, shop, site] = [join(home, ".ctxfile"), join(home, "shop"), join(home, "site")];
  for (const folder of [cache, shop, site]) mkdirSync(folder);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function store<T>(use: (store: IngestStore) => T): T {
  const open = new IngestStore(join(cache, "ingest.db"));
  try {
    return use(open);
  } finally {
    open.close();
  }
}
function save(root: string, thread: string, id: string, more: { harness?: string; summary?: string; key_decisions?: string[] } = {}, at = Date.now()) {
  const { harness = "claude-code", summary = "Worked on it", ...rest } = more;
  const value = { ctxfile_ingest_schema: "2", source: { harness }, session: { session_id: id, thread, summary, ...rest } };
  store((open) => open.ingest(root, ingestInputSchema.parse(value), at));
}
function remember(root: string, text: string, { scope = "project", category = "fact", harness = "cursor" } = {}) {
  const entries = [{ category, text, origin: "stored", verbatim: true }];
  store((open) => open.memory.import(root, memoryInputSchema.parse({ ctxfile_memory_schema: "1", source: { harness }, complete: true, scope, entries })));
}
const named = (map: MemoryMap, title: string) => {
  const point = map.points.find((item) => item.title === title);
  if (!point) throw new Error("Not on the map: " + title);
  return point;
};
/** Titles on both ends of every link, so tests can read them. */
const ties = (map: MemoryMap) => map.links.map(([from, to]) => map.points[from]?.title + " > " + map.points[to]?.title);
const gap = (a: MapPoint, b: MapPoint) => Math.hypot(...a.place.map((value, axis) => value - (b.place[axis] ?? 0))) - a.size - b.size;

describe("what is on the map", () => {
  it("is only the middle before anything is saved", () => {
    expect(memoryMap(cache)).toMatchObject({ points: [{ kind: "core", place: [0, 0, 0] }], links: [], hidden: 0 });
    expect(memoryMap(join(home, "nothing"))).toMatchObject({ links: [] });
  });

  it("shows projects, threads, decisions and facts, and who each came from", () => {
    save(shop, "Checkout", "a", { key_decisions: ["Use Stripe", "Use Stripe"] });
    save(shop, "Checkout", "b", { harness: "codex", summary: "Reviewed the cart" });
    remember(shop, "Prices are in shillings");
    remember(shop, "The team works from Nairobi", { scope: "global", harness: "claude" });
    const map = memoryMap(cache);
    expect(ties(map).sort()).toEqual(
      [
        "Every project > shop",
        "shop > Checkout",
        "Checkout > Use Stripe",
        "shop > Prices are in shillings",
        "Every project > The team works from Nairobi",
        "Checkout > Claude",
        "Checkout > ChatGPT",
        "The team works from Nairobi > Claude",
        "Prices are in shillings > Cursor",
      ].sort(),
    );
    expect(named(map, "Checkout")).toMatchObject({ kind: "thread", note: "2 entries with ChatGPT and Claude", text: "Reviewed the cart", root: shop });
    expect(named(map, "Use Stripe")).toMatchObject({ kind: "decision", note: "Decided in Checkout by Claude" });
    expect(named(map, "Prices are in shillings")).toMatchObject({ kind: "fact", note: "Shared in shop", root: shop });
    expect(named(map, "The team works from Nairobi")).toMatchObject({ note: "Shared with every project" });
    expect(named(map, "Claude")).toMatchObject({ kind: "agent", agent: "claude", note: "Added 2 entries" });
    expect(named(map, "Cursor")).not.toHaveProperty("agent");
  });

  it("names chats from the Mac app by what was asked, and credits whoever spoke", () => {
    const id = "0f0e0d0c-1111-4222-8333-444455556666";
    const mac = (speaker: string, text: string, at: number) =>
      save(shop, "ctxfile-" + id, `mac:${id.replace("0f", String(at).padStart(2, "0"))}:${speaker}:0:1`, { harness: "custom:ctxfile-mac", summary: speaker + " · " + text }, at);
    mac("You", "How should checkout work on phones?", 10);
    mac("Grok", "In one step.", 11);
    const map = memoryMap(cache);
    expect(named(map, "How should checkout work on phones?")).toMatchObject({ kind: "thread", note: "2 entries with Grok" });
    expect(map.points.filter(({ kind }) => kind === "agent").map(({ title }) => title)).toEqual(["Grok"]);
  });

  it("marks what waits for the person", () => {
    remember(shop, "Always answer in Swahili", { category: "instruction", scope: "global" });
    const actor = { kind: "agent", harness: "claude-code", door: "post_task", client: null, token: null } as const;
    store((open) => {
      open.ensureThread(shop, "Checkout");
      open.tasks.post(shop, { thread: "Checkout", title: "Check the totals", instructions: "Look twice", assignee: "codex", capabilities: ["read:files"], input_artifacts: [] }, actor);
    });
    const map = memoryMap(cache);
    expect(named(map, "Always answer in Swahili")).toMatchObject({ waiting: true, note: "Shared with every project, once you approve it" });
    expect(named(map, "Check the totals")).toMatchObject({ kind: "task", waiting: true, note: "Task for ChatGPT, waiting for you" });
    expect(ties(map)).toEqual(expect.arrayContaining(["Checkout > Check the totals", "Check the totals > ChatGPT", "Check the totals > Claude"]));
  });

  it("keeps a task that is in two copies of a project apart", () => {
    const actor = { kind: "agent", harness: "claude-code", door: "post_task", client: null, token: null } as const;
    for (const root of [shop, site]) save(root, "Checkout", "a");
    store((open) => open.tasks.post(shop, { thread: "Checkout", title: "Check the totals", instructions: "Look twice", assignee: "any", capabilities: ["read:files"], input_artifacts: [] }, actor));
    const db = new DatabaseSync(join(cache, "ingest.db"));
    const columns = db.prepare("SELECT name FROM pragma_table_info('tasks') WHERE name <> 'root'").all().map(({ name }) => String(name)).join(", ");
    db.prepare(`INSERT INTO tasks (root, ${columns}) SELECT ?, ${columns} FROM tasks`).run(site);
    db.close();
    const tasks = memoryMap(cache).points.filter(({ kind }) => kind === "task");
    expect(new Set(tasks.map(({ id }) => id)).size).toBe(2);
    expect(tasks.map(({ root }) => root).sort()).toEqual([shop, site].sort());
  });

  it("counts for an agent only what it added, not what waits for it", () => {
    const actor = { kind: "agent", harness: "claude-code", door: "post_task", client: null, token: null } as const;
    store((open) => open.tasks.post(shop, { thread: "Checkout", title: "Check the totals", instructions: "Look twice", assignee: "codex", capabilities: ["read:files"], input_artifacts: [] }, actor));
    const map = memoryMap(cache);
    expect(named(map, "ChatGPT").note).toBe("Nothing added yet");
    expect(named(map, "Claude").note).toBe("Added 1 entry");
    expect(ties(map)).toContain("Check the totals > ChatGPT");
  });

  it("keeps to the given projects, and to what is shared with all of them", () => {
    save(shop, "Checkout", "a", { key_decisions: ["Pay first"] });
    save(site, "Payroll", "b", { harness: "grok", key_decisions: ["Everyone gets a raise"] });
    remember(site, "Salaries are in the vault", { harness: "grok" });
    remember(shop, "Answer in English", { scope: "global", category: "instruction" });
    expect(memoryMap(cache, [shop]).hidden).toBe(0);
    const shown = JSON.stringify(memoryMap(cache, [shop]));
    for (const word of ["Checkout", "Pay first", "Answer in English"]) expect(shown).toContain(word);
    for (const word of ["Payroll", "raise", "Salaries", "site", "Grok"]) expect(shown).not.toContain(word);
    expect(JSON.stringify(memoryMap(cache))).toContain("Payroll");
  });

  it("only counts an approval this computer can verify", () => {
    const actor = { kind: "agent", harness: "grok", door: "post_task", client: null, token: null } as const;
    store((open) => {
      for (const [title, folder] of [["Mine", cache], ["Forged", home]] as const) {
        const posted = open.tasks.post(shop, { thread: "Checkout", title, instructions: "Go", assignee: "codex", capabilities: ["read:thread"], input_artifacts: [] }, actor);
        if (!posted.ok) throw new Error(posted.error);
        const { keyId, publicKey, sign } = loadOrCreateApprovalKey(folder);
        const signer = { key_id: keyId, public_key: publicKey, sign };
        expect(open.tasks.humanAction(shop, posted.task.task_id, { kind: "approve" }, { now: Date.now(), via: "dashboard", signer }).ok).toBe(true);
      }
    });
    const map = memoryMap(cache);
    expect(named(map, "Mine").note).toBe("Task for ChatGPT, not started");
    expect(named(map, "Mine").waiting).toBeUndefined();
    expect(named(map, "Forged")).toMatchObject({ waiting: true, note: "Task for ChatGPT, waiting for you" });
  });

  it("shows a task as it is by now, though nobody has opened the store since", () => {
    const actor = { kind: "agent", harness: "grok", door: "post_task", client: null, token: null } as const;
    const { keyId, publicKey, sign } = loadOrCreateApprovalKey(cache);
    const signer = { key_id: keyId, public_key: publicKey, sign };
    const hour = 3_600_000;
    store((open) => {
      const post = (title: string, now: number) => {
        const input = { thread: "Checkout", title, instructions: "Go", assignee: "codex", capabilities: ["read:thread" as const], input_artifacts: [], expires_in_days: 1 };
        const posted = open.tasks.post(shop, input, actor, { now });
        if (!posted.ok) throw new Error(posted.error);
        return posted.task.task_id;
      };
      // The oldest last, because saving one also brings the others up to date.
      for (const [title, ago] of [["Going on", 60_000], ["Abandoned", 2 * hour]] as const) {
        const id = post(title, Date.now() - ago);
        expect(open.tasks.humanAction(shop, id, { kind: "approve" }, { now: Date.now() - ago, via: "dashboard", signer }).ok).toBe(true);
        expect(open.tasks.agentAction(shop, { task_id: id, action: "claim" }, { now: Date.now() - ago, harness: "codex", sessionId: null, proposals: "ask" }).ok).toBe(true);
      }
      post("Expired", Date.now() - 25 * hour);
    });
    const saved = () => {
      const db = new DatabaseSync(join(cache, "ingest.db"), { readOnly: true });
      const rows = db.prepare("SELECT task_id, state, doc FROM tasks").all();
      db.close();
      return JSON.stringify(rows);
    };
    const before = saved();
    const map = memoryMap(cache);
    expect(map.points.filter(({ kind }) => kind === "task").map(({ title, note, waiting }) => [title, note, waiting])).toEqual([
      ["Going on", "Task for ChatGPT, being worked on", undefined],
      ["Abandoned", "Task for ChatGPT, not started", undefined],
    ]);
    expect(map.hidden).toBe(0);
    expect(saved()).toBe(before);
  });

  it("never includes private or deleted threads, forgotten facts, or secrets", () => {
    const secret = "sk-" + "s".repeat(30);
    save(shop, "Salaries", "a", { summary: "Everyone gets a raise", key_decisions: ["Double it"] });
    save(shop, "Gone", "b", { harness: "grok" });
    save(shop, "Public", "c", { summary: "The key is " + secret });
    remember(shop, "Forgotten thing");
    store((open) => {
      const threads = open.listThreads(shop);
      open.setThreadPrivate(shop, threads.find(({ title }) => title === "Salaries")?.id ?? 0, true);
      open.memory.reject(shop, open.memory.list(shop)[0]?.id ?? 0);
    });
    const db = new DatabaseSync(join(cache, "ingest.db"));
    db.exec("UPDATE threads SET deleted=1 WHERE title='Gone'");
    db.close();
    const map = memoryMap(cache);
    expect(map.points.map(({ title }) => title)).toEqual(["Every project", "shop", "Public", "Claude"]);
    expect(JSON.stringify(map)).not.toMatch(new RegExp("Salaries|raise|Double|Gone|Grok|Forgotten|" + secret));
    expect(map.hidden).toBe(0);
  });

  it("shows a memory as it will be read, since it can be approved here", () => {
    const hidden = "\u{e0041}\u200b\u202e";
    save(shop, "Launch" + hidden, "a", { summary: "Planned" + hidden, key_decisions: ["Friday" + hidden] });
    remember(shop, "Use tabs");
    const db = new DatabaseSync(join(cache, "ingest.db"));
    db.prepare("UPDATE memories SET text = ?").run("Use tabs" + hidden);
    db.close();
    const map = memoryMap(cache);
    for (const title of ["Launch", "Friday", "Use tabs"]) named(map, title);
    expect(JSON.stringify(map)).not.toMatch(/[\u200b\u202e]|\u{e0041}/u);
  });

  it("leaves out the rules that were stated in a private thread, and nothing else that is remembered", () => {
    const rule = (thread: string, id: string, text: string) =>
      store((open) => open.ingest(shop, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude-code" }, session: { session_id: id, thread, summary: "Rules", user_directives: [text] } })));
    rule("Salaries", "a", "Never mention the raise");
    rule("Checkout", "b", "Always run the tests");
    remember(shop, "Prices are in shillings");
    store((open) => open.setThreadPrivate(shop, open.listThreads(shop).find(({ title }) => title === "Salaries")?.id ?? 0, true));
    const facts = memoryMap(cache).points.filter(({ kind }) => kind === "fact");
    expect(facts.map(({ title }) => title).sort()).toEqual(["Always run the tests", "Prices are in shillings"]);
  });

  it("leaves out the tasks of a private thread however its name is written", () => {
    const actor = { kind: "agent", harness: "grok", door: "post_task", client: null, token: null } as const;
    const post = (thread: string, title: string) =>
      store((open) => expect(open.tasks.post(shop, { thread, title, instructions: "Go", assignee: "any", capabilities: ["read:thread"], input_artifacts: [] }, actor).ok).toBe(true));
    post("Überraschung", "Buy a cake");
    post("Plan", "Write it down");
    store((open) => open.setThreadPrivate(shop, open.listThreads(shop).find(({ title }) => title === "Überraschung")?.id ?? 0, true));
    const db = new DatabaseSync(join(cache, "ingest.db"));
    db.exec("UPDATE tasks SET thread_title='überraschung' WHERE thread_title='Überraschung'");
    db.close();
    const text = JSON.stringify(memoryMap(cache));
    expect(text).toContain("Write it down");
    expect(text).not.toContain("Buy a cake");
  });

  it("leaves out a thread whose name an older version saved a second time, once it is private", () => {
    save(shop, "Überraschung", "a", { summary: "A cake" });
    save(site, "Überraschung", "b", { summary: "Another project" });
    save(shop, "Other", "c", { summary: "A present", key_decisions: ["Wrap it"] });
    store((open) => open.setThreadPrivate(shop, open.listThreads(shop).find(({ title }) => title === "Überraschung")?.id ?? 0, true));
    const db = new DatabaseSync(join(cache, "ingest.db"));
    db.exec("UPDATE threads SET title='überraschung' WHERE title='Other'");
    db.close();
    const text = JSON.stringify(memoryMap(cache));
    expect(text).toContain("Another project");
    expect(text).not.toMatch(/überraschung|present|Wrap/);
  });

  it("keeps what belonged to a folder that is gone, without offering to open it", () => {
    save(site, "Launch", "a");
    rmSync(site, { recursive: true });
    const project = named(memoryMap(cache), "site");
    expect(project.note).toBe("This folder was moved or deleted");
    expect(project).not.toHaveProperty("root");
  });

  it("leaves the oldest out of a long history, and says how many", () => {
    for (let index = 0; index < 27; index++) {
      const root = join(home, "p" + index);
      mkdirSync(root);
      save(root, "Work", "s" + index, {}, 1_000 + index);
    }
    const map = memoryMap(cache);
    const projects = map.points.filter(({ kind }) => kind === "project").map(({ title }) => title);
    expect(projects).toHaveLength(24);
    expect(projects[0]).toBe("p26");
    expect(projects).not.toContain("p2");
    expect(map.hidden).toBe(6);
  });

  it("reads a store from an older ctxfile, and reports one it can't read", async () => {
    const db = new DatabaseSync(join(cache, "ingest.db"));
    db.exec("CREATE TABLE memories (id INTEGER, root TEXT, memory_id TEXT, category TEXT, text TEXT, status TEXT, sources TEXT, updated_at INTEGER, deleted INTEGER)");
    db.exec("INSERT INTO memories VALUES (1, '*global*', 'm', 'fact', 'Old fact', 'active', 'not json', 5, 0), (2, '*global*', 'm2', 'fact', NULL, 'active', '[]', 5, 0)");
    db.close();
    const services = { cacheDir: cache, request: () => Promise.reject(new Error("offline")) };
    expect((await perform({ action: "map" }, services)).map?.points.map(({ title }) => title)).toEqual(["Every project", "Old fact"]);
    writeFileSync(join(cache, "ingest.db"), "this is not a database, only text that is long enough to look like a file");
    expect(await perform({ action: "map" }, services)).toEqual({ error: "sync" });
  });
});

describe("where things are", () => {
  const point = (kind: Unplaced["kind"], id: string, home?: string, weight = 1): Unplaced => ({ kind, id, title: id, note: "", weight, ...(home ? { home } : {}) });
  /** Sizes that range from almost nothing to more than anyone should have. */
  function world(projects: number, threads: number, leaves: number, near: number, agents: number): Unplaced[] {
    const each = <T>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, index) => make(index));
    return [
      point("core", "core"),
      ...each(projects, (p) => [
        point("project", "p" + p, "core", threads),
        ...each(leaves, (f) => point("fact", `p${p}f${f}`, "p" + p)),
        ...each(threads, (t) => [point("thread", `p${p}t${t}`, "p" + p, t * 5), ...each(leaves, (d) => point("decision", `p${p}t${t}d${d}`, `p${p}t${t}`))]).flat(),
      ]).flat(),
      ...each(near, (f) => point("fact", "f" + f, "core")),
      ...each(agents, (a) => ({ ...point("agent", "a" + a), ties: ["p0"] })),
    ];
  }

  it.each([
    [1, 1, 0, 0, 1],
    [3, 4, 3, 5, 5],
    [8, 12, 2, 30, 8],
    [24, 10, 1, 60, 14],
    [2, 60, 0, 0, 3],
  ])("keeps %i projects with %i threads apart, above the water and in reach", (...counts) => {
    const map = arrange(world(...counts));
    const large = map.points.filter(({ kind }) => ["core", "project", "thread", "agent"].includes(kind));
    for (const [index, a] of large.entries()) {
      expect(a.place[1] - a.size, a.id).toBeGreaterThan(-1.42);
      expect(Math.hypot(...a.place), a.id).toBeLessThanOrEqual(map.reach);
      for (const b of large.slice(index + 1)) expect(gap(a, b), a.id + " and " + b.id).toBeGreaterThan(0);
    }
    expect(map.reach).toBeLessThan(14);
    expect(new Set(map.points.map(({ place }) => place.join())).size).toBe(map.points.length);
  });

  it("is the same every time, and stays put when an old project gains something", () => {
    const before = arrange(world(3, 4, 2, 3, 2));
    expect(arrange(world(3, 4, 2, 3, 2))).toEqual(before);
    const after = arrange([...world(3, 4, 2, 3, 2), point("decision", "new", "p2t0")]);
    expect(after.points.find(({ id }) => id === "p0")).toEqual(before.points.find(({ id }) => id === "p0"));
  });

  it("is what the Mac and phone apps are tested with", () => {
    const file = join(import.meta.dirname, "../../Tests/Fixtures/memory-map.json");
    if (process.env.CTXFILE_WRITE_MAP) writeFileSync(file, JSON.stringify(sampleMap()) + "\n");
    // Run with CTXFILE_WRITE_MAP=1 after changing how the map is arranged.
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(sampleMap());
  });

  it("draws nothing without a middle, and skips ties to things that were left out", () => {
    expect(arrange([], 4)).toEqual({ points: [], links: [], reach: 0.8, hidden: 4 });
    expect(arrange([point("core", "core"), { ...point("agent", "a"), ties: ["missing", "core"] }]).links).toEqual([[0, 1]]);
  });
});
