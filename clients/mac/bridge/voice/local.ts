import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { agentIDs, type AgentID, type StationFrame } from "../../shared/voice.js";
import { sequence } from "../harness/discussion.js";
import type { Job } from "../harness/jobs.js";
import { commandFrame } from "./channel.js";
import { voiceProviders, type VoiceProvider } from "./provider.js";
import type { Station } from "./station.js";

const FOLDERS = 200;
const REFERENCE = 100_000;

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
  folders: z.array(z.string().startsWith("/")).max(FOLDERS).default([]),
  reference: z.string().max(REFERENCE).default(""),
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

/** What a setting that can't be used becomes: always the choice that allows less. */
const least: Configuration = {
  type: "configure",
  provider: "practice",
  key: "",
  edits: false,
  control: false,
  memory: false,
  models: {},
  folders: [],
  reference: "",
  private: true,
  phone: false,
  attentive: false,
  hears: false,
};
/** Whatever else is refused is a switch, or something the user never sees. */
const refusals: Partial<Record<string, string>> = {
  provider: "That voice service can’t be used, so Practice is. Change it in voice settings.",
  key: "That voice key can’t be used. Enter it again in voice settings.",
  model: "That voice model’s name can’t be used, so the usual one is. Change it in voice settings.",
  voice: "That voice’s name can’t be used, so the usual one is. Change it in voice settings.",
  models: "The name of an agent’s model can’t be used, so the usual one is.",
  folders: "Voice can work in " + FOLDERS + " projects at most, so the rest are left out.",
};
const switches = ["edits", "control", "memory", "private", "phone", "attentive", "hears"];

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The part of a list or a text that can still be used. */
function rest(name: string, value: unknown): Partial<Configuration> {
  const { models, folders } = configuration.shape;
  if (name === "folders" && Array.isArray(value))
    return { folders: value.filter((folder) => folders.safeParse([folder]).success).slice(0, FOLDERS) };
  if (name === "models" && isRecord(value))
    return { models: Object.assign({}, ...Object.entries(value).map(([agent, model]) => models.safeParse({ [agent]: model }).data)) };
  // The newest is at the end.
  if (name === "reference" && typeof value === "string") return { reference: value.slice(-REFERENCE) };
  // The key belongs to the service at that address and to no other.
  if (name === "endpoint") return { key: "" };
  return {};
}

/**
 * Settings of which some can't be used. Nothing the user turned off may stay on because of another setting,
 * so the rest still counts.
 */
function usable(value: Record<string, unknown>): { settings: Configuration; refused?: string } {
  const { shape } = configuration;
  const names = Object.keys(value).filter((name): name is keyof typeof shape => Object.hasOwn(shape, name));
  const refused = names.filter((name) => !shape[name].safeParse(value[name]).success);
  const kept = Object.fromEntries(names.filter((name) => !refused.includes(name)).map((name) => [name, value[name]]));
  const settings = configuration.parse({
    provider: least.provider,
    ...kept,
    ...Object.fromEntries(refused.map((name) => [name, least[name]])),
    ...Object.assign({}, ...refused.map((name) => rest(name, value[name]))),
  });
  const said = refused.flatMap((name) => refusals[name] ?? (switches.includes(name) ? "Some voice settings couldn’t be read, so they are off." : []));
  return { settings, refused: [...new Set(said)].join(" ") || undefined };
}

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
    if (!parsed.success) console.error("Unknown frame from the app");
    const partly = !parsed.success && isRecord(value) && value.type === "configure" ? usable(value) : undefined;
    const frame = parsed.data ?? partly?.settings;
    if (!frame) return;
    if (frame.type === "audio") return station.hear(id, Buffer.from(frame.data, "base64"));
    if (frame.type === "renew") return options.renew();
    if (frame.type !== "configure") return station.handle(id, frame);
    station.refused = partly?.refused;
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
