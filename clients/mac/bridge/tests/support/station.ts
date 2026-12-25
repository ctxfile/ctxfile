import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { agentIDs, type StationFrame, type VoiceState } from "../../../shared/voice.js";
import type { AgentResult, AgentRun } from "../../harness/agents.js";
import { Harness } from "../../harness/harness.js";
import type { JournalEntry } from "../../harness/journal.js";
import type { VoiceEvents, VoiceOptions, VoiceProvider, VoiceSession } from "../../voice/provider.js";
import { Station } from "../../voice/station.js";

const homes = mkdtempSync(join(tmpdir(), "ctxfile-station-"));
process.on("exit", () => rmSync(homes, { recursive: true, force: true }));
let kits = 0;

/** A voice service that does nothing until the test makes it speak. */
export function scriptedVoice() {
  const opened: { options: VoiceOptions; events: VoiceEvents }[] = [];
  const session = {
    audio: vi.fn<(chunk: Buffer) => void>(),
    text: vi.fn<(text: string) => void>(),
    interrupt: vi.fn<() => void>(),
    result: vi.fn<(id: string, output: string) => void>(),
    proceed: vi.fn<() => void>(),
    inform: vi.fn(),
    cue: vi.fn<VoiceSession["cue"]>(),
    brief: vi.fn<VoiceSession["brief"]>(),
    close: vi.fn<() => void>(),
  };
  const provider: VoiceProvider = {
    id: "scripted",
    label: "Scripted",
    model: "scripted-1",
    voice: "nova",
    voices: ["nova"],
    about: "A test voice.",
    needsKey: true,
    typed: false,
    open(options, events) {
      opened.push({ options, events });
      return session;
    },
  };
  return {
    provider,
    session,
    opened,
    get events() {
      const last = opened.at(-1);
      if (!last) throw new Error("No voice session is open");
      return last.events;
    },
  };
}

export function stationKit(options: { idleMinutes?: number; providers?: Record<string, VoiceProvider> } = {}) {
  const voice = scriptedVoice();
  const runs: { run: AgentRun; finish: (result: AgentResult) => void }[] = [];
  const entries: JournalEntry[] = [];
  const home = join(homes, String(++kits));
  const harness = new Harness(
    { clientHome: home, cacheDir: join(home, ".ctxfile"), request: () => Promise.reject(new Error("offline")) },
    Station.events(() => station),
    (entry) => entries.push(entry),
    (run) => new Promise((finish) => runs.push({ run, finish })),
  );
  vi.spyOn(harness, "refresh").mockResolvedValue();
  for (const id of agentIDs) harness.availability[id] = "ready";
  const station: Station = new Station("Studio", harness, { providers: { scripted: voice.provider }, ...options });
  station.configure({ provider: "scripted", key: "key" });
  return { station, harness, voice, runs, entries };
}

export function screen(id: string, kind: "mac" | "phone" = "phone") {
  const frames: StationFrame[] = [];
  const heard: Buffer[] = [];
  return {
    id,
    kind,
    name: id,
    frames,
    heard,
    send: (frame: StationFrame) => void frames.push(frame),
    audio: (chunk: Buffer) => void heard.push(chunk),
    get state(): VoiceState | undefined {
      const last = frames.findLast((frame) => frame.type === "state");
      return last?.type === "state" ? last.state : undefined;
    },
    count: (type: StationFrame["type"]) => frames.filter((frame) => frame.type === type).length,
  };
}
