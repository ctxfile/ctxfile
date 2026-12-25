// What the map says in words, worked out from its points. No components, so it is easy to test.
import type { MapKind, MemoryMap } from "./types";

const kindNames: Record<MapKind, [string, string]> = {
  core: ["everything", "everything"],
  project: ["project", "projects"],
  thread: ["thread", "threads"],
  decision: ["decision", "decisions"],
  fact: ["fact", "facts"],
  task: ["task", "tasks"],
  agent: ["agent", "agents"],
};
export function counted(count: number, kind: MapKind): string {
  return kindNames[kind][count === 1 ? 0 : 1];
}

/** What is on the map, for the row of switches under it. */
export function legend({ points }: MemoryMap): { kind: MapKind; count: number }[] {
  const kinds: MapKind[] = ["project", "thread", "decision", "fact", "task", "agent"];
  return kinds.map((kind) => ({ kind, count: points.filter((point) => point.kind === kind).length })).filter(({ count }) => count > 0);
}

/** Everything one step away: what it belongs to, what hangs from it, and who was involved. */
export function ties({ points, links }: MemoryMap, index: number): number[] {
  return links.flatMap(([from, to]) => (from === index ? [to] : to === index ? [from] : [])).filter((at) => points[at] && points[at].kind !== "core");
}

/** Places on the map whose words match, with matching titles first. Everything when nothing was typed. */
export function search({ points }: MemoryMap, words: string): number[] {
  const wanted = words.trim().toLowerCase();
  const all = points.flatMap(({ kind }, index) => (kind === "core" ? [] : [index]));
  const has = (index: number, field: "title" | "text") => !!points[index]?.[field]?.toLowerCase().includes(wanted);
  return [...all.filter((index) => has(index, "title")), ...all.filter((index) => !has(index, "title") && has(index, "text"))];
}
