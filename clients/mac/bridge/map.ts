import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isOpenState, isTaskApproved, normalizeTask, parseTaskRecord, presentTask, trustedApproverKeys, visibleText, type TaskRecord } from "ctxfile";
import { z } from "zod";
import { agentIDs, agentNames, type AgentID, type MemoryMap } from "../shared/voice.js";
import { arrange, type Unplaced } from "./map-layout.js";
import { clean } from "./protection.js";

/** Newest first, so a long history shows what still matters. */
const most = { projects: 24, threads: 240, decisions: 160, each: 8, facts: 240, tasks: 60, agents: 14 };
const GLOBAL = "*global*";

const thread = z.object({ id: z.number(), root: z.string(), title: z.string(), last_active: z.number() });
const entry = z.object({
  id: z.number(),
  root: z.string(),
  thread_id: z.number(),
  harness: z.string(),
  session_id: z.string(),
  summary: z.string(),
  key_decisions: z.string(),
  updated_at: z.number(),
});
const fact = z.object({
  id: z.number(),
  root: z.string(),
  memory_id: z.string(),
  category: z.string(),
  text: z.string(),
  status: z.string(),
  sources: z.string(),
  updated_at: z.number(),
});
const task = z.object({ root: z.string(), thread_title: z.string(), updated_at: z.number(), doc: z.string() });
const states: Record<string, string> = { pending: "not started", claimed: "being worked on" };

/** Whether an open task waits for the person. An approval only counts when this computer can verify it. */
const waits = (item: TaskRecord, trusted: ReadonlySet<string>, now: number) => !states[item.state] || !isTaskApproved(presentTask(item, trusted), now);

function strings(json: string): string[] {
  try {
    return z.array(z.string()).catch([]).parse(JSON.parse(json));
  } catch {
    return [];
  }
}
const line = (text: string, limit: number) => {
  const flat = clean(visibleText(text)).replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit - 1).trimEnd() + "…" : flat;
};
const list = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);
const some = (count: number, one: string, many = one + "s") => count + " " + (count === 1 ? one : many);

/** Which agent an entry came from. The Mac app saves everyone's messages itself, and names the speaker in the entry. */
function author(harness: string, session = ""): { id: string; name: string; agent?: AgentID } | undefined {
  const speaker = harness === "custom:ctxfile-mac" ? /^mac:[a-f0-9-]{36}:([\w ]+):/.exec(session)?.[1] : undefined;
  if (speaker === "You" || (harness === "custom:ctxfile-mac" && !speaker)) return;
  const id = (speaker ?? harness).toLowerCase().replace(/^custom:/, "");
  const family: [RegExp, AgentID][] = [
    [/^claude/, "claude"],
    [/^(chatgpt|codex|openai)/, "chatgpt"],
    [/^(gemini|antigravity)/, "gemini"],
    [/^grok/, "grok"],
    [/^muse/, "muse"],
  ];
  const agent = family.find(([pattern]) => pattern.test(id))?.[1];
  if (agent) return { id: agent, name: agentNames[agent], agent };
  const name = id.replaceAll("-", " ").trim();
  return { id, name: name.charAt(0).toUpperCase() + name.slice(1) };
}

function read(file: string, now: number) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // Titles in any script, compared as in ctxfile itself.
    db.function("folded", { deterministic: true }, (text) => (typeof text === "string" ? text.toLowerCase() : null));
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    const rows = <T>(table: string, shape: z.ZodType<T>, sql: string): T[] => {
      // Older versions of ctxfile have fewer tables. A row that can't be understood is left out rather than breaking the map.
      if (!tables.has(table)) return [];
      return db.prepare(sql).all().flatMap((row) => shape.safeParse(row).data ?? []);
    };
    const key = (item: { root: string; title: string }) => item.root + "\0" + item.title.toLowerCase();
    // Older versions could save a name twice, in two spellings. Private then means both.
    const hidden = new Set(rows("threads", z.object({ root: z.string(), title: z.string() }), "SELECT root, title FROM threads WHERE private=1").map(key));
    // A rule from a private thread is as private as the thread. Older versions didn't keep where one was stated.
    const keepsThread = db.prepare("SELECT 1 FROM pragma_table_info('memories') WHERE name='thread_id'").get();
    const stated = keepsThread && tables.has("threads") ? "AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.id=memories.thread_id AND t.private=1)" : "";
    return {
      threads: rows("threads", thread, "SELECT id, root, title, last_active FROM threads WHERE deleted=0 AND private=0 ORDER BY last_active DESC").filter((item) => !hidden.has(key(item))),
      entries: rows(
        "ingest_sessions",
        entry,
        `SELECT s.id, s.root, s.thread_id, s.harness, s.session_id, s.summary, s.key_decisions, s.updated_at
         FROM ingest_sessions s JOIN threads t ON t.id=s.thread_id AND t.root=s.root
         WHERE s.deleted=0 AND t.deleted=0 AND t.private=0 ORDER BY s.updated_at DESC, s.id DESC`,
      ),
      facts: rows("memories", fact, `SELECT id, root, memory_id, category, text, status, sources, updated_at FROM memories WHERE deleted=0 ${stated} ORDER BY updated_at DESC`),
      tasks: rows(
        "tasks",
        task,
        `SELECT k.root, k.thread_title, k.updated_at, k.doc FROM tasks k
         WHERE k.deleted=0 AND k.state IN ('proposed','pending','claimed','awaiting_approval')
         AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.root=k.root AND folded(t.title)=folded(k.thread_title) AND (t.private=1 OR t.deleted=1))
         ORDER BY k.updated_at DESC`,
      ).flatMap(({ doc, ...row }) => {
        // Nothing is saved here, so what expired since the store was last opened has to be found out every time.
        const saved = parseTaskRecord(parse(doc));
        const item = saved && normalizeTask(saved, now);
        return item && isOpenState(item.state) ? [{ ...row, task: item }] : [];
      }),
      approvers: rows("trusted_approver_keys", z.object({ key_id: z.string() }), "SELECT key_id FROM trusted_approver_keys").map((row) => row.key_id),
    };
  } finally {
    db.close();
  }
}

