import { statSync } from "node:fs";
import path from "node:path";
import { GLOBAL_MEMORY_ROOT } from "../memory.js";
import { redactContent } from "../redact.js";
import type { MapRows } from "../storage/ingest-store.js";
import type { TaskRecord } from "../tasks.js";
import { arrange, type Unplaced } from "./memory-map-layout.js";
import { isWaitingOnYou } from "./task-view.js";

/** The one place in the middle, then everything ctxfile remembers and who it came from. */
export type MapKind = "core" | "project" | "thread" | "decision" | "fact" | "task" | "agent";
/** Agents the dashboard has an icon for. */
export const MAP_AGENTS = ["chatgpt", "claude", "gemini", "grok", "muse"] as const;
export type MapAgent = (typeof MAP_AGENTS)[number];

export interface MapPoint {
  /** Stays the same between updates, so a point can glide to its new place. */
  id: string;
  kind: MapKind;
  title: string;
  /** Where it came from, already worded. */
  note: string;
  /** The words themselves, when the title is only a name for them. */
  text?: string;
  agent?: MapAgent;
  /** Waiting for the person, such as a fact to approve. */
  waiting?: boolean;
  /** When it last changed. */
  at?: number;
  place: [number, number, number];
  size: number;
  root?: string;
}

/** A map of memory. The places are worked out here, so every screen shows the same one. */
export interface MemoryMap {
  /** The middle comes first. */
  points: MapPoint[];
  /** Pairs of places in the list above. Whatever a point belongs to comes first. */
  links: [number, number][];
  /** How far the furthest point is from the middle. */
  reach: number;
  /** Older things left out to keep the map readable. */
  hidden: number;
}

/** Newest first, so a long history shows what still matters. */
const MOST = { projects: 24, threads: 240, decisions: 160, decisionsPerThread: 8, facts: 240, tasks: 60, agents: 14 };
const NAMES: Record<MapAgent, string> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", grok: "Grok", muse: "Muse" };
const FAMILIES: [RegExp, MapAgent][] = [
  [/^claude/, "claude"],
  [/^(chatgpt|codex|openai)/, "chatgpt"],
  [/^(gemini|antigravity)/, "gemini"],
  [/^grok/, "grok"],
  [/^muse/, "muse"],
];
/** The Mac app saves everyone's messages itself, and names the speaker in the entry. */
const MAC_APP = "custom:ctxfile-mac";
const TASK_STATES: Partial<Record<TaskRecord["state"], string>> = {
  pending: "not started",
  claimed: "being worked on",
};

function line(text: string, limit: number): string {
  const flat = redactContent(text).text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}
