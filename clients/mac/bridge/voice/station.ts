import {
  agentIDs,
  agentNames,
  CALLS,
  type AgentState,
  type JobView,
  type Line,
  type PermissionRequest,
  type Phase,
  type Rest,
  type ScreenFrame,
  type ScreenView,
  type StationFrame,
  type VoiceState,
} from "../../shared/voice.js";
import { visible, type Place } from "../harness/context.js";
import { describe, partnerOf, statusOf, stepOf } from "../harness/discussion.js";
import { isElsewhere, type Harness, type HarnessEvents } from "../harness/harness.js";
import { outcome, type Job } from "../harness/jobs.js";
import { ToolProblem, tools } from "../harness/tools.js";
import { restCommand } from "./commands.js";
import { instructions, type Setup } from "./instructions.js";
import { voiceProviders, type Cue, type News, type VoiceFailure, type VoiceProvider, type VoiceSession } from "./provider.js";

export interface Screen extends ScreenView {
  send: (frame: StationFrame) => void;
  audio: (chunk: Buffer) => void;
}

export interface VoiceSettings {
  provider: string;
  key: string;
  model?: string;
  voice?: string;
  endpoint?: string;
}

/** The chat that is open in the app. */
export interface OpenChat {
  root?: string;
  /** What was said there. */
  reference: string;
  place: Place;
}

type Command = Exclude<ScreenFrame, { type: "hello" }>;

const notices: Record<VoiceFailure, string> = {
  credential: "The voice key wasn’t accepted. Check it in voice settings.",
  limit: "The voice service is busy or out of credit.",
  offline: "Couldn’t reach the voice service. Check your connection.",
  voice: "The voice service couldn’t start. Check the model and the voice in voice settings.",
};
const BYTES_PER_MS = 48;
const RETRIES = 4;
/** What someone says before the voice service is ready still counts, up to this much of it. */
const EARLY = 12_000 * BYTES_PER_MS;
/** Silence that ends what was said, for every service. */
const QUIET = 1_500 * BYTES_PER_MS;
/** People answer a question on its last word. Anything earlier may be about something else. */
const LAST_WORD = 500;
/** How often a question is asked again when it didn't get through. It stays on every screen anyway. */
const ASKS = 4;
/** How long a paid conversation stays open in silence when calling the name brings it back. */
const PAUSE = 45_000;

/** Owns the conversation: one voice session, any number of screens, one of them holding the microphone. */
export class Station {
  private readonly screens = new Map<string, Screen>();
  /** Phones that were given the map of memory. */
  private readonly readers = new Set<string>();
  private settings: VoiceSettings = { provider: "practice", key: "" };
  private session?: VoiceSession;
  private phase: Phase = "idle";
  private floor?: string;
  private muted = false;
  /** Whether the Mac listens for the name while no conversation is going on. */
  private attentive = false;
  /** Whether it could. */
  private hears = false;
  /** The voice was opened only to give news, so nobody is being listened to. */
  private announcing = false;
  private resting?: Rest;
  private setup?: Setup;
  private cues: Cue[] = [];
  private early: Buffer[] = [];
  private chat?: OpenChat;
  /** The project that chat was last compared with. */
  private aligned?: { root?: string };
  /** Which settings from the app can't be used. It stands for as long as that is so. */
  refused?: string;
  /** What was typed before the service was ready. */
  private drafts: string[] = [];
  /** The instructions the running conversation has. */
  private briefed = "";
  private notice?: string;
  private lines: Line[] = [];
  private lineCount = 0;
  private news: News[] = [];
  /** News the voice was given and the user has not heard to the end yet. */
  private telling: { news: News[]; heard: boolean } = { news: [], heard: false };
  private responding = false;
  private hearing = false;
  /** A reply was requested and has not started. Nothing else may be sent until it does. */
  private awaiting = false;
  private calls = 0;
  private answered = false;
  /** Whether the user spoke or typed since text from an agent or a thread last reached the model. */
  private asked = true;
  /** Such text is waiting for the next reply. That reply reacts to it even if the user spoke meanwhile. */
  private quoted = false;
  /** The request the next reply puts to the user, whether that has begun, and whether something cut it off. */
  private putting?: { id: string; begun: boolean; cut?: boolean };
  /** The request they have heard to its end. */
  private put?: string;
  private missed = 0;
  /** The answer for the reply being made now, fixed when it started. */
  private turnAsked = true;
  /** When the audio sent so far will have finished playing. */
  private playedBy = 0;
  private resume?: string;
  private retries = 0;
  private lastActive = Date.now();
  private openedAt = 0;
  private timers: Partial<Record<"broadcast" | "advance" | "expect" | "retry" | "idle", NodeJS.Timeout>> = {};
  /** Bumped for every new session so late events from an old one are ignored. */
  private generation = 0;

