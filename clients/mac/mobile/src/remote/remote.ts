import { screenProof, SecureLink } from "../../../shared/seal";
import {
  PROTOCOL,
  socketURL,
  type MemoryMap,
  type Pairing,
  type ScreenFrame,
  type StationFrame,
  type Theme,
  type VoiceState,
  themes,
} from "../../../shared/voice";

/** The part of a WebSocket this needs. React Native, browsers and Node's ws all have it. */
export interface Socket {
  binaryType: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send: (data: string | Uint8Array<ArrayBuffer>) => void;
  close: () => void;
}

/**
 * looking: trying to reach the computer, for as long as it takes.
 * refused: something answered, but wouldn't take this phone's code.
 * outdated: something answered with another version of the app.
 *
 * Nobody has proved to be the paired computer at that point. So the last two are only a guess about
 * what is wrong, made when no address worked, and the phone keeps trying behind them.
 */
export type LinkState = "looking" | "joined" | "refused" | "outdated";

/** What the computer last sent about its memory, and why it couldn't send more. */
export interface MemoryView {
  map?: MemoryMap;
  /** Safe to show as it is. */
  problem?: string;
}

export interface Snapshot {
  link: LinkState;
  /** Whether it has been looking long enough that something is probably wrong. */
  slow: boolean;
  /** What the station calls this phone. */
  id?: string;
  /** How many milliseconds the computer's clock is ahead of this phone's. */
  ahead: number;
  voice?: VoiceState;
  /** Missing until this phone has asked for it, and once the computer may no longer share it. */
  memory?: MemoryView;
}

export interface RemoteOptions {
  pairing: Pairing;
  /** Shown on the computer. */
  phone: string;
  open: (url: string) => Socket;
  /** At least 16 random characters. */
  nonce: () => string;
  audio: (chunk: Uint8Array) => void;
  clear: () => void;
  /** The user asked the voice for another look. */
  dress?: (theme: Theme) => void;
  /** The computer started a conversation so long after the tap that it was ended again. */
  late?: () => void;
  patience?: number;
  silence?: number;
  retries?: number[];
  /** How long to wait after being turned away. The computer blocks a phone that keeps asking. */
  recheck?: number;
  /** How long the computer has to start a conversation after someone tapped. */
  answer?: number;
}

type Command = Exclude<ScreenFrame, { type: "hello" }>;

/**
 * The phone's end of the channel. It finds the computer, proves it was paired, and from then on
 * mirrors the station's state. All decisions are made on the computer.
 */
export class Remote {
  private snapshot: Snapshot = { link: "looking", slow: false, ahead: 0 };
  private readonly listeners = new Set<() => void>();
  private sockets = new Set<Socket>();
  /** Sockets that sent a challenge while another one was still being greeted. */
  private waiting: { socket: Socket; nonce: string }[] = [];
  private greeted?: { socket: Socket; link: SecureLink };
  private joined = false;
  private attempts = 0;
  private lastHeard = 0;
  /** When a conversation was cut off, what this phone was called then and who listened, so it can pick up again after a short drop. */
  private cut?: { at: number; id: string; provider: string };
  /** Someone tapped to talk on this phone. The computer can't turn the microphone on by itself. */
  private asked = false;
  private askedAt = 0;
  /** The notice there was at that tap. Another one is the computer saying why it can't start. */
  private noticed?: string;
  private declined = false;
  /** That tap got no answer in time. One may still come. */
  private overdue = false;
  /** Muted here. Only this phone can lift it, whatever the computer says. */
  private quiet = false;
  /** What the computer last said, before this phone's own mute. */
  private told?: VoiceState;
  /** Why an address turned this phone away, while others may still work. */
  private reason?: "refused" | "outdated";
  private timers: { retry?: ReturnType<typeof setTimeout>; patience?: ReturnType<typeof setTimeout>; watch?: ReturnType<typeof setInterval> } = {};
  private running = false;

  constructor(private readonly options: RemoteOptions) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSnapshot = () => this.snapshot;

  /** Whether this phone's microphone and speaker are the ones in use. */
  get talking(): boolean {
    const { id, voice } = this.snapshot;
    return this.asked && !!voice && !!id && voice.floor === id && voice.phase !== "idle";
  }
  /** Whether it is talking, has asked to, or would pick up again by itself. */
  get engaged(): boolean {
    return this.asked || !!this.cut;
  }

  start() {
    const { link } = this.snapshot;
    if (this.running && (link === "looking" || link === "joined")) return;
    this.drop();
    this.running = true;
    this.attempts = 0;
    this.update({ link: "looking", slow: false });
    this.connect();
  }

  stop() {
    this.running = this.asked = false;
    this.cut = undefined;
    this.drop();
  }

  /** The app came back to the front. A link that went quiet meanwhile is not worth waiting for. */
  wake() {
    if (!this.running) return;
    if (this.joined && Date.now() - this.lastHeard < 12_000) return;
    if (!this.joined && (this.snapshot.link !== "looking" || this.sockets.size)) return;
    this.lost();
    this.attempts = 0;
    this.connect();
  }