const list = (names: string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(names);
const some = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

interface Author {
  id: string;
  name: string;
  agent?: MapAgent;
}

/** Which agent an entry came from. Nothing when it was the person. */
function author(harness: string, session = ""): Author | undefined {
  const speaker = harness === MAC_APP ? /^mac:[a-f0-9-]{36}:([\w ]+):/.exec(session)?.[1] : undefined;
  if (speaker === "You" || (harness === MAC_APP && speaker === undefined)) return undefined;
  const id = (speaker ?? harness).toLowerCase().replace(/^custom:/, "");
  const agent = FAMILIES.find(([pattern]) => pattern.test(id))?.[1];
  if (agent !== undefined) return { id: agent, name: NAMES[agent], agent };
  const name = id.replaceAll("-", " ").trim();
  return { id, name: name.charAt(0).toUpperCase() + name.slice(1) };
}

/** Remembers who an item is tied to while the map is put together. */
class Agents {
  private readonly found = new Map<string, Omit<Author, "id"> & { ties: Set<string>; count: number }>();

  /** `added` is how many entries of the item are the agent's own: none when something is only meant for it. */
  tie(who: Author | undefined, point: string, added = 1): void {
    if (who === undefined) return;
    const known = this.found.get(who.id) ?? { name: who.name, agent: who.agent, ties: new Set<string>(), count: 0 };
    known.ties.add(point);
    known.count += added;
    this.found.set(who.id, known);
  }

  points(): Unplaced[] {
    const rank = (agent?: MapAgent): number => (agent !== undefined ? MAP_AGENTS.indexOf(agent) : MAP_AGENTS.length);
    return [...this.found]
      .sort(([, a], [, b]) => b.count - a.count)
      .slice(0, MOST.agents)
      .sort(([, a], [, b]) => rank(a.agent) - rank(b.agent) || a.name.localeCompare(b.name))
      .map(([id, { name, agent, ties, count }]) => ({
        id: `agent:${id}`,
        kind: "agent",
        title: name,
        note: count > 0 ? `Added ${some(count, "entry", "entries")}` : "Nothing added yet",
        ...(agent !== undefined ? { agent } : {}),
        ties: [...ties],
      }));
  }
}

export interface MapPlaces {
  /** Where ctxfile keeps its data. The Mac app's chats without a project live inside it. */
  cacheDir: string;
  homedir: string;
  now: number;
}

function isFolder(root: string): boolean {
  try {
    return statSync(root).isDirectory();
  } catch {
    return false;
  }
}

function describeRoot(root: string, { cacheDir, homedir }: MapPlaces): { title: string; note: string; gone?: boolean } {
  if (root === path.join(cacheDir, "Workspace")) return { title: "No project", note: "Chats that don’t belong to a project" };
  const inHome = ["/", "\\"].some((separator) => root.startsWith(homedir + separator));
  const gone = !isFolder(root);
  return {
    // Windows and Unix separate folders differently, and a store can hold both.
    title: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root,
    note: gone ? "This folder was moved or deleted" : inHome ? `~${root.slice(homedir.length)}` : root,
    gone,
  };
}

/** Threads the Mac app made are named after an id, which means nothing to people. What they asked first does. */
function threadTitle(value: string, entries: MapRows["entries"]): string {
  if (!/^ctxfile-[a-f0-9-]{36}$/i.test(value)) return line(value, 80);
  // Entries come newest first.
  const first = entries.filter(({ summary }) => summary.startsWith("You · ")).at(-1);
  return first !== undefined ? line(first.summary.slice(6), 60) : "Mac chat";
}

/** Everything ctxfile remembers on this computer, in every project. Private threads never reach this. */
export function memoryMap(rows: MapRows, places: MapPlaces): MemoryMap {
  const core: Unplaced = { id: "core", kind: "core", title: "Every project", note: "What all your agents know, everywhere" };
  const agents = new Agents();

  const latest = new Map<string, number>();
  for (const { root, at } of [...rows.threads, ...rows.facts, ...rows.tasks]) {
    if (root !== GLOBAL_MEMORY_ROOT) latest.set(root, Math.max(latest.get(root) ?? 0, at));
  }
  const roots = [...latest].sort(([, a], [, b]) => b - a).slice(0, MOST.projects);
  const homes = new Map(roots.map(([root]) => [root, `project:${root}`]));
  const inside = <T extends { root: string }>(items: T[], limit: number): T[] =>
    items.filter(({ root }) => homes.has(root) || root === GLOBAL_MEMORY_ROOT).slice(0, limit);

  const threads = inside(rows.threads, MOST.threads);
  const entriesOf = new Map<number, MapRows["entries"]>(threads.map(({ id }) => [id, []]));
  for (const entry of rows.entries) entriesOf.get(entry.threadId)?.push(entry);

  const decisions: Unplaced[] = [];
  let unseen = 0;
  const threadPoints = threads.map((thread): Unplaced => {
    const id = `thread:${thread.id}`;
    const entries = entriesOf.get(thread.id) ?? [];
    const title = threadTitle(thread.title, entries);
    const names = new Set<string>();
    const taken = new Set<string>();
    for (const entry of entries) {
      const who = author(entry.harness, entry.sessionId);
      if (who !== undefined) names.add(who.name);
      agents.tie(who, id);
      for (const [index, decision] of entry.decisions.entries()) {
        const text = line(decision, 600);
        if (text === "" || taken.has(text)) continue;
        taken.add(text);
        if (taken.size > MOST.decisionsPerThread || decisions.length >= MOST.decisions) {
          unseen += 1;
          continue;
        }
        const from = who !== undefined ? ` by ${who.name}` : "";
        decisions.push({ id: `decision:${entry.id}:${index}`, kind: "decision", title: line(decision, 60), text, note: `Decided in ${title}${from}`, at: entry.at, home: id });
      }
    }
    const last = entries[0] !== undefined ? line(entries[0].summary, 400) : "";
    const count = some(entries.length, "entry", "entries");
    return {
      id,
      kind: "thread",
      title,
      note: names.size > 0 ? `${count} with ${list([...names].slice(0, 5))}` : count,
      ...(last !== "" ? { text: last } : {}),
      at: thread.at,
      home: homes.get(thread.root),
      weight: entries.length,
      root: thread.root,
    };
  });

  const facts = inside(rows.facts, MOST.facts).map((fact): Unplaced => {
    const id = `fact:${fact.id}`;
    const pending = fact.status === "pending";
    for (const source of fact.sources) agents.tie(author(source), id);
    const everywhere = fact.root === GLOBAL_MEMORY_ROOT;
    const shared = everywhere ? "Shared with every project" : `Shared in ${describeRoot(fact.root, places).title}`;
    return {
      id,
      kind: "fact",
      title: line(fact.text, 60),
      text: line(fact.text, 1_000),
      note: pending ? `${shared}, once you approve it` : shared,
      ...(pending ? { waiting: true } : {}),
      at: fact.at,
      home: everywhere ? "core" : homes.get(fact.root),
      ...(everywhere ? {} : { root: fact.root }),
    };
  });

  const byTitle = new Map(threads.map((thread) => [`${thread.root}\0${thread.title.toLowerCase()}`, `thread:${thread.id}`]));
  const tasks = inside(rows.tasks, MOST.tasks).map(({ root, at, task }): Unplaced => {
    // Copies of a project share their tasks' ids, so the project belongs to it.
    const id = `task:${task.task_id}:${root}`;
    if (task.posted_by.harness !== null) agents.tie(author(task.posted_by.harness), id);
    const who = task.assignee === "any" ? undefined : author(task.assignee);
    agents.tie(who, id, 0);
    const waiting = isWaitingOnYou(task, places.now);
    return {
      id,
      kind: "task",
      title: line(task.title, 60),
      text: line(task.title, 600),
      note: `Task for ${who?.name ?? "any agent"}, ${waiting ? "waiting for you" : (TASK_STATES[task.state] ?? task.state)}`,
      ...(waiting ? { waiting: true } : {}),
      at,
      home: byTitle.get(`${root}\0${task.thread.toLowerCase()}`) ?? homes.get(root),
      root,
    };
  });

  const projects = roots.map(([root, at]): Unplaced => {
    const { title, note, gone } = describeRoot(root, places);
    const weight = threads.filter((thread) => thread.root === root).length;
    return { id: `project:${root}`, kind: "project", title: line(title, 60), note, at, home: "core", weight, ...(gone === true ? {} : { root }) };
  });
  const shown = projects.length + threads.length + facts.length + tasks.length;
  const total = latest.size + rows.threads.length + rows.facts.length + rows.tasks.length;
  return arrange([core, ...projects, ...threadPoints, ...decisions, ...facts, ...tasks, ...agents.points()], total - shown + unseen);
}