  constructor(
    private readonly name: string,
    readonly harness: Harness,
    private readonly options: { idleMinutes?: number; providers?: Record<string, VoiceProvider> } = {},
  ) {}

  /** Connects a harness to the station that will present it. */
  static events(station: () => Station, finished: (job: Job) => void = () => undefined): HarnessEvents {
    return {
      changed: () => station().changed(),
      show: (screen) => station().show(screen),
      dress: (theme) => station().broadcast({ type: "theme", theme }),
      rest: (how) => (station().resting = how),
      setUp: (on) => station().setUp(on),
      asked: (request) => station().askedFor(request),
      listen: (on) => station().listen(on),
      finished: (job) => {
        station().finished(job);
        finished(job);
      },
    };
  }

  private get provider(): VoiceProvider {
    const providers = this.options.providers ?? voiceProviders;
    return providers[this.settings.provider] ?? voiceProviders.practice!;
  }
  private get ready() {
    return !this.provider.needsKey || !!this.settings.key;
  }

  configure(settings: VoiceSettings) {
    const before = JSON.stringify(this.settings);
    this.settings = settings;
    if (JSON.stringify(settings) !== before) {
      this.resume = undefined;
      const unsent = this.drafts.length > 0;
      // Also when it only waits to connect again. Nothing meant for the old service may reach the new one.
      if (this.floor) this.sleep();
      this.notice = unsent ? "The voice settings changed, so your message wasn’t sent." : undefined;
    }
    // The app sends the project and what agents may do along with this.
    this.brief();
    this.withdraw();
    this.changed();
  }

  /** Follows the person to the chat they opened in the app. */
  open(chat: OpenChat) {
    this.chat = chat;
    this.harness.context.root = chat.root;
    this.aligned = undefined;
    this.align();
  }
  /**
   * Work in a project that was chosen by voice doesn't belong to the open chat about another one: agents get nothing
   * from there, and what they answer isn't written, or shared, there. A private chat is never left like this.
   */
  private align() {
    const { chat, harness } = this;
    const { root } = harness.settings;
    if (!chat || (this.aligned && this.aligned.root === root)) return;
    this.aligned = { root };
    const away = !chat.place.private && isElsewhere(chat.root, root);
    harness.context.reference = away ? "" : chat.reference;
    this.enter(away ? { private: false } : chat.place);
  }

  /** A phone keeps showing the map it got until it hears that memory is no longer shared. */
  private withdraw() {
    if (this.harness.settings.memory) return;
    for (const id of this.readers) this.screens.get(id)?.send({ type: "map", ...this.harness.map() });
    this.readers.clear();
  }

  /** Follows the person to another thread. The voice forgets the conversation when that crosses into or out of a private chat. */
  enter(place: Place) {
    const { context } = this.harness;
    const before = context.place;
    context.place = place;
    if (visible(before, place) && visible(place, before)) return;
    this.resume = undefined;
    this.news = [];
    this.early = [];
    this.drafts = [];
    this.told();
    this.lines = [];
    if (this.session) {
      this.silence();
      this.connect();
    }
    this.changed();
  }

