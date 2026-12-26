import { arrange, type Unplaced } from "../../../core/src/ui/memory-map-layout";
import type { ImportedMemory, MapPoint, MemoryMap, TaskView } from "../lib/types";
import sample from "./memory-map.json";

/** Made by the real server from sample sessions. Its times are how long ago something happened. */
const { points, links } = sample as MemoryMap;

/** The programs the demo's facts and tasks name, as the agents of the sample. */
const AGENTS: Record<string, { id: string; name: string }> = {
  chatgpt: { id: "chatgpt", name: "ChatGPT" },
  codex: { id: "chatgpt", name: "ChatGPT" },
  claude: { id: "claude", name: "Claude" },
  "claude-code": { id: "claude", name: "Claude" },
  grok: { id: "grok", name: "Grok" },
  cursor: { id: "cursor", name: "Cursor" },
};

const line = (text: string): string => (text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text);
/** What a point of the sample hangs from, or everything an agent is tied to. */
const above = (index: number): MapPoint[] => links.flatMap(([from, to]) => (to === index ? (points[from] ?? []) : []));

export interface DemoMemory {
  /** The project the demo is opened for. */
  root: string;
  facts: ImportedMemory[];
  tasks: TaskView[];
  start: number;
}

/**
 * The sample map with the facts and tasks of the demo's other pages, so what someone approves, rejects
 * or imports there shows here too. The words are those of the real server (`memory-map.ts` in the core).
 */
export function demoMap({ root, facts, tasks, start }: DemoMemory): MemoryMap {
  const home = `project:${root}`;
  const ownPages = ({ kind, root: of }: MapPoint): boolean => kind === "task" || (kind === "fact" && (of === undefined || of === root));
  const kept = points.flatMap((point, index): Unplaced[] => {
    if (ownPages(point) || point.kind === "agent") return [];
    const weight = point.kind === "project" ? links.filter(([from, to]) => from === index && points[to]?.kind === "thread").length : Number.parseInt(point.note, 10) || 0;
    return [{ ...point, home: above(index)[0]?.id, weight, ...(point.at === undefined ? {} : { at: start - point.at }) }];
  });

  const ties = new Map<string, { ids: string[]; added: number }>();
  const tie = (agent: string | undefined, id: string, added = 1): void => {
    if (agent === undefined) return;
    const known = ties.get(agent) ?? { ids: [], added: 0 };
    ties.set(agent, { ids: [...known.ids, id], added: known.added + added });
  };
  points.forEach(({ id, kind }, index) => {
    if (kind !== "agent") return;
    for (const point of above(index)) if (!ownPages(point)) tie(id.replace("agent:", ""), point.id);
  });

  const ownFacts = facts.map(({ id: number, scope, status, text, sources, updatedAt }): Unplaced => {
    const id = `fact:${number}`;
    for (const source of sources) tie(AGENTS[source]?.id, id);
    const everywhere = scope === "global";
    const shared = everywhere ? "Shared with every project" : `Shared in ${root.split("/").at(-1)}`;
    const waiting = status === "pending";
    return {
      id,
      kind: "fact",
      title: line(text),
      text,
      note: waiting ? `${shared}, once you approve it` : shared,
      ...(waiting ? { waiting } : {}),
      at: Date.parse(updatedAt),
      home: everywhere ? "core" : home,
      ...(everywhere ? {} : { root }),
    };
  });

  const ownTasks = tasks
    .filter(({ open }) => open)
    .map((task): Unplaced => {
      const id = `task:${task.task_id}:${root}`;
      if (task.posted_by.harness !== null) tie(AGENTS[task.posted_by.harness]?.id, id);
      tie(AGENTS[task.assignee]?.id, id, 0);
      const waiting = task.waiting_on_you;
      return {
        id,
        kind: "task",
        title: line(task.title),
        text: task.title,
        note: `Task for ${AGENTS[task.assignee]?.name ?? "any agent"}, ${waiting ? "waiting for you" : task.state === "claimed" ? "being worked on" : "not started"}`,
        ...(waiting ? { waiting } : {}),
        at: Date.parse(task.updated_at),
        home: kept.find((point) => point.kind === "thread" && point.root === root && point.title === task.thread)?.id ?? home,
        root,
      };
    });

  const agents = points
    .filter(({ kind }) => kind === "agent")
    .map((point): Unplaced => {
      const { ids = [], added = 0 } = ties.get(point.id.replace("agent:", "")) ?? {};
      return { ...point, note: added === 0 ? "Nothing added yet" : `Added ${added} ${added === 1 ? "entry" : "entries"}`, ties: ids };
    });
  return arrange([...kept, ...ownFacts, ...ownTasks, ...agents]);
}