/** Remembers who an item is tied to while the map is put together. */
class Agents {
  private readonly found = new Map<string, { name: string; agent?: AgentID; ties: Set<string>; count: number }>();

  /** `added` is how many entries of the item are the agent's own: none when something is only meant for it. */
  tie(who: ReturnType<typeof author>, point: string, added = 1) {
    if (!who) return;
    const known = this.found.get(who.id) ?? { name: who.name, agent: who.agent, ties: new Set<string>(), count: 0 };
    known.ties.add(point);
    known.count += added;
    this.found.set(who.id, known);
  }

  points(): Unplaced[] {
    const rank = (agent?: AgentID) => (agent ? agentIDs.indexOf(agent) : agentIDs.length);
    return [...this.found]
      .sort(([, a], [, b]) => b.count - a.count)
      .slice(0, most.agents)
      .sort(([, a], [, b]) => rank(a.agent) - rank(b.agent) || a.name.localeCompare(b.name))
      .map(([id, { name, agent, ties, count }]) => ({
        id: "agent:" + id,
        kind: "agent",
        title: name,
        note: count ? "Added " + some(count, "entry", "entries") : "Nothing added yet",
        ...(agent ? { agent } : {}),
        ties: [...ties],
      }));
  }
}

const describeRoot = (root: string, cache: string) => {
  if (root === join(cache, "Workspace")) return { title: "No project", note: "Chats that don’t belong to a project" };
  const home = homedir();
  const note = root.startsWith(home + "/") ? "~" + root.slice(home.length) : root;
  const gone = !lstatSync(root, { throwIfNoEntry: false })?.isDirectory();
  return { title: basename(root) || root, note: gone ? "This folder was moved or deleted" : note, gone };
};

/**
 * Everything ctxfile remembers on this computer, or only in these folders and what is shared with
 * every project. Private threads are left out, and nothing is ever changed.
 */
