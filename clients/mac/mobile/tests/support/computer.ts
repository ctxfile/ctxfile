import { screenProof, SecureLink } from "../../../shared/seal";
import {
  PROTOCOL,
  type AgentState,
  type JobView,
  type Pairing,
  type ScreenFrame,
  type VoiceState,
} from "../../../shared/voice";

export const pairing: Pairing = { name: "Studio", key: "k".repeat(43), at: ["192.168.1.5:8791"] };

export function agents(change: Partial<Record<AgentState["id"], Partial<AgentState>>> = {}): AgentState[] {
  return (["chatgpt", "claude", "gemini", "grok", "muse"] as const).map((id) => ({ id, availability: "ready", with: [], ...change[id] }));
}

export function state(change: Partial<VoiceState> = {}): VoiceState {
  return {
    phase: "idle",
    muted: false,
    station: "Studio",
    provider: { id: "grok", label: "Grok Voice", model: "grok-voice-3.0", voice: "eve", ready: true, typed: false },
    agents: agents(),
    jobs: [],
    lines: [],
    project: "/Users/someone/projects/cart",
    edits: false,
    screens: [{ id: "phone-1", kind: "phone", name: "iPhone" }],
    ...change,
  };
}

export function job(change: Partial<JobView> = {}): JobView {
  return { id: "j1", kind: "solo", lead: "claude", agents: ["claude"], task: "Check the tests", access: "read", state: "working", startedAt: Date.now(), ...change };
}

type Listener = ((event: never) => void) | null;

/** The computer at the other end. It speaks the real protocol, with the real encryption. */
export class Computer {
  readonly received: ScreenFrame[] = [];
  readonly audio: Uint8Array[] = [];
  readonly tried: string[] = [];
  key = pairing.key;
  version = PROTOCOL;
  online = true;
  /** How many milliseconds the computer's clock is ahead of the phone's. */
  ahead = 0;
  view = state();
  /** What it calls the phone. The real one picks another for every connection. */
  id = "phone-1";
  private line?: { socket: FakeSocket; link: SecureLink };

  /** Replaces the global WebSocket until the returned function is called. */
  install(): () => void {
    const before = globalThis.WebSocket;
    const answer = (socket: FakeSocket) => this.answer(socket);
    class Installed extends FakeSocket {
      constructor(url: string) {
        super(url, answer);
      }
    }
    globalThis.WebSocket = Installed as unknown as typeof WebSocket;
    return () => {
      globalThis.WebSocket = before;
    };
  }

  private answer(socket: FakeSocket) {
    this.tried.push(socket.url);
    if (!this.online) return socket.drop();
    const nonce = "s".repeat(32);
    socket.heard = (data) => {
      if (typeof data !== "string") return this.open(data);
      const hello = JSON.parse(data) as Extract<ScreenFrame, { type: "hello" }>;
      const greeting = { key: this.key, stationNonce: nonce, screenNonce: hello.nonce };
      if (hello.proof !== screenProof(greeting, hello.name)) return socket.drop(4401);
      this.line = { socket, link: new SecureLink(greeting, "station") };
      this.send({ type: "welcome", id: this.id, now: Date.now() + this.ahead, state: this.view });
    };
    socket.deliver(JSON.stringify({ type: "challenge", version: this.version, nonce }));
  }

  private open(data: Uint8Array) {
    const content = this.line?.link.open(data);
    if (typeof content === "string") this.received.push(JSON.parse(content) as ScreenFrame);
    else if (content) this.audio.push(content);
  }

  send(frame: object | Uint8Array) {
    const sealed = this.line?.link.seal(frame instanceof Uint8Array ? frame : JSON.stringify(frame));
    if (sealed) this.line?.socket.deliver(sealed.buffer);
  }
  show(change: Partial<VoiceState>) {
    this.view = { ...this.view, ...change };
    this.send({ type: "state", state: this.view });
  }
  /** What the station answers when this phone starts a conversation. */
  talk(change: Partial<VoiceState> = {}) {
    this.show({ phase: "listening", floor: this.id, ...change });
  }
  drop(code?: number) {
    this.line?.socket.drop(code);
  }
  commands() {
    return this.received.map(({ type }) => type);
  }
}

class FakeSocket {
  binaryType = "";
  onmessage: Listener = null;
  onclose: Listener = null;
  onerror: Listener = null;
  heard?: (data: string | Uint8Array) => void;
  private closed = false;

  constructor(
    readonly url: string,
    answer: (socket: FakeSocket) => void,
  ) {
    void Promise.resolve().then(() => this.closed || answer(this));
  }
  send(data: string | Uint8Array) {
    this.heard?.(data);
  }
  close() {
    this.closed = true;
  }
  deliver(data: string | ArrayBuffer) {
    if (!this.closed) (this.onmessage as ((event: { data: unknown }) => void) | null)?.({ data });
  }
  drop(code = 1006) {
    if (this.closed) return;
    this.closed = true;
    (this.onclose as ((event: { code: number }) => void) | null)?.({ code });
  }
}