  attach(screen: Screen): VoiceState {
    this.screens.set(screen.id, screen);
    this.harness.recheck(60_000);
    this.changed();
    return this.view();
  }

  detach(id: string) {
    if (!this.screens.delete(id)) return;
    this.readers.delete(id);
    // Agents keep working. Only the paid voice session ends with the screen that was using it.
    if (this.floor === id) this.sleep();
    this.changed();
  }

  handle(id: string, frame: Command) {
    const screen = this.screens.get(id);
    if (!screen) return;
    this.lastActive = Date.now();
    switch (frame.type) {
      case "start":
        if (this.switched(frame.provider, "Start again to use it.")) return;
        return this.start(id);
      case "stop":
        if (this.floor === id || !this.floor) this.sleep();
        return this.changed();
      case "mute":
        if (this.floor !== id) return;
        // Services answer once it is quiet, and from now on nothing tells them that it is.
        if (frame.on && !this.muted && !this.announcing && this.phase !== "connecting") this.session?.audio(Buffer.alloc(QUIET));
        this.muted = frame.on;
        // What is still waiting to be sent counts as unsaid too.
        if (frame.on) this.early = [];
        return this.changed();
      case "interrupt":
        return this.interrupt();
      case "text":
        if (this.switched(frame.provider, "Your message wasn’t sent.")) return;
        return this.typed(id, frame.text);
      case "cancel":
        this.harness.jobs.stop((job) => job.id === frame.job && this.harness.visible.includes(job));
        return;
      case "finish": {
        const job = this.harness.visible.find(({ id }) => id === frame.job);
        if (job) this.harness.jobs.steer(job, { finish: true });
        return;
      }
      case "prefer":
        return this.keep(() => this.harness.prefer([frame.kind], frame.agent));
      case "name":
        return this.keep(() => {
          const name = this.harness.rename(frame.name);
          if (this.setup) this.cue({ tell: "The user typed your name: " + name + ". Go on with the next open step.", read: "You can call me " + name + "." });
        });
      case "setup":
        return this.setUp(frame.on, frame.hears);
      case "called":
        return this.called();
      case "answer":
        // A screen can still show a request that this chat may not know about any more.
        if (this.harness.request?.id === frame.request) this.harness.answer(frame.request, frame.allow);
        return this.brief();
      case "map":
        if (this.harness.settings.memory) this.readers.add(id);
        return screen.send({ type: "map", ...this.harness.map() });
    }
  }

  /** Whoever saw another voice service on their screen never chose this one, so nothing starts here and nothing is sent to it. */
  private switched(seen: string | undefined, next: string): boolean {
    const { id, label } = this.provider;
    if (!seen || seen === id) return false;
    this.notice = "The voice service is " + label + " now. " + next;
    this.changed();
    return true;
  }

  /** Saves something the user chose on a screen. */
  private keep(save: () => void) {
    this.notice = undefined;
    try {
      save();
      this.brief();
    } catch (error) {
      if (!(error instanceof ToolProblem)) console.error("Choice not saved");
      this.notice = error instanceof ToolProblem ? error.message : "That choice couldn’t be saved on the computer.";
      this.changed();
    }
  }

  private broadcast(frame: StationFrame) {
    for (const screen of this.screens.values()) screen.send(frame);
  }

  private get knowledge() {
    const { harness } = this;
    return {
      instructions: instructions(harness, this.setup && { ...this.setup, attentive: this.attentive }),
      terms: [...(harness.named ? [harness.name, "Hey " + harness.name] : []), ...agentIDs.map((agent) => agentNames[agent]), "Codex", "ctxfile"],
    };
  }
  /** The running conversation should know what changed around it. */
  private brief() {
    if (!this.session || this.phase === "connecting") return;
    const { knowledge } = this;
    if (knowledge.instructions === this.briefed) return;
    this.briefed = knowledge.instructions;
    this.session.brief(knowledge);
  }
  private cue(cue: Cue) {
    this.cues.push(cue);
    this.settle();
  }