  /** Commands that belong together go in one call. Whoever listens hears about it once, after the last one. */
  send(...commands: Command[]) {
    for (const command of commands) {
      this.seal(JSON.stringify(command));
      // What this phone does about its own microphone doesn't wait for an answer.
      if (command.type === "start") {
        this.asked = true;
        this.askedAt = Date.now();
        this.noticed = this.told?.notice;
        this.declined = this.overdue = this.quiet = false;
      }
      if (command.type === "mute") this.quiet = command.on;
      if (command.type === "stop") this.hangUp();
      // As the computer does. When the same thing goes wrong again, it is news again.
      if (this.told && (command.type === "start" || command.type === "name" || command.type === "prefer")) this.told = { ...this.told, notice: undefined };
    }
    this.update({});
  }

  /** The conversation is over on this phone. Only another tap starts one here. */
  private hangUp() {
    this.asked = this.overdue = false;
    this.cut = undefined;
    if (this.told?.floor === this.snapshot.id) this.told = this.told && { ...this.told, floor: undefined, phase: "idle" };
  }

  hear(chunk: Uint8Array) {
    if (this.talking && !this.snapshot.voice?.muted) this.seal(chunk);
  }

  private seal(data: string | Uint8Array) {
    if (!this.joined || !this.greeted) return;
    try {
      this.greeted.socket.send(this.greeted.link.seal(data));
    } catch {
      // The socket is closing. Its close event starts the next attempt.
    }
  }

  /** Tries every address at once. A computer often has several, and only some work from here. */
  private connect() {
    clearTimeout(this.timers.retry);
    this.reason = undefined;
    const { pairing, open, patience = 7_000 } = this.options;
    for (const address of pairing.at) {
      const url = socketURL(address);
      if (!url) continue;
      const socket = open(url);
      socket.binaryType = "arraybuffer";
      this.sockets.add(socket);
      socket.onmessage = ({ data }) => this.receive(socket, data);
      socket.onerror = () => undefined;
      socket.onclose = ({ code }) => this.closed(socket, code);
    }
    this.timers.patience = setTimeout(() => this.again(), patience);
  }

  private receive(socket: Socket, data: unknown) {
    if (!this.sockets.has(socket)) return;
    if (this.greeted?.socket === socket) return this.open(data);
    const frame = typeof data === "string" ? parse(data) : undefined;
    if (frame?.type !== "challenge" || typeof frame.nonce !== "string") return this.leave(socket);
    if (frame.version !== PROTOCOL) return this.leave(socket, "outdated");
    this.waiting.push({ socket, nonce: frame.nonce });
    this.greet();
  }

  /** One at a time, so a computer reached twice doesn't see two phones. */
  private greet() {
    if (this.greeted) return;
    const next = this.waiting.shift();
    if (!next) return;
    const { pairing, phone, nonce } = this.options;
    const greeting = { key: pairing.key, stationNonce: next.nonce, screenNonce: nonce() };
    this.greeted = { socket: next.socket, link: new SecureLink(greeting, "screen") };
    const hello: ScreenFrame = {
      type: "hello",
      version: PROTOCOL,
      kind: "phone",
      name: phone,
      nonce: greeting.screenNonce,
      proof: screenProof(greeting, phone),
    };
    next.socket.send(JSON.stringify(hello));
  }

  private open(data: unknown) {
    const { greeted } = this;
    if (!greeted) return;
    let content: string | Uint8Array;
    try {
      if (!(data instanceof ArrayBuffer)) throw new Error("Not sealed");
      content = greeted.link.open(new Uint8Array(data));
    } catch {
      // Another device answered at this address, or something changed a message on the way.
      if (this.joined) return this.again();
      return this.leave(greeted.socket);
    }
    this.lastHeard = Date.now();
    if (typeof content !== "string") return this.joined ? this.options.audio(content) : undefined;
    const frame = parse(content);
    if (frame?.type === "welcome") return this.welcome(greeted.socket, frame);
    if (!this.joined) return;
    if (frame?.type === "state") this.hearState(frame.state);
    // Its state says so too, but a moment later, and the connection may break before that.
    if (frame?.type === "rest") {
      this.hangUp();
      this.update({});
    }
    if (frame?.type === "clear") this.options.clear();
    if (frame?.type === "theme" && themes.includes(frame.theme)) this.options.dress?.(frame.theme);
    // When memory was switched off there, this phone doesn't keep showing it.
    if (frame?.type === "map") this.update({ memory: { map: frame.map, problem: frame.problem } });
  }

