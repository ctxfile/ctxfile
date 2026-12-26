// The contract between the voice station and its screens (the Mac app and the phone).
// No imports: Metro, esbuild and tsc all compile this file.

export const PROTOCOL = 1;
export const SAMPLE_RATE = 24_000;
export const DEFAULT_PORT = 8791;

export const agentIDs = ["chatgpt", "claude", "gemini", "grok", "muse"] as const;
export type AgentID = (typeof agentIDs)[number];
export const agentNames: Record<AgentID, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  grok: "Grok",
  muse: "Muse",
};

export type Availability = "checking" | "missing" | "installed" | "signIn" | "ready";
export type Phase = "idle" | "connecting" | "listening" | "hearing" | "thinking" | "speaking";
/** What an agent may touch for one task. "answer" has no project access at all, "control" uses the computer instead. */
export const accesses = ["answer", "read", "edit", "control"] as const;
export type Access = (typeof accesses)[number];
export type JobState = "working" | "done" | "failed" | "stopped";

/** Kinds of work that can have a preferred agent. */
export const workKinds = ["coding", "review", "research", "writing", "other"] as const;
export type WorkKind = (typeof workKinds)[number];
export const workNames: Record<WorkKind, string> = {
  coding: "Coding",
  review: "Reviews",
  research: "Research",
  writing: "Writing",
  other: "Everything else",
};
/** An agent that gets the work by itself, or "ask" to be asked each time. */
export type Choice = AgentID | "ask";
/** Who does each kind of work when nobody is named. */
export type Preferences = Partial<Record<WorkKind, Choice>>;

/** What the voice is called until the user gives it a name. */
export const DEFAULT_NAME = "ctxfile";
/** How often the user says the name during setup, so the computer learns how they say it. */
export const CALLS = 3;
export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];
/** asleep: until its name is called. muted: nothing listens until the person turns it on again by hand. */
export const rests = ["asleep", "muted"] as const;
export type Rest = (typeof rests)[number];

export interface AgentModel {
  id: string;
  /** What people call it, such as "Opus 5.5". */
  name: string;
}
/** Reasons an agent can't work that last until someone does something about them, or time passes. */
export type Trouble = "update" | "signIn" | "limit" | "blocked";

/** What is known about an agent, apart from what it is doing. */
export interface AgentDetails {
  /** Missing until its app has said which one it uses. Some apps only say so in a reply. */
  model?: AgentModel;
  /** Whether the person picked that model. Otherwise it is the app's own default. */
  picked: boolean;
  /** Version of its app on the computer. */
  version?: string;
  plan?: string;
  /** Why its last task failed. Cleared when one works. */
  trouble?: Trouble;
  /** Replies in this session, and how long they took on average. */
  replies: number;
  average?: number;
  last?: { task: string; failed: boolean; excerpt: string };
}

export interface AgentState {
  id: AgentID;
  availability: Availability;
  /** The job this agent is on right now. */
  job?: string;
  /** Other agents on the same job, for drawing the links between them. */
  with: AgentID[];
  /** Short description of the latest visible step, such as "Editing cart.ts". */
  step?: string;
  /** The agent on the same job it is talking to or working for right now, for drawing the stream between them. */
  to?: AgentID;
  /** Missing from a station older than this field. */
  details?: AgentDetails;
}

/** A team talking a task through. The station words it, so every screen says the same. */
export interface DiscussionView {
  /** Where it is, or how it ended. Empty when there is nothing to say about that. */
  status: string;
  /** Whether it can still take a remark, or be told to finish. */
  open: boolean;
  /** What each agent is doing, or where it stood in its latest reply. */
  stands: { agent: AgentID; text: string }[];
  /**
   * What was said so far, in order, without the final answer. Round 0 holds the first views.
   * Without an agent, the user said it. Empty for older jobs.
   */
  turns: { agent?: AgentID; model?: string; round: number; text: string; stand?: string }[];
}

export interface JobView {
  id: string;
  /** The Mac app thread it came from. */
  thread?: string;
  kind: "solo" | "team";
  lead: AgentID;
  agents: AgentID[];
  task: string;
  access: Access;
  state: JobState;
  startedAt: number;
  endedAt?: number;
  /** An excerpt. The full reply stays on the station. */
  excerpt?: string;
  /** Who has replied so far, with which model, and how long it took. Missing from an older station. */
  replies?: { agent: AgentID; model?: string; ms: number; failed: boolean }[];
  /** Missing when agents work alone, and from an older station. */
  discussion?: DiscussionView;
}

export interface Line {
  id: number;
  who: "you" | "voice";
  text: string;
  final: boolean;
}

export interface ScreenView {
  id: string;
  kind: "mac" | "phone";
  name: string;
}

/** Something an agent may only do after a yes. The text is ready to show, and names what is on screen. */
export interface PermissionRequest {
  id: string;
  agent: AgentID;
  text: string;
}

export interface VoiceState {
  phase: Phase;
  muted: boolean;
  /** What the user calls the voice. Missing from a station older than this field. */
  name?: string;
  /** Only while the user is being shown around. "calls" counts how often the computer recognized the name. */
  setup?: { named: boolean; calls: number };
  /** The voice speaks up by itself to give news. Nothing the microphone hears is sent meanwhile. */
  announcing?: boolean;
  station: string;
  provider: { id: string; label: string; model: string; voice: string; ready: boolean; typed: boolean };
  agents: AgentState[];
  jobs: JobView[];
  lines: Line[];
  project?: string;
  edits: boolean;
  /** Whether agents may use this computer. Missing from a station older than this field. */
  control?: boolean;
  request?: PermissionRequest;
  /** The one screen whose microphone and speaker are in use. */
  floor?: string;
  screens: ScreenView[];
  /** Missing from a station older than this field. */
  preferences?: Preferences;
  /** A message that is safe to show as it is. */
  notice?: string;
}