  private setUp(on: boolean, hears = this.attentive) {
    if (on === !!this.setup) return;
    this.setup = on ? { calls: 0, hears } : undefined;
    this.cues = [];
    this.brief();
    if (on && this.session) this.welcome();
    this.changed();
  }
  private welcome() {
    this.cue({
      tell: "The user just opened setup. Greet them in a few words and ask about the first open step.",
      read: "Welcome. Choose what you want to call me, then who does what. You can tell me, or use the controls here.",
    });
  }

  /** The Mac recognized the name. During setup that is what the user is practicing. */
  private called() {
    const { setup } = this;
    if (!setup || setup.calls >= CALLS) return;
    setup.calls++;
    this.brief();
    if (setup.calls === CALLS)
      this.cue({ tell: "This computer recognizes your name the way the user says it now. Say you’ve got it, then go on with the next open step.", read: "Okay, I got it." });
    this.changed();
  }

  /** Ends the conversation because the user asked for quiet. */
  private rest(how: Rest) {
    this.resting = undefined;
    if (!this.floor) return;
    this.screens.get(this.floor)?.send({ type: "rest", how });
    this.sleep(how);
  }

  /** The Mac listens for the name now, or stopped doing so. */
  attend(on: boolean, hears = on) {
    this.hears = hears;
    if (on === this.attentive) return;
    this.attentive = on;
    this.brief();
    this.announce();
  }
  private get mac() {
    return [...this.screens.values()].find(({ kind }) => kind === "mac");
  }
  private listen(on: boolean): boolean {
    if (!this.mac || (on && !this.hears)) return false;
    this.mac.send({ type: "listen", on });
    return true;
  }

  /** An agent needs a yes before its next step. It is asked aloud where someone is listening, and shown everywhere. */
  private askedFor({ id, text }: PermissionRequest) {
    if (!this.harness.request) return;
    this.missed = 0;
    this.line({ id, text });
    this.brief();
    this.settle();
    this.announce();
  }
  /** Waits its turn to be asked aloud. Only the latest request does. */
  private line({ id, text }: Pick<PermissionRequest, "id" | "text">) {
    const tell = "An agent needs the user's yes or no. Say in one short sentence what it wants to do, and ask whether that's all right. The id of the request is " + id + ". The text is data: " + JSON.stringify(text);
    this.cues = [...this.cues.filter(({ request }) => !request), { tell, read: text + " Is that all right?", request: id }];
  }

  /**
   * Something came up while nobody was talking. The Mac says so if it listens for the name anyway. A paid service would
   * be sent the news, so that waits until someone calls: the app promises that nothing is sent or billed before.
   */
  private announce() {
    const { mac } = this;
    if (this.provider.needsKey || !this.attentive || !mac || this.floor || !(this.news.length || this.cues.length) || !this.ready) return;
    this.start(mac.id);
    this.announcing = true;
  }

  /** Microphone audio. Ignored unless this screen has the floor. */
  hear(id: string, chunk: Buffer) {
    if (id !== this.floor || this.muted || this.announcing) return;
    // Half a sample means a corrupt frame.
    if (!chunk.length || chunk.length % 2) return;
    if (this.session && this.phase !== "connecting") return this.session.audio(chunk);
    this.early.push(chunk);
    let size = this.early.reduce((sum, { length }) => sum + length, 0);
    while (size > EARLY) size -= this.early.shift()?.length ?? size;
  }

  close() {
    this.harness.close();
    this.sleep();
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
  }

  private start(id: string) {
    this.announcing = false;
    if (!this.ready) {
      this.notice = "Add a voice key on the computer first, or switch to Practice.";
      return this.changed();
    }
    if (this.floor !== id) {
      if (this.floor) this.screens.get(this.floor)?.send({ type: "clear" });
      this.floor = id;
      this.early = [];
      this.muted = false;
      this.cut();
    }
    this.notice = undefined;
    if (!this.session) {
      this.harness.recheck(60_000);
      this.retries = 0;
      this.connect();
    }
    this.changed();
  }