  private hearState(voice: VoiceState) {
    const before = this.talking;
    if (this.asked && voice.floor !== this.snapshot.id && voice.notice && voice.notice !== this.noticed) this.declined = true;
    // A tap counts for the conversation it starts, not for one the computer starts later. Typing needs no microphone.
    if (this.asked && !before && !voice.provider.typed && Date.now() - this.askedAt > (this.options.answer ?? 5_000)) {
      this.asked = false;
      this.overdue = !this.declined;
    }
    this.update({ voice });
    // It ended there, or moved to another screen. Talking here again takes another tap.
    if (before && !this.talking) this.asked = false;
    if (!this.overdue || voice.floor !== this.snapshot.id || voice.phase === "idle") return;
    // Left alone, the computer would keep paying for a conversation that this phone doesn't show.
    this.send({ type: "stop" });
    this.options.late?.();
  }

  private welcome(socket: Socket, { id, now, state: voice }: Extract<StationFrame, { type: "welcome" }>) {
    this.joined = true;
    this.asked = this.overdue = false;
    this.attempts = 0;
    clearTimeout(this.timers.patience);
    for (const other of this.sockets) if (other !== socket) this.leave(other);
    this.reason = undefined;
    const { silence = 26_000 } = this.options;
    clearInterval(this.timers.watch);
    this.timers.watch = setInterval(() => {
      if (Date.now() - this.lastHeard > silence) this.again();
    }, Math.min(silence / 4, 5_000));
    this.update({ link: "joined", slow: false, id, ahead: now - Date.now(), voice });
    const { cut, quiet } = this;
    this.cut = undefined;
    if (!cut || Date.now() - cut.at >= 45_000) return;
    // Another screen may have taken over meanwhile. Then it keeps the conversation.
    if (voice.floor && !this.wasHere(voice, cut.id)) return;
    // Another voice service is a choice to make again. It is named as well, because it can still change before this arrives.
    const { provider } = cut;
    if (voice.provider.id !== provider) return;
    this.send({ type: "start", provider }, ...(quiet ? [{ type: "mute", on: true } as const] : []));
  }

  /**
   * Whether the conversation still belongs to this phone's last connection. The computer can take a while
   * to notice that one is gone. It counts from one again after a restart, so the name has to fit as well.
   */
  private wasHere({ floor, screens }: VoiceState, id: string): boolean {
    return floor === id && screens.some((screen) => screen.id === id && screen.name === this.options.phone);
  }

  private closed(socket: Socket, code?: number) {
    if (!this.sockets.delete(socket)) return;
    const active = this.greeted?.socket === socket;
    if (active && this.joined) return this.again();
    if (active && code === 4401) this.reason = "refused";
    if (active && code === 4400) this.reason = "outdated";
    this.waiting = this.waiting.filter((item) => item.socket !== socket);
    if (active) this.greeted = undefined;
    this.greet();
    if (!this.sockets.size) this.again();
  }

  /** Lets go of one socket without treating it as a lost connection. */
  private leave(socket: Socket, reason?: Remote["reason"]) {
    if (reason) this.reason = reason;
    socket.close();
    this.closed(socket);
  }

  private turnedAway(link: "refused" | "outdated") {
    this.drop();
    this.update({ link, id: undefined, voice: undefined, memory: undefined });
    this.timers.retry = setTimeout(() => this.connect(), this.options.recheck ?? 90_000);
  }

  private lost() {
    const { id, voice } = this.snapshot;
    if (this.talking && id && voice) this.cut = { at: Date.now(), id, provider: voice.provider.id };
    this.drop();
    this.options.clear();
    const slow = this.attempts > 1;
    // A phone that was shut out can't tell that from a computer it can't reach. So only a short drop leaves what was shared.
    const memory = slow ? undefined : this.snapshot.memory;
    this.update({ link: "looking", slow, id: undefined, voice: undefined, memory });
  }

  private again() {
    if (!this.running) return;
    if (this.reason) return this.turnedAway(this.reason);
    const { retries = [400, 1_000, 2_000, 4_000, 8_000] } = this.options;
    const wait = retries[Math.min(this.attempts++, retries.length - 1)] ?? 1_000;
    this.lost();
    this.timers.retry = setTimeout(() => this.connect(), wait);
  }

  private drop() {
    clearTimeout(this.timers.retry);
    clearTimeout(this.timers.patience);
    clearInterval(this.timers.watch);
    const { sockets } = this;
    this.sockets = new Set();
    this.waiting = [];
    this.greeted = undefined;
    this.joined = false;
    for (const socket of sockets) socket.close();
  }

  private update(change: Partial<Snapshot>) {
    if ("voice" in change) this.told = change.voice;
    const { told } = this;
    this.snapshot = { ...this.snapshot, ...change, voice: told && { ...told, muted: told.muted || this.quiet } };
    for (const listener of this.listeners) listener();
  }
}

function parse(text: string): StationFrame | undefined {
  try {
    const value: unknown = JSON.parse(text);
    // Only a paired station can produce a sealed frame, so its shape needs no further checks.
    return value && typeof value === "object" && "type" in value ? (value as StationFrame) : undefined;
  } catch {
    return;
  }
}