export function memoryMap(cache: string, only?: string[]): MemoryMap {
  const file = join(cache, "ingest.db");
  const core: Unplaced = { id: "core", kind: "core", title: "Every project", note: "What all your agents know, everywhere" };
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return arrange([core]);
  const now = Date.now();
  const all = read(file, now);
  const mine = <T extends { root: string }>(rows: T[]) => (only ? rows.filter(({ root }) => root === GLOBAL || only.includes(root)) : rows);
  const store = { ...all, threads: mine(all.threads), facts: mine(all.facts), tasks: mine(all.tasks) };
  const agents = new Agents();

  const latest = new Map<string, number>();
  for (const { root, at } of [
    ...store.threads.map(({ root, last_active }) => ({ root, at: last_active })),
    ...store.facts.map(({ root, updated_at }) => ({ root, at: updated_at })),
    ...store.tasks.map(({ root, updated_at }) => ({ root, at: updated_at })),
  ]) {
    if (root !== GLOBAL) latest.set(root, Math.max(latest.get(root) ?? 0, at));
  }
  const roots = [...latest].sort(([, a], [, b]) => b - a).slice(0, most.projects);
  const homes = new Map(roots.map(([root]) => [root, "project:" + root]));
  const inside = <T extends { root: string }>(items: T[], limit: number) => items.filter(({ root }) => homes.has(root) || root === GLOBAL).slice(0, limit);

  const threads = inside(store.threads, most.threads);
  const known = new Map(threads.map((item) => [item.id, "thread:" + item.id]));
  const entries = new Map<number, z.infer<typeof entry>[]>();
  for (const row of store.entries) if (known.has(row.thread_id)) entries.set(row.thread_id, [...(entries.get(row.thread_id) ?? []), row]);
  const decisions: Unplaced[] = [];
  let unseen = 0;
  const threadPoints = threads.map((item): Unplaced => {
    const id = "thread:" + item.id;
    const rows = entries.get(item.id) ?? [];
    const names = new Set<string>();
    const taken = new Set<string>();
    for (const row of rows) {
      const who = author(row.harness, row.session_id);
      if (who) names.add(who.name);
      agents.tie(who, id);
      for (const [index, decision] of strings(row.key_decisions).entries()) {
        const text = line(decision, 600);
        if (!text || taken.has(text)) continue;
        taken.add(text);
        if (taken.size > most.each || decisions.length >= most.decisions) unseen++;
        else {
          const from = who ? " by " + who.name : "";
          decisions.push({ id: `decision:${row.id}:${index}`, kind: "decision", title: line(decision, 60), text, note: "Decided in " + title(item.title, rows) + from, at: row.updated_at, home: id });
        }
      }
    }
    const last = rows[0] && line(rows[0].summary, 400);
    return {
      id,
      kind: "thread",
      title: title(item.title, rows),
      note: names.size ? some(rows.length, "entry", "entries") + " with " + list([...names].slice(0, 5)) : some(rows.length, "entry", "entries"),
      ...(last ? { text: last } : {}),
      at: item.last_active,
      home: homes.get(item.root),
      weight: rows.length,
      root: item.root,
      ref: item.id,
    };
  });

  const facts = inside(store.facts, most.facts).map((item): Unplaced => {
    const id = "fact:" + item.id;
    const pending = item.status === "pending";
    for (const source of strings(item.sources)) agents.tie(author(source), id);
    const everywhere = item.root === GLOBAL;
    return {
      id,
      kind: "fact",
      title: line(item.text, 60),
      text: line(item.text, 1000),
      note: (everywhere ? "Shared with every project" : "Shared in " + describeRoot(item.root, cache).title) + (pending ? ", once you approve it" : ""),
      ...(pending ? { waiting: true } : {}),
      at: item.updated_at,
      home: everywhere ? "core" : homes.get(item.root),
      root: everywhere ? undefined : item.root,
      ref: item.id,
    };
  });

  const byTitle = new Map(threads.map((item) => [item.root + "\0" + item.title.toLowerCase(), "thread:" + item.id]));
  const trusted = trustedApproverKeys(cache, store.approvers);
  const tasks = inside(store.tasks, most.tasks).map((item): Unplaced => {
    const { task: doc } = item;
    const waiting = waits(doc, trusted, now);
    // Copies of a project share their tasks' ids, so the project belongs to it.
    const id = `task:${doc.task_id}:${item.root}`;
    if (doc.posted_by.harness) agents.tie(author(doc.posted_by.harness), id);
    const who = doc.assignee === "any" ? undefined : author(doc.assignee);
    agents.tie(who, id, 0);
    return {
      id,
      kind: "task",
      title: line(doc.title, 60),
      text: line(doc.title, 600),
      note: "Task for " + (who?.name ?? "any agent") + ", " + (waiting ? "waiting for you" : states[doc.state]),
      ...(waiting ? { waiting } : {}),
      at: item.updated_at,
      home: byTitle.get(item.root + "\0" + item.thread_title.toLowerCase()) ?? homes.get(item.root),
      root: item.root,
    };
  });

  const projects = roots.map(([root, at]): Unplaced => {
    const count = threads.filter((item) => item.root === root).length;
    const { title: name, note, gone } = describeRoot(root, cache);
    return { id: "project:" + root, kind: "project", title: line(name, 60), note, at, home: "core", weight: count, ...(gone ? {} : { root }) };
  });
  const shown = projects.length + threads.length + facts.length + tasks.length;
  const total = latest.size + store.threads.length + store.facts.length + store.tasks.length;
  return arrange([core, ...projects, ...threadPoints, ...decisions, ...facts, ...tasks, ...agents.points()], total - shown + unseen);
}

/** Threads the Mac app made are named after an id, which means nothing to people. What they asked first does. */
function title(value: string, rows: z.infer<typeof entry>[]): string {
  if (!/^ctxfile-[a-f0-9-]{36}$/i.test(value)) return line(value, 80);
  const first = rows.findLast(({ summary }) => summary.startsWith("You · "));
  return first ? line(first.summary.slice(6), 60) : "Mac chat";
}
function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return;
  }
}
