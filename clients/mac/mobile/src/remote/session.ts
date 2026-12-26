import type { Choice, Pairing, Theme, WorkKind } from "../../../shared/voice";
import type { Levels, SoundOptions } from "./sound";
import { Remote, type RemoteOptions, type Snapshot } from "./remote";

export interface SoundPort {
  muted: boolean;
  allowed: () => Promise<boolean>;
  start: (options: SoundOptions) => void;
  stop: () => void;
  play: (chunk: Uint8Array) => void;
  clear: () => void;
  levels: () => Levels;
}

/** The most the computer takes in one message. It drops a longer one without a word (see "text" in channel.ts). */
export const LONGEST = 6_000;

/** Why there is no conversation on this phone. "late": the computer took too long to start it. */
export type Problem = "microphone" | "sound" | "late";

export interface View extends Snapshot {
  /** Whether the conversation is running on this phone, and not on another screen. */
  talking: boolean;
  problem?: Problem;
}

/** One paired computer: its link, and the sound that goes with it. */
export class Session {
  private readonly remote: Remote;
  private readonly sound: SoundPort;
  private readonly listeners = new Set<() => void>();
  private view: View;
  private sounding: "off" | "typed" | "spoken" = "off";
  /** How the conversation was started here. Typing is not a yes to the microphone. */
  private chosen: "typed" | "spoken" = "typed";
  /** The app is out of sight on a phone that would cut the microphone there. */
  private away = false;

  constructor(options: { pairing: Pairing; phone: string; sound: SoundPort; dress?: (theme: Theme) => void } & Pick<RemoteOptions, "open" | "nonce">) {
    const { sound, ...rest } = options;
    this.sound = sound;
    this.remote = new Remote({ ...rest, audio: (chunk) => sound.play(chunk), clear: () => sound.clear(), late: () => this.settle("late") });
    this.view = { ...this.remote.getSnapshot(), talking: false };
    this.remote.subscribe(() => this.follow());
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSnapshot = () => this.view;
  readonly levels = () => this.sound.levels();

  open() {
    this.remote.start();
  }
  close() {
    this.remote.stop();
    this.sound.stop();
    this.sounding = "off";
  }
  wake() {
    this.away = false;
    this.remote.wake();
  }
  /** Ends a conversation here, and one that was only about to start or to pick up again. */
  leave() {
    this.away = true;
    if (this.remote.engaged) this.end();
  }

  async begin() {
    await this.start();
  }
  /** Has the voice ask for a name and who does what. This phone has no name to listen for, so nothing is practiced. */
  async setUp() {
    const setup = { type: "setup", on: true, hears: false } as const;
    if (this.view.talking) this.remote.send(setup);
    else await this.start(setup);
  }
  finishSetup() {
    this.remote.send({ type: "setup", on: false });
  }
  /** Whether the computer was asked to. */
  private async start(...first: Parameters<Remote["send"]>): Promise<boolean> {
    this.settle(undefined);
    // Taken now, because the computer can switch while the system asks. Without one, nobody has seen what would start.
    const { shown } = this;
    if (!shown) return false;
    const { typed } = shown;
    // Asked here, by a tap, so the system's question makes sense when it appears.
    if (!typed && !(await this.sound.allowed())) {
      this.settle("microphone");
      return false;
    }
    // Android puts its question in place of the app, so only being away once it is answered counts.
    if (this.away) return false;
    this.chosen = typed ? "typed" : "spoken";
    this.remote.send(...first, { type: "start", provider: shown.id });
    return true;
  }
  /** The voice service this phone shows. The computer may have switched to another one that the user hasn't seen yet. */
  private get shown() {
    return this.view.voice?.provider;
  }
  end() {
    // Nobody is left to ask about the rest. Sent together, because what follows from ending comes back here.
    const setup = this.view.talking && this.view.voice?.setup ? [{ type: "setup", on: false } as const] : [];
    this.remote.send(...setup, { type: "stop" });
  }
  mute(on: boolean) {
    // Takes effect on the phone at once, before the computer has heard about it.
    this.sound.muted = on;
    this.remote.send({ type: "mute", on });
  }
  interrupt() {
    this.sound.clear();
    this.remote.send({ type: "interrupt" });
  }
  /** Whether it went out. If not, the words are still the user's to keep. */
  async say(text: string): Promise<boolean> {
    const words = text.trim();
    if (!words || words.length > LONGEST) return false;
    const { shown } = this;
    if (!this.view.talking && !(await this.start())) return false;
    this.remote.send({ type: "text", text: words, provider: shown?.id });
    return true;
  }
  cancel(job: string) {
    this.remote.send({ type: "cancel", job });
  }
  /** Has agents who are discussing something give their final answer after this round. */
  finish(job: string) {
    this.remote.send({ type: "finish", job });
  }

  /** The computer keeps the choice. Without an agent it is forgotten. */
  prefer(kind: WorkKind, agent?: Choice) {
    this.remote.send({ type: "prefer", kind, ...(agent ? { agent } : {}) });
  }
  /** What to call the voice. The computer says so in a notice when a name won't do. */
  name(name: string) {
    this.remote.send({ type: "name", name });
  }
  answer(request: string, allow: boolean) {
    this.remote.send({ type: "answer", request, allow });
  }
  /** Asks for the map of memory. It arrives in the snapshot. */
  readonly recall = () => this.remote.send({ type: "map" });
  settle(problem: Problem | undefined) {
    this.change({ ...this.view, problem });
  }

  private follow() {
    const snapshot = this.remote.getSnapshot();
    const { talking } = this.remote;
    const wanted = !talking ? "off" : snapshot.voice?.provider.typed ? "typed" : "spoken";
    // The computer switched to a voice that listens.
    if (wanted === "spoken" && this.chosen === "typed") return this.end();
    this.sound.muted = snapshot.voice?.muted ?? true;
    if (wanted !== this.sounding) {
      this.sounding = wanted;
      if (wanted === "off") this.sound.stop();
      else {
        this.sound.start({
          ...(wanted === "spoken" ? { capture: (chunk: Uint8Array) => this.remote.hear(chunk) } : {}),
          lost: () => {
            this.end();
            this.settle("sound");
          },
        });
      }
    }
    this.change({ ...this.view, ...snapshot, talking });
  }

  private change(view: View) {
    this.view = view;
    for (const listener of this.listeners) listener();
  }
}