/** The one place in the middle, then everything ctxfile remembers and who it came from. */
export const mapKinds = ["core", "project", "thread", "decision", "fact", "task", "agent"] as const;
export type MapKind = (typeof mapKinds)[number];

export interface MapPoint {
  /** Stays the same between updates, so a point can glide to its new place. */
  id: string;
  kind: MapKind;
  title: string;
  /** Where it came from, already worded. */
  note: string;
  /** The words themselves, when the title is only a name for them. */
  text?: string;
  /** Set when it is one of the agents ctxfile has an icon for. */
  agent?: AgentID;
  /** Waiting for the person, such as a fact to approve. */
  waiting?: boolean;
  /** When it last changed. */
  at?: number;
  place: [number, number, number];
  size: number;
  /** Where the Mac app can open or change it. */
  root?: string;
  ref?: number;
}

/** A map of memory. The engine works out the places, so every screen shows the same one. */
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

export type MacScreen = "workspace" | "projects" | "memory" | "context" | "connections" | "voice";

/**
 * Station to screen. Assistant audio travels as PCM16 frames, outside this union.
 * On the phone channel everything after "challenge" and "hello" is sealed (see seal.ts),
 * so a readable "welcome" also proves the station holds the pairing key.
 */
export type StationFrame =
  | { type: "challenge"; version: number; nonce: string }
  /** "now" is the station's clock, which the times in the state are read against. */
  | { type: "welcome"; id: string; now: number; state: VoiceState }
  | { type: "state"; state: VoiceState }
  | { type: "clear" }
  | { type: "show"; screen: MacScreen }
  /** The user asked for another look. Every screen keeps its own. */
  | { type: "theme"; theme: Theme }
  /** The user told the voice to stop listening here. */
  | { type: "rest"; how: Rest }
  /** The user wants this computer to always listen for the voice's name, or to stop doing so. */
  | { type: "listen"; on: boolean }
  /** Sent only to the screen that asked. The problem is safe to show as it is. */
  | { type: "map"; map?: MemoryMap; problem?: string };

/** Screen to station. Microphone audio travels as PCM16 frames, outside this union. */
export type ScreenFrame =
  | { type: "hello"; version: number; kind: "phone"; name: string; nonce: string; proof: string }
  /** "provider": the voice service this screen showed. When it is another one by now, nothing starts and nothing is sent. */
  | { type: "start"; provider?: string }
  | { type: "stop" }
  | { type: "mute"; on: boolean }
  | { type: "interrupt" }
  | { type: "text"; text: string; provider?: string }
  | { type: "cancel"; job: string }
  /** Has agents who are discussing something give their final answer after this round. */
  | { type: "finish"; job: string }
  /** Without an agent, the preference is forgotten. */
  | { type: "prefer"; kind: WorkKind; agent?: Choice }
  | { type: "name"; name: string }
  /** Starts or ends showing the user around. "hears": this screen can recognize the name by itself. */
  | { type: "setup"; on: boolean; hears?: boolean }
  /** The user's yes or no to a request. */
  | { type: "answer"; request: string; allow: boolean }
  /** This screen recognized the voice's name during setup. */
  | { type: "called" }
  /** Asks for the map of memory. A station older than this ignores it. */
  | { type: "map" };

export interface Pairing {
  name: string;
  key: string;
  /** Addresses to try, in order: "192.168.1.5:8791" or a full wss:// URL. */
  at: string[];
}

export function pairingLink({ name, key, at }: Pairing): string {
  const fields = [
    "v=" + PROTOCOL,
    "name=" + encodeURIComponent(name),
    "key=" + encodeURIComponent(key),
    "at=" + encodeURIComponent(at.join(",")),
  ];
  return "ctxfile://pair?" + fields.join("&");
}

/** Hand-rolled because React Native's URL does not parse custom schemes consistently. */
export function parsePairing(link: string): Pairing | undefined {
  const match = /^ctxfile:\/\/\/?pair\/?\?(.+)$/.exec(link.trim());
  if (!match?.[1]) return;
  const fields = new Map<string, string>();
  try {
    for (const part of match[1].split("&")) {
      const split = part.indexOf("=");
      if (split > 0) fields.set(part.slice(0, split), decodeURIComponent(part.slice(split + 1)));
    }
  } catch {
    return;
  }
  const key = fields.get("key") ?? "";
  const at = (fields.get("at") ?? "").split(",").filter((address) => socketURL(address));
  if (fields.get("v") !== String(PROTOCOL) || !/^[\w-]{43}$/.test(key) || !at.length || at.length > 12) return;
  return { name: (fields.get("name") ?? "").slice(0, 60) || "My Mac", key, at };
}

/** Android doesn't refuse a name or a port that can't exist. It ends the whole app, so nothing like that may get that far. */
function exists(host = "", port = "1"): boolean {
  const labels = host.replace(/\.$/, "").split(".");
  return host.length <= 253 && labels.every((label) => label.length >= 1 && label.length <= 63) && Number(port) >= 1 && Number(port) <= 65535;
}

/** Plain ws:// is limited to a bare host and port. Anything with a scheme has to be wss://. */
export function socketURL(address: string): string | undefined {
  const secure = /^wss:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(?:\/[\w./-]*)?$/i.exec(address);
  if (secure) return exists(secure[1], secure[2]) ? address : undefined;
  const plain = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(address);
  return plain && exists(plain[1], plain[2]) ? "ws://" + address + "/channel" : undefined;
}
