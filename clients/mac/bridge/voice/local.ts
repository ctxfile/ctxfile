import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { agentIDs, type AgentID, type StationFrame } from "../../shared/voice.js";
import { sequence } from "../harness/discussion.js";
import type { Job } from "../harness/jobs.js";
import { commandFrame } from "./channel.js";
import { voiceProviders, type VoiceProvider } from "./provider.js";
import type { Station } from "./station.js";

export const configuration = z.strictObject({
  type: z.literal("configure"),
  provider: z.string().max(40),
  key: z.string().max(4096).default(""),
  model: z.string().trim().max(128).optional(),
  voice: z.string().trim().max(128).optional(),
  endpoint: z.string().max(300).optional(),
  edits: z.boolean().default(false),
  /** Whether agents may open apps, click and type on this computer. */
  control: z.boolean().default(false),
  /** Whether agents may be given the saved memory. */
  memory: z.boolean().default(false),
  models: z.partialRecord(z.enum(agentIDs), z.string().max(128)).default({}),
  root: z.string().startsWith("/").optional(),
  folders: z.array(z.string().startsWith("/")).max(200).default([]),
  reference: z.string().max(100_000).default(""),
  /** The thread that is open in the app. Work remembers which one it came from. */
  thread: z.string().max(64).optional(),
  private: z.boolean().default(false),
  phone: z.boolean().default(false),
  /** Whether the app listens for the voice's name while no conversation is going on. */
  attentive: z.boolean().default(false),
  /** Whether it can recognize the name at all. */
  hears: z.boolean().default(false),
  port: z.number().int().min(0).max(65535).optional(),
});
export type Configuration = z.infer<typeof configuration>;

export const localFrame = z.union([
  configuration,
  z.strictObject({ type: z.literal("audio"), data: z.string().max(400_000) }),
  z.strictObject({ type: z.literal("renew") }),
  commandFrame,
]);

/** What the Mac app receives in addition to the frames every screen gets. */
export type LocalFrame =
  | StationFrame
  | { type: "audio"; data: string }
  | { type: "providers"; providers: Omit<VoiceProvider, "open">[] }
  | { type: "pairing"; link?: string; problem?: string }
  | { type: "finished"; job: FinishedJob };

export interface FinishedJob {
  id: string;
  thread?: string;
  /** The folder the agents worked in. The voice can use another project than the one open in the app. */
  root?: string;
  lead: AgentID;
  task: string;
  state: Job["state"];
  /** In the order they came. Without an agent, the user said it during a discussion. */
  replies: { agent?: AgentID; text: string; model?: string }[];
}

export function finishedJob(job: Job): FinishedJob {
  const { id, lead, task, state, place, root } = job;
  const replies = sequence(job).flatMap((item) => {
    if (!item.text) return [];
    if (!("agent" in item)) return [{ text: item.text }];
    return [{ agent: item.agent, text: item.text, ...(item.model ? { model: item.model.name } : {}) }];
  });
  return { id, thread: place.thread, ...(root ? { root } : {}), lead, task, state, replies };
}

/** Speaks newline-delimited JSON with the app that started this process. Nothing listens on the network. */
export function serveLocal(options: {
  station: Station;
  input: Readable;
  output: Writable;
  configure: (value: Configuration) => void;
  renew: () => void;
}): { send: (frame: LocalFrame) => void; ended: Promise<void> } {
  const { station, input, output } = options;
  const id = "mac";
  const send = (frame: LocalFrame) => {
    output.write(JSON.stringify(frame) + "\n");
  };
  // The app builds its provider picker from this, so a new provider needs no change there.
  const providers = Object.values(voiceProviders).map(({ id, label, needsKey, typed, model, voice, voices, about, keyPage }) => {
    return { id, label, needsKey, typed, model, voice, voices, about, keyPage };
  });
  send({ type: "providers", providers });
  let attached = false;
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return console.error("Unreadable frame from the app");
    }
    const parsed = localFrame.safeParse(value);
    if (!parsed.success) return console.error("Unknown frame from the app");
    const frame = parsed.data;
    if (frame.type === "audio") return station.hear(id, Buffer.from(frame.data, "base64"));
    if (frame.type === "renew") return options.renew();
    if (frame.type !== "configure") return station.handle(id, frame);
    options.configure(frame);
    if (!attached) {
      attached = true;
      const audio = (chunk: Buffer) => send({ type: "audio", data: chunk.toString("base64") });
      const state = station.attach({ id, kind: "mac", name: "Mac", send, audio });
      send({ type: "state", state });
    }
  });
  return { send, ended: new Promise((resolve) => lines.on("close", resolve)) };
}
