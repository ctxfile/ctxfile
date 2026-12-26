import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import type { AgentDetails } from "../../shared/voice.js";
import { finishedJob, localFrame, serveLocal, type LocalFrame } from "../voice/local.js";
import { screen, stationKit } from "./support/station.js";

// The Swift tests read the same files, so a change on either side fails on both.
const lines = (name: string) => {
  const file = readFileSync(new URL("../../Tests/Fixtures/" + name, import.meta.url), "utf8");
  return file.trim().split("\n").map((line): unknown => JSON.parse(line));
};

/** Field names and types, without the values. Lists merge their entries, so optional fields count once seen. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return [value.map(shape).reduce((all, next) => merge(all, next), {})];
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
  return typeof value;
}
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function merge(a: unknown, b: unknown): unknown {
  if (Array.isArray(a) && Array.isArray(b)) return [merge(a[0], b[0])];
  if (!isRecord(a) || !isRecord(b)) return b;
  return { ...a, ...Object.fromEntries(Object.entries(b).map(([key, value]) => [key, merge(a[key], value)])) };
}

it("accepts every command the Mac app sends", () => {
  for (const command of lines("voice-commands.jsonl")) expect(localFrame.safeParse(command).success, JSON.stringify(command)).toBe(true);
});

it("sends the Mac app frames in the shape its tests decode", async () => {
  const { station, voice, runs, harness } = stationKit();
  const everything: Required<AgentDetails> = {
    model: { id: "claude-opus-9", name: "Opus 9" },
    picked: true,
    version: "2.1",
    plan: "Max",
    trouble: "limit",
    replies: 2,
    average: 9000,
    last: { task: "Check", failed: false, excerpt: "Looks right." },
  };
  vi.spyOn(harness, "about").mockReturnValue(everything);
  const input = new PassThrough();
  const output = new PassThrough();
  const sent: LocalFrame[] = [];
  output.on("data", (data: Buffer) => {
    for (const line of data.toString().trim().split("\n")) sent.push(JSON.parse(line) as LocalFrame);
  });
  serveLocal({ station, input, output, configure: () => undefined, renew: () => undefined });
  input.write('{"type":"configure","provider":"scripted","key":"key"}\n{"type":"start"}\n');
  await vi.waitFor(() => expect(voice.opened).toHaveLength(1));
  station.attach(screen("p1"));
  harness.settings = { ...harness.settings, root: "/tmp/shop" };
  harness.prefer(["coding"], "claude");
  station.handle("p1", { type: "setup", on: true, hears: true });
  station.handle("p1", { type: "name", name: "Jarvis" });
  station.enter({ thread: "7E9B1C52-4C0D-4E6B-9F6A-2B1D3C4E5F60", private: false });
  voice.events.ready();
  voice.events.hearing(true);
  await harness.call("ask_agents", '{"agents":["claude"],"task":"Check","access":"answer"}', true);
  runs[0]?.finish({ text: "Looks right.", model: everything.model });
  await vi.waitFor(() => expect(harness.jobs.working).toHaveLength(0));
  await harness.call("team_up", '{"lead":"grok","partners":["chatgpt"],"task":"Name it","access":"answer"}', true);
  for (const { finish } of runs.slice(1)) finish({ text: "Beacon", model: everything.model });
  await vi.waitFor(() => expect(runs).toHaveLength(5));
  runs[3]?.run.step("Reading cart.ts");
  runs[4]?.finish({ text: "Works for me\nVERDICT: AGREE", model: everything.model });
  vi.spyOn(harness, "request", "get").mockReturnValue({ id: "r-1", agent: "claude", text: "Claude wants to press “Send” in Mail." });
  voice.events.heard("Hey Grok", true);
  voice.events.said("On it", false);
  voice.events.audio(Buffer.alloc(4));

  const frames = lines("voice-frames.jsonl") as LocalFrame[];
  const expected = frames.find((frame) => frame.type === "state");
  await vi.waitFor(() => {
    const last = sent.findLast((frame) => frame.type === "state");
    if (last?.type !== "state" || expected?.type !== "state") throw new Error("No state yet");
    // A notice only appears when something needs saying.
    expect(shape({ ...last.state, notice: "" })).toEqual(shape(expected.state));
  });
  const providers = frames.find((frame) => frame.type === "providers");
  expect(shape(sent.find((frame) => frame.type === "providers"))).toEqual(shape(providers));
  const done = harness.jobs.all.find((job) => job.state === "done");
  const finished = frames.find((frame) => frame.type === "finished");
  expect(done && shape(finishedJob(done))).toEqual(finished?.type === "finished" && shape(finished.job));
  station.close();
});