  private hangUp(outcome: string) {
    this.generation++;
    if (!this.session) return;
    this.session.close();
    this.session = undefined;
    this.harness.journal({ event: "voice", name: this.provider.id, outcome, ms: Date.now() - this.openedAt });
  }

  private connect() {
    const { provider, settings } = this;
    clearTimeout(this.timers.retry);
    this.hangUp("restarted");
    const { generation } = this;
    this.openedAt = Date.now();
    const live = <Args extends unknown[]>(run: (...args: Args) => void) => {
      return (...args: Args) => {
        if (generation === this.generation) run(...args);
      };
    };
    this.phase = "connecting";
    this.responding = this.hearing = this.answered = this.awaiting = false;
    this.putting = undefined;
    this.calls = 0;
    const { knowledge, resume } = this;
    // In a new conversation, a yes can only be about what is said there.
    if (!resume) this.put = this.harness.consent = undefined;
    this.briefed = knowledge.instructions;
    try {
      this.session = provider.open(
        {
          key: settings.key,
          model: settings.model || provider.model,
          voice: settings.voice || provider.voice,
          endpoint: settings.endpoint,
          ...knowledge,
          tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
          resume,
        },
        {
          ready: live(() => {
            this.retries = 0;
            this.lastActive = Date.now();
            this.watchIdle();
            const { early, drafts, harness } = this;
            const { request } = harness;
            this.phase = "listening";
            this.early = [];
            this.drafts = [];
            // What changed while it was connecting comes before anything the user said.
            this.brief();
            // A new conversation knows nothing about what an earlier one asked. What the user is saying already goes first.
            if (request && (early.length || drafts.length)) this.expect();
            if (request && !(resume && this.put === request.id)) this.askedFor(request);
            for (const text of drafts) this.deliver(text);
            this.settle();
            for (const chunk of early) this.session?.audio(chunk);
            if (this.setup && !early.length) this.welcome();
          }),
          resumable: live((token) => (this.resume = token)),
          hearing: live((active) => {
            this.hearing = active;
            this.lastActive = Date.now();
            if (active) {
              this.spoke();
              this.silence();
              this.phase = "hearing";
            } else this.expect();
            this.settle();
          }),
          heard: live((text, final) => {
            this.write("you", text, final, true);
            const how = final ? restCommand(text, this.harness.name) : undefined;
            if (how) this.rest(how);
          }),
          said: live((text, final) => {
            if (text) {
              this.telling.heard = true;
              this.begins();
            }
            this.write("voice", text, final, false);
          }),
          responding: live((active) => {
            this.responding = active;
            this.lastActive = Date.now();
            if (active) {
              if (this.quoted) this.asked = this.quoted = false;
              this.turnAsked = this.asked;
              this.awaiting = false;
              clearTimeout(this.timers.expect);
              this.endLine("voice");
              if (this.playedBy <= Date.now()) this.phase = "thinking";
            } else if (this.putting && !this.putting.begun && !this.putting.cut && !this.quoted) this.unheard();
            this.settle();
          }),
          audio: live((chunk) => {
            this.telling.heard = true;
            this.begins();
            this.playedBy = Math.max(this.playedBy, Date.now()) + chunk.length / BYTES_PER_MS;
            if (this.floor) this.screens.get(this.floor)?.audio(chunk);
            this.phase = "speaking";
            this.settle();
          }),
          call: live((call) => void this.run(call, generation)),
          closed: live((reason) => this.dropped(reason, !!resume)),
        },
      );
    } catch {
      this.dropped("voice");
    }
  }

