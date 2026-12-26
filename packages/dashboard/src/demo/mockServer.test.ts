import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ImportedMemoryList, MapPoint, MemoryMap, TaskList } from "../lib/types";
import { installMockServer } from "./mockServer";

async function get<T>(path: string): Promise<T> {
  return (await (await fetch(`/api/internal/${path}`)).json()) as T;
}
const send = (path: string, method: string, body: unknown = {}) => fetch(`/api/internal/${path}`, { method, body: JSON.stringify(body) });
const root = "/Users/you/projects/acme-checkout";
const onMap = async (kind: MapPoint["kind"]) => (await get<MemoryMap>("map")).points.filter((point) => point.kind === kind);

describe("The demo's map", () => {
  beforeAll(() => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in tests"))));
    installMockServer();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("shows the facts and the open tasks of the other pages, under the same ids", async () => {
    const [{ entries }, { tasks }, facts, taskPoints] = await Promise.all([
      get<ImportedMemoryList>("memories"),
      get<TaskList>("tasks?state=open"),
      onMap("fact"),
      onMap("task"),
    ]);
    const here = facts.filter((fact) => fact.root === undefined || fact.root === root);
    expect(here.map(({ id, text, waiting = false }) => [id, text, waiting]).sort()).toEqual(
      entries.map(({ id, text, status }) => [`fact:${id}`, text, status === "pending"]).sort(),
    );
    expect(taskPoints.map(({ id, text, waiting = false }) => [id, text, waiting]).sort()).toEqual(
      tasks.map((task) => [`task:${task.task_id}:${root}`, task.title, task.waiting_on_you]).sort(),
    );
  });

  it("counts for an agent only what it added", async () => {
    const { points, links } = await get<MemoryMap>("map");
    const cursor = points.findIndex(({ title }) => title === "Cursor");
    // One entry in a thread and one fact. The task it works on came from Claude.
    expect(points[cursor]?.note).toBe("Added 2 entries");
    expect(links.filter(([, to]) => to === cursor).map(([from]) => points[from]?.kind).sort()).toEqual(["fact", "task", "thread"]);
  });

  it("follows what is approved, rejected, finished and imported", async () => {
    await send("memories/6/approve", "POST");
    await send("memories/3", "DELETE");
    await send("memories/import", "POST", { text: JSON.stringify({ scope: "project", entries: [{ category: "gotcha", text: "The sandbox forgets events after a day." }], complete: true }) });
    const facts = await onMap("fact");
    expect(facts.find(({ id }) => id === "fact:6")).toMatchObject({ note: "Shared with every project" });
    expect(facts.some(({ waiting }) => waiting)).toBe(false);
    expect(facts.some(({ id }) => id === "fact:3")).toBe(false);
    expect(facts.find(({ title }) => title.startsWith("The sandbox"))).toMatchObject({ note: "Shared in acme-checkout", root });

    const [first] = (await get<TaskList>("tasks?state=open")).tasks;
    await send(`tasks/${first?.task_id}/reject`, "POST");
    expect((await onMap("task")).map(({ id }) => id)).not.toContain(`task:${first?.task_id}:${root}`);
  });
});