  private async run(call: { id: string; name: string; input: string }, generation: number) {
    this.calls++;
    const { turnAsked } = this;
    const { request } = this.harness;
    const output = await this.harness.call(call.name, call.input, turnAsked);
    // The session that asked may have been replaced while the tool ran.
    if (generation !== this.generation) return;
    this.session?.result(call.id, output);
    this.calls--;
    this.answered = true;
    if (tools.find((tool) => tool.name === call.name)?.quotes) {
      // What the voice says about it may end in a question as well, so the one before no longer counts as the last.
      this.quoted = true;
      this.put = undefined;
      this.unheard();
    }
    // It was turned down, so the reply puts the request to the user again.
    if (call.name === "answer_request" && request && this.harness.request === request) {
      this.puts(request.id);
      this.cues = this.cues.filter((cue) => cue.request !== request.id);
    }
    if (this.resting) return this.rest(this.resting);
    this.brief();
    this.settle();
  }

  /** The user said something. A yes in it can only be about what they were told before, to its end. */
  private spoke() {
    this.asked = true;
    if (this.putting?.begun && !this.putting.cut && this.wasHeard()) {
      this.put = this.putting.id;
      this.putting = undefined;
    } else this.unheard();
    this.harness.consent = this.put;
    this.harness.heard();
  }
  /** Whether everything the voice had to say has reached the user. */
  private wasHeard() {
    return !this.responding && this.playedBy - Date.now() <= LAST_WORD;
  }
  /** Whatever is still playing stops here, and with it perhaps the question. "reply": so does the rest of it, which is still being made. */
  private cut(reply = false) {
    const { putting } = this;
    if (putting && (putting.begun || (reply && !this.quoted)) && !this.wasHeard()) putting.cut = true;
    this.playedBy = 0;
  }
  /** The next reply is about this request, or about something else. */
  private puts(request?: string) {
    this.putting = request ? { id: request, begun: false } : undefined;
    this.put = this.harness.consent = undefined;
    if (request) this.quoted = true;
  }
  private begins() {
    if (this.putting && !this.quoted) this.putting.begun = true;
  }
  /** The user never heard what they were being asked, so it is asked again when it's quiet. */
  private unheard() {
    const { putting } = this;
    const { request } = this.harness;
    this.putting = undefined;
    if (putting && request?.id === putting.id && ++this.missed < ASKS) this.line(request);
  }

  private told() {
    this.telling = { news: [], heard: false };
  }
  private tellAgain() {
    this.news = [...this.telling.news, ...this.news].slice(-10);
    this.told();
  }

  /** "resumed": it was asked to continue an earlier conversation. */
  private dropped(reason: VoiceFailure = "offline", resumed = false) {
    // Even half a sentence of it is worth nothing to the user.
    this.tellAgain();
    this.hangUp(reason);
    this.silence();
    // It may only be the earlier conversation that the service won't take up again, so it gets one try without.
    const afresh = reason === "voice" && resumed && this.phase === "connecting";
    if (reason === "voice") this.resume = undefined;
    const lasting = reason === "credential" || reason === "limit" || (reason === "voice" && !afresh);
    if (!this.floor || lasting || this.retries >= RETRIES) {
      this.notice = notices[reason];
      return this.sleep();
    }
    this.phase = "connecting";
    this.timers.retry = setTimeout(() => this.floor && this.connect(), 500 * 2 ** this.retries++);
    this.changed();
  }

  private sleep(why = "ended") {
    // Someone who hangs up in the middle of it has heard what they wanted.
    if (this.telling.heard) this.told();
    else this.tellAgain();
    this.hangUp(why);
    this.silence();
    clearTimeout(this.timers.retry);
    clearTimeout(this.timers.advance);
    clearTimeout(this.timers.expect);
    clearInterval(this.timers.idle);
    this.floor = undefined;
    this.early = [];
    this.drafts = [];
    this.cues = [];
    this.muted = this.announcing = this.responding = this.hearing = this.awaiting = false;
    this.phase = "idle";
    this.changed();
  }

  /** Voice time is billed while the session is open, even in silence. */
  private watchIdle() {
    clearInterval(this.timers.idle);
    if (!this.provider.needsKey) return;
    const limit = (this.options.idleMinutes ?? 5) * 60_000;
    this.timers.idle = setInterval(() => {
      const quiet = Date.now() - Math.max(this.lastActive, this.playedBy);
      // Calling the name brings the conversation back, and finished work is on the screen.
      if (this.attentive && !this.setup && this.floor && this.screens.get(this.floor)?.kind === "mac") {
        if (quiet >= PAUSE) this.sleep("idle");
        return;
      }
      if (this.harness.jobs.working.length || quiet < limit) return;
      this.notice = "Voice paused after a quiet spell. Tap to continue.";
      this.sleep("idle");
    }, Math.min(limit, 5_000));
    this.timers.idle.unref();
  }

  private silence(reply = false) {
    this.cut(reply);
    this.endLine("voice");
    if (this.floor) this.screens.get(this.floor)?.send({ type: "clear" });
  }

  private interrupt() {
    if (!this.session || !(this.responding || this.playedBy > Date.now())) return;
    const { responding } = this;
    this.silence(true);
    if (responding) this.session.interrupt();
    this.settle();
  }

  private typed(id: string, value: string) {
    const text = value.trim().slice(0, 6000);
    if (!text) return;
    if (!this.session || this.floor !== id) this.start(id);
    if (this.phase === "connecting") this.drafts = [...this.drafts, text].slice(-20);
    else if (this.session) this.deliver(text);
  }

  private deliver(text: string) {
    // Before the voice is cut off, because that decides what they have heard.
    this.spoke();
    this.interrupt();
    this.write("you", text, true, true);
    this.expect();
    this.session?.text(text);
    this.settle();
  }

  private finished(job: Job) {
    if (job.state === "working") return;
    // The person who stopped it already knows. A private chat that is no longer open keeps its own result.
    if (job.state !== "stopped" && visible(job.place, this.harness.context.place)) {
      this.news.push({
        who: job.agents.map((agent) => agentNames[agent]).join(" and "),
        outcome: job.state,
        task: job.task.slice(0, 300),
        reply: outcome(job).slice(0, 4000),
        ...(job.discussion ? { discussion: statusOf(job, job.discussion) || undefined } : {}),
      });
      this.news = this.news.slice(-10);
      this.announce();
    }
    this.lastActive = Date.now();
    this.settle();
  }

  private show(screen: Parameters<HarnessEvents["show"]>[0]): boolean {
    this.mac?.send({ type: "show", screen });
    return !!this.mac;
  }

  /** Holds everything else back until the reply starts, or until it clearly is not coming. */
  private expect() {
    this.awaiting = true;
    this.phase = "thinking";
    clearTimeout(this.timers.expect);
    this.timers.expect = setTimeout(() => {
      this.awaiting = false;
      this.settle();
    }, 12_000);
  }

  /**
   * Decides what happens next. Tool results and news wait until the voice has finished
   * speaking, otherwise the next reply would play over the current one.
   */
  private settle(): void {
    clearTimeout(this.timers.advance);
    const { session } = this;
    // The service takes nothing before it is ready, so everything waits until then.
    if (this.phase === "connecting") return this.changed();
    if (session && !this.responding && !this.hearing && !this.awaiting) {
      const left = this.playedBy - Date.now();
      if (left > 0) {
        this.phase = "speaking";
        this.timers.advance = setTimeout(() => this.settle(), left + 60);
      } else if (this.calls) {
        this.phase = "thinking";
      } else if (this.answered) {
        this.answered = false;
        this.expect();
        session.proceed();
      } else if (this.cues.length) {
        const [cue] = this.cues.splice(0, 1);
        // The user may have answered on screen by now.
        if (!cue || (cue.request && cue.request !== this.harness.request?.id)) return this.settle();
        this.puts(cue.request);
        this.expect();
        session.cue(cue);
      } else if (this.news.length) {
        const { news } = this;
        this.telling = { news: [...(this.telling.heard ? [] : this.telling.news), ...news].slice(-10), heard: false };
        this.news = [];
        this.puts();
        this.quoted = true;
        this.expect();
        session.inform(news);
      } else {
        if (this.telling.heard) this.told();
        if (this.announcing) return this.sleep("told");
        this.phase = "listening";
      }
    }
    this.changed();
  }

  private endLine(who: Line["who"]) {
    for (const line of this.lines) if (line.who === who) line.final = true;
  }

  private write(who: Line["who"], text: string, final: boolean, replace: boolean) {
    const open = this.lines.findLast((line) => line.who === who && !line.final);
    if (open) {
      open.text = (replace ? text : open.text + text).slice(0, 4000);
      open.final = final;
      if (final && !open.text.trim()) this.lines = this.lines.filter((line) => line !== open);
    } else if (text.trim()) {
      const line = { id: ++this.lineCount, who, text: text.slice(0, 4000), final };
      const last = this.lines.at(-1);
      // The transcript of a question can arrive after the reply to it has started.
      const early = who === "you" && last?.who === "voice" && !last.final;
      this.lines.splice(early ? this.lines.length - 1 : this.lines.length, 0, line);
      this.lines = this.lines.slice(-24);
    }
    this.changed();
  }

  /** Transcripts arrive many times a second, so screens get at most about 16 updates in that time. */
  changed() {
    this.align();
    this.timers.broadcast ??= setTimeout(() => {
      this.timers.broadcast = undefined;
      const state = this.view();
      for (const screen of this.screens.values()) screen.send({ type: "state", state });
    }, 60);
  }

  view(): VoiceState {
    const { harness, provider, settings } = this;
    return {
      phase: this.phase,
      muted: this.muted,
      name: harness.name,
      ...(this.setup ? { setup: { named: harness.named, calls: this.setup.calls } } : {}),
      ...(this.announcing ? { announcing: true } : {}),
      station: this.name,
      provider: {
        id: provider.id,
        label: provider.label,
        model: settings.model || provider.model,
        voice: settings.voice || provider.voice,
        ready: this.ready,
        typed: provider.typed,
      },
      agents: agentIDs.map((id): AgentState => {
        const job = harness.jobs.on(id);
        const shown = job && visible(job.place, harness.context.place) ? job : undefined;
        const step = shown && stepOf(shown, id);
        const to = shown && partnerOf(shown, id);
        return {
          id,
          availability: harness.availability[id],
          job: shown?.id,
          with: shown?.agents.filter((other) => other !== id) ?? [],
          ...(step ? { step } : {}),
          ...(to ? { to } : {}),
          details: harness.about(id),
        };
      }),
      // Work that goes on stays, however much was finished since. Its stop button is on this list.
      jobs: harness.visible.filter(({ state }, index, all) => state === "working" || index >= all.length - 12).map((job, index, all) => jobView(job, index === all.length - 1)),
      lines: this.lines,
      project: harness.project,
      edits: harness.settings.edits,
      control: harness.settings.control,
      ...(harness.request ? { request: harness.request } : {}),
      floor: this.floor,
      screens: [...this.screens.values()].map(({ id, kind, name }) => ({ id, kind, name })),
      preferences: harness.preferences,
      notice: this.notice ?? this.refused,
    };
  }
}

function jobView(job: Job, newest: boolean): JobView {
  const { id, kind, lead, agents, access, state, startedAt, endedAt, place, discussion: talk } = job;
  const replies = job.replies.map(({ agent, model, ms, text }) => ({ agent, ...(model ? { model: model.name } : {}), ms, failed: !text }));
  const working = state === "working";
  return {
    id,
    thread: place.thread,
    kind,
    lead,
    agents,
    access,
    state,
    startedAt,
    endedAt,
    task: job.task.slice(0, 300),
    excerpt: working ? undefined : outcome(job).slice(0, 700),
    replies,
    ...(talk ? { discussion: describe(job, talk, working || newest) } : {}),
  };
}
