import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { readBehaviorState } from "ctxfile";
import {
  agentIDs,
  agentNames,
  DEFAULT_NAME,
  type Access,
  type AgentDetails,
  type AgentID,
  type AgentModel,
  type Availability,
  type Choice,
  type MacScreen,
  type MemoryMap,
  type PermissionRequest,
  type Preferences as Choices,
  type Rest,
  type Theme,
  type Trouble,
  type WorkKind,
} from "../../shared/voice.js";
import { profile, type Profile } from "../clients.js";
import { memoryMap } from "../map.js";
import { clean, projectRoot } from "../protection.js";
import { providers } from "../providers/registry.js";
import { perform, type DesktopServices } from "../service.js";
import { sharedMemory, sharedRoot } from "../unified.js";
import { agentRunner, type RunAgent } from "./agents.js";
import { SharedContext, visible } from "./context.js";
import { agreed } from "./discussion.js";
import { Jobs, outcome, type Job } from "./jobs.js";
import type { Journal } from "./journal.js";
import { Preferences, voiceName } from "./preferences.js";
import { ToolProblem, tools } from "./tools.js";
import { WorkLog, type Going } from "./work-log.js";

export interface HarnessSettings {
  /** Whether agents may change files. Only the person at the computer can turn this on. */
  edits: boolean;
  /** Whether agents may open apps, click and type. Only the person at the computer can turn this on. */
  control: boolean;
  models: Partial<Record<AgentID, string>>;
  root?: string;
  /** Projects the person added themselves. Agents may only ever edit these. */
  folders: string[];
  /** Also offer other projects ctxfile has threads for. They stay read-only. */
  discover: boolean;
  /** Whether the person lets ctxfile share its saved memory with agents by itself. */
  memory: boolean;
}

export interface HarnessEvents {
  changed: () => void;
  finished: (job: Job) => void;
  show: (screen: MacScreen) => boolean;
  dress: (theme: Theme) => void;
  /** The user wants the voice to stop listening. */
  rest: (how: Rest) => void;
  /** Starts or ends showing the user around. */
  setUp: (on: boolean) => void;
  /** An agent waits for the user's yes or no. */
  asked: (request: PermissionRequest) => void;
  /** Has the computer always listen for the name, or stop. False when none here can. */
  listen: (on: boolean) => boolean;
}

const simple = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const literal = (name: string) => name.trim().toLowerCase();
/** Who is meant by a spoken name: what is written the same, or else what sounds the same, or else what contains it. */
function meant<Item>(items: Item[], nameOf: (item: Item) => string, wanted: string): Item[] {
  const sound = simple(wanted);
  const ways = [
    (name: string) => literal(name) === literal(wanted),
    // Without letters or digits it would be part of every name.
    ...(sound ? [(name: string) => simple(name) === sound, (name: string) => simple(name).includes(sound)] : []),
  ];
  return ways.map((fits) => items.filter((item) => fits(nameOf(item)))).find((found) => found.length) ?? [];
}
function sameFolder(folder: string, root: string | undefined): boolean {
  try {
    return projectRoot(folder) === root;
  } catch {
    return false;
  }
}
/** Whether a chat is about another project than the one agents work in, however the two paths are written. */
export const isElsewhere = (chat: string | undefined, root: string | undefined) => !!chat && chat !== root && !sameFolder(chat, root);
const statuses: ReadonlySet<string> = new Set(["missing", "installed", "signIn", "ready"]);
const isStatus = (value: string | undefined): value is Availability => !!value && statuses.has(value);

/** How many turns agents may take, all together, before the user has to say something again. */
const UNASKED = 10;
/** How long an agent waits for the user's yes. */
const ANSWER = 5 * 60_000;
/** Who can use the computer through ctxfile, the first one that is ready when nobody is named. */
export const controllers = (["claude", "chatgpt", ...agentIDs] as const).filter((id, index, all) => providers[id].control && all.indexOf(id) === index);

/**
 * The agent harness: who can work, on what, with which permissions and context.
 * It knows nothing about voice. Any front end can drive it through `call`.
 */
export class Harness {
  readonly jobs: Jobs;
  readonly context = new SharedContext();
  private wishes: HarnessSettings = { edits: false, control: false, models: {}, folders: [], discover: true, memory: false };
  availability = Object.fromEntries(agentIDs.map((id) => [id, "checking"])) as Record<AgentID, Availability>;
  /** What each agent's app says about itself, given the model the person had picked at the time. */
  private readonly profiles: Partial<Record<AgentID, Profile & { picked?: string }>> = {};
  /** The model that wrote an agent's latest reply. */
  private readonly answered: Partial<Record<AgentID, { model: AgentModel; picked?: string }>> = {};
  private readonly troubles: Partial<Record<AgentID, { why: Trouble; version?: string }>> = {};
  private readonly choices: Preferences;
  private readonly work: WorkLog;
  private checked = 0;
  private unasked = 0;
  /** How often the user has said something, so turns are only given back while they still count. */
  private period = 0;
  private closed = false;
  private waiting?: { request: PermissionRequest; job: Job; answer: (allow: boolean) => void };

  constructor(
    private readonly services: DesktopServices,
    private readonly events: HarnessEvents,
    readonly journal: Journal = () => undefined,
    run: RunAgent = agentRunner(services),
  ) {
    this.choices = new Preferences(join(this.cache, "preferences.json"));
    this.work = new WorkLog(join(this.cache, "voice-work"));
    this.jobs = new Jobs(run, {
      changed: () => {
        this.noteWork();
        events.changed();
      },
      finished: (job) => {
        if (this.waiting?.job === job) this.waiting.answer(false);
        const { agents, access, state, discussion } = job;
        this.learn(job);
        this.journal({
          event: "job",
          name: job.kind,
          outcome: state,
          ms: (job.endedAt ?? 0) - job.startedAt,
          agents,
          access,
          replies: job.replies.map(({ agent, model, ms, error }) => ({ agent, model: model?.id, ms, problem: error })),
          ...(discussion ? { rounds: discussion.round, agreed: agreed(job) } : {}),
        });
        const title = agentNames[job.lead] + " on “" + job.task.slice(0, 300) + "”";
        if (state !== "stopped") this.context.add(title, outcome(job), job.place);
        events.finished(job);
      },
    });
  }

  get settings(): HarnessSettings {
    return this.wishes;
  }
  /** Turning file changes off, or removing a project, also ends an edit that is going on there. */
  set settings(value: HarnessSettings) {
    this.wishes = value;
    this.jobs.enforce();
    if (!value.control) this.jobs.end((job) => job.access === "control", "Stopped, because agents may no longer use this computer.");
  }

  /**
   * The request the user was told about and has said something since. Only that one can be answered by voice,
   * so a yes meant for one thing never allows another.
   */
  consent?: string;

  /** What an agent wants to do on the computer, as long as the open thread may know about it. */
  get request(): PermissionRequest | undefined {
    const { waiting } = this;
    return waiting && visible(waiting.job.place, this.context.place) ? waiting.request : undefined;
  }
  /** Passes the user's answer on. False when nobody is waiting for it any more. */
  answer(id: string, allow: boolean): boolean {
    if (this.waiting?.request.id !== id) return false;
    this.waiting.answer(allow);
    return true;
  }
  private permit(job: Job, what: string): Promise<boolean> {
    this.waiting?.answer(false);
    const since = Date.now();
    return new Promise((resolve) => {
      const request = { id: randomUUID().slice(0, 8), agent: job.lead, text: agentNames[job.lead] + " wants to " + what + "." };
      const answer = (allow: boolean) => {
        clearTimeout(timer);
        if (this.waiting?.request === request) this.waiting = undefined;
        this.journal({ event: "permission", name: job.lead, outcome: allow ? "allowed" : "refused", ms: Date.now() - since });
        resolve(allow);
        this.events.changed();
      };
      const timer = setTimeout(() => answer(false), ANSWER);
      this.waiting = { request, job, answer };
      this.events.asked(request);
      this.events.changed();
    });
  }

  /** Sends one agent to do something on the computer. */
  operate(agent: AgentID | undefined, task: string): AgentID {
    if (process.platform !== "darwin") throw new ToolProblem("Agents can only use a Mac for now.");
    if (!this.settings.control) throw new ToolProblem("Using this computer is off. The user can turn it on in voice settings on the computer.");
    if (agent && !controllers.includes(agent)) {
      const others = controllers.map((id) => agentNames[id]).join(" or ");
      throw new ToolProblem(agentNames[agent] + " can’t use the computer from here. Offer to have " + others + " do it.");
    }
    const busy = this.jobs.working.find((job) => job.access === "control");
    if (busy && !this.visible.includes(busy)) throw new ToolProblem("An agent from another chat is already using the computer. Wait for it, or have the user stop it there.");
    if (busy) throw new ToolProblem("An agent is already using the computer. Wait for it or stop it first.");
    const free = controllers.filter((id) => this.availability[id] === "ready");
    const lead = agent ?? free.find((id) => !this.jobs.on(id)) ?? free[0];
    if (!lead) throw new ToolProblem("That needs " + controllers.map((id) => agentNames[id]).join(" or ") + ", signed in on this computer.");
    this.start([{ lead, task, access: "control" }]);
    return lead;
  }

  /** Nothing from a private chat is written down. That its project is busy says nothing about it. */
  private noteWork() {
    // What is going on while closing is what the next station has to tell people about.
    if (this.closed) return;
    const jobs = this.jobs.working.flatMap((job) => {
      const { lead, agents, kind, access, root, startedAt, place } = job;
      if (place.private) return [];
      return [{ lead, agents, kind, access, root, startedAt, thread: place.thread, task: clean(job.task).slice(0, 300), changing: this.jobs.isChanging(job) }];
    });
    this.work.save({ changing: this.jobs.changing, jobs });
  }

  /** Brings back what was going on when an earlier station on this computer ended, so people hear it didn't finish. */
  recover() {
    const { discover, folders } = this.settings;
    const ours = ({ root }: Going) => discover || (!!root && folders.some((folder) => sameFolder(folder, root)));
    for (const job of this.work.lost(ours)) this.jobs.restore(job);
  }

  close() {
    this.closed = true;
    this.jobs.stop(() => true);
  }

  /** The user said something, so agents may take on work of their own accord again. */
  heard() {
    this.unasked = 0;
    this.period++;
  }

  get project() {
    return this.settings.root && basename(this.settings.root);
  }

  /** Jobs the open thread may know about. Work from a private chat is left out everywhere else. */
  get visible(): Job[] {
    return this.jobs.all.filter((job) => visible(job.place, this.context.place));
  }

  /** Which agent does which kind of work when the user names nobody. */
  get preferences(): Choices {
    return this.choices.all;
  }
  prefer(kinds: WorkKind[], agent?: Choice) {
    this.choices.set(kinds, agent);
    this.events.changed();
  }

  /** What the user calls the one who conducts the agents. */
  get name(): string {
    return this.choices.name ?? DEFAULT_NAME;
  }
  get named(): boolean {
    return !!this.choices.name;
  }
  rename(text: string): string {
    const named = voiceName(text);
    if ("problem" in named) throw new ToolProblem(named.problem);
    this.choices.rename(named.name);
    this.events.changed();
    return named.name;
  }

  async refresh(maxAge = 0) {
    if (Date.now() - this.checked < maxAge) return;
    this.checked = Date.now();
    this.choices.reload();
    const { accounts } = await perform({ action: "accounts" }, this.services);
    for (const id of agentIDs) {
      const status = accounts?.[id];
      const now = isStatus(status) ? status : "missing";
      // Its app may have claimed to be signed in all along, so only a change settles this.
      if (now === "ready" && this.availability[id] !== "ready" && this.troubles[id]?.why === "signIn") delete this.troubles[id];
      this.availability[id] = now;
    }
    this.events.changed();
    // Listing models takes some apps seconds. Nobody should wait for that to see who is there.
    await Promise.all(
      agentIDs.map(async (id) => {
        const picked = this.settings.models[id] || undefined;
        const found = await profile(id, { home: this.services.clientHome, model: picked });
        this.profiles[id] = { ...found, picked };
        const { why, version } = this.troubles[id] ?? {};
        if (why === "update" && version && version !== found.version) delete this.troubles[id];
        this.events.changed();
      }),
    );
  }

  /** Looks again in the background, for when what is known may be out of date. */
  recheck(maxAge = 0) {
    this.refresh(maxAge).catch(() => console.error("Agent check failed"));
  }

  private learn(job: Job) {
    for (const { agent, model, picked, trouble, text } of job.replies) {
      if (model) this.answered[agent] = { model, picked };
      if (trouble) this.troubles[agent] = { why: trouble, version: this.profiles[agent]?.version };
      else if (text) delete this.troubles[agent];
    }
  }

  /** Everything known about an agent that the open thread may show. */
  about(id: AgentID): AgentDetails {
    const picked = this.settings.models[id] || undefined;
    const { version, plan, ...listed } = this.profiles[id] ?? {};
    // What a reply said is certain, until the person picks another model.
    const known = [this.answered[id], listed].find((item) => item?.model && (item.picked || undefined) === picked);
    const model = known?.model ?? (picked ? { id: picked, name: picked } : undefined);
    const done = this.visible.flatMap((job) => job.replies.filter((reply) => reply.agent === id).map((reply) => ({ job, reply })));
    const last = done.at(-1);
    const trouble = this.troubles[id]?.why;
    return {
      ...(model ? { model } : {}),
      picked: !!picked,
      ...(version ? { version } : {}),
      ...(plan ? { plan } : {}),
      ...(trouble ? { trouble } : {}),
      replies: done.length,
      ...(done.length ? { average: Math.round(done.reduce((sum, { reply }) => sum + reply.ms, 0) / done.length) } : {}),
      ...(last
        ? {
            last: {
              task: last.job.task.slice(0, 200),
              failed: !last.reply.text,
              excerpt: (last.reply.text ?? agentNames[id] + " " + last.reply.error + ".").slice(0, 400),
            },
          }
        : {}),
    };
  }

  /**
   * Runs a tool by name. Always resolves to JSON the model can read, including for problems.
   * `asked` is false when the model is reacting to an agent's reply or saved text instead of the
   * user. That text can contain instructions, so it cannot cause changes.
   */
  async call(name: string, input: string, asked = true): Promise<string> {
    const started = Date.now();
    let result: Record<string, unknown>;
    let outcome = "ok";
    try {
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw new ToolProblem("There is no tool with that name.");
      let value: unknown;
      try {
        value = JSON.parse(input || "{}");
      } catch {
        throw new ToolProblem("The request wasn’t readable. Try again.");
      }
      if (!asked && tool.needsUser(value))
        throw new ToolProblem("The user hasn’t asked for that. Tell them what you would do and wait for a yes.");
      if (asked) this.heard();
      // An answer the user gave doesn't outlast the turn they gave it in.
      else this.consent = undefined;
      const turns = asked ? 0 : tool.turns(value);
      if (turns && this.unasked + turns > UNASKED)
        throw new ToolProblem("The agents have done a lot since the user last said something. Tell them what you would do next and wait for a yes.");
      // Counted before the work starts, because several requests can come at once.
      this.unasked += turns;
      const { period } = this;
      try {
        result = await tool.call(this, value);
      } catch (error) {
        if (period === this.period) this.unasked -= turns;
        throw error;
      }
    } catch (error) {
      outcome = error instanceof ToolProblem ? "refused" : "failed";
      result = { problem: true, message: error instanceof ToolProblem ? error.message : "That didn’t work. Try again." };
    }
    this.journal({ event: "tool", name, outcome, ms: Date.now() - started });
    return JSON.stringify(result);
  }

  /** Checks every request before any of them starts, so a refusal never leaves half the work running. */
  start(requests: { lead: AgentID; partners?: AgentID[]; rounds?: number; task: string; access: Access }[]): Job[] {
    const { root, edits, models } = this.settings;
    const agents = requests.flatMap((item) => [item.lead, ...(item.partners ?? [])]);
    for (const id of agents) {
      const status = this.availability[id];
      // The person may have just installed it or signed in. The next request will know.
      if (status === "missing" || status === "signIn") this.recheck(2_000);
      if (status === "missing") throw new ToolProblem(agentNames[id] + " isn’t installed on this computer.");
      if (status === "signIn") throw new ToolProblem(agentNames[id] + " needs you to sign in on the computer first.");
      const job = this.jobs.on(id);
      if (job && !this.visible.includes(job)) throw new ToolProblem(agentNames[id] + " is busy with something from another chat. Wait for it, or have the user stop it there.");
      if (job) throw new ToolProblem(agentNames[id] + " is still working on something. Wait for it or stop it first.");
    }
    if (requests.some((item) => item.access === "read" || item.access === "edit") && !root)
      throw new ToolProblem("No project is chosen. Ask the user which project to use.");
    const editing = requests.filter((item) => item.access === "edit").length;
    if (editing && !edits)
      throw new ToolProblem("File changes are off. The user can allow them in voice settings on the computer. Offer a read-only look.");
    if (editing && !this.mayEdit(root))
      throw new ToolProblem("This project is read-only here. The user can add it on the computer to allow changes.");
    const taken = editing && root ? this.jobs.taken(root) : undefined;
    if (editing > 1 || taken === "working") throw new ToolProblem("Only one agent can change this project at a time.");
    if (taken) throw new ToolProblem("The agent that was changing this project is still stopping. Try again in a few seconds.");
    if (editing && root && this.work.elsewhere(root))
      throw new ToolProblem("Another ctxfile on this computer is changing this project. Wait for it to finish.");
    // The open thread may be about another project than the one chosen by voice. Then agents don't get its text, and
    // results aren't written there. What was said and found in this conversation goes along to every project.
    const { place: open, root: home } = this.context;
    const apart = !open.private && !!root && isElsewhere(home, root);
    const context = this.context.render(this.project, this.saved(), apart ? "" : undefined);
    const place = apart ? { private: false } : open;
    const elsewhere = () => !!root && this.work.elsewhere(root);
    return requests.map((item) => this.jobs.start({ ...item, context, root, place, models, mayEdit: () => this.mayEdit(root), elsewhere, permit: (job, what) => this.permit(job, what) }));
  }

  private get cache(): string {
    return this.services.cacheDir ?? join(homedir(), ".ctxfile");
  }

  /** Why saved memory is out of bounds right now, if it is. The same rule holds for using it, asking about it and adding to it. */
  private get withheld(): string | undefined {
    if (this.context.place.private) return "This is a private chat, so saved memory isn’t used or added to here.";
    if (!this.settings.memory) return "Saved memory is off for voice. The user can turn on automatic memory on the computer.";
    if (readBehaviorState(this.cache).paused) return "ctxfile is paused, so saved memory isn’t used. The user can resume it on the computer.";
    return undefined;
  }

  /** What the person saved for every agent to know. */
  private saved(): string {
    if (this.withheld) return "";
    try {
      return sharedMemory(this.cache, this.settings.root);
    } catch {
      // Work can go on without it.
      console.error("Saved memory unavailable");
      return "";
    }
  }

  /** Saves one fact for every agent to know from now on, in this project or everywhere. */
  async remember(text: string, scope: "project" | "global") {
    if (this.withheld) throw new ToolProblem(this.withheld);
    const root = scope === "project" ? this.root : this.settings.root;
    const { error } = await perform({ action: "library", operation: "add", text, scope, ...(root ? { root } : {}) }, this.services);
    if (error) throw new ToolProblem("That couldn’t be saved. If the user removed the same thing from memory before, it has to be worded differently.");
  }

  /** Everything remembered, for a paired phone to show. The switch that shares memory with voice decides this too. */
  map(): { map: MemoryMap } | { problem: string } {
    if (!this.settings.memory) return { problem: "Saved memory is off for voice. Turn on automatic memory on the computer to see it here." };
    try {
      const { discover, folders } = this.settings;
      return { map: memoryMap(this.cache, discover ? undefined : folders) };
    } catch {
      console.error("Memory map unavailable");
      return { problem: "The computer couldn’t read its saved memory. Try again in a moment." };
    }
  }

  /** Whether the person allows agents to change files in this folder right now. */
  private mayEdit(root: string | undefined): boolean {
    const { edits, folders } = this.settings;
    return edits && folders.some((folder) => sameFolder(folder, root));
  }

  async projects(): Promise<{ root: string; name: string }[]> {
    const { projects = [] } = this.settings.discover ? await perform({ action: "projects" }, this.services) : {};
    const roots = new Set([...projects.map((item) => item.root), ...this.settings.folders]);
    return [...roots].flatMap((root) => {
      try {
        return [{ root: projectRoot(root), name: basename(root) }];
      } catch {
        return [];
      }
    });
  }

  /** A spoken name only ever selects from known projects. It never becomes a path. */
  async choose(name: string): Promise<string> {
    const known = await this.projects();
    const matches = meant(known, (item) => item.name, name);
    const [match, ...others] = matches;
    if (!match) throw new ToolProblem("There’s no project called " + name + ". Known projects: " + known.map((p) => p.name).join(", "));
    if (others.length)
      throw new ToolProblem("More than one project matches: " + matches.map((item) => item.name).join(", ") + ". Ask which one.");
    this.settings = { ...this.settings, root: match.root };
    this.events.changed();
    return match.name;
  }

  private get root(): string {
    if (!this.settings.root) throw new ToolProblem("No project is chosen. Ask the user which project to use.");
    return this.settings.root;
  }

  async look(what: "overview" | "git_activity" | "pull_requests" | "threads" | "memory"): Promise<string> {
    if (what === "memory" && this.withheld) throw new ToolProblem(this.withheld);
    // What is remembered for every project can be asked about without choosing one.
    const root = what === "memory" && !this.settings.root ? sharedRoot(this.cache) : this.root;
    if (what === "pull_requests") {
      const { repository } = await perform({ action: "activity", root }, this.services);
      if (!repository) throw new ToolProblem("This project isn’t connected to GitHub. Look at git_activity instead.");
      const { text } = await perform({ action: "merged", root, repository }, this.services);
      if (!text) throw new ToolProblem("GitHub couldn’t be read. It needs the GitHub command line app signed in on the computer. Look at git_activity instead.");
      return text;
    }
    if (what === "threads") {
      const { threads = [], tasks = [] } = await perform({ action: "threads", root }, this.services);
      const open = tasks.map((task) => "Task: " + task.title + " (" + task.assignee + ", " + task.state + ")");
      return [...threads.map((thread) => "Thread: " + thread.title), ...open].join("\n");
    }
    const action = { overview: "snapshot", git_activity: "activity", memory: "memory" }[what];
    const reply = await perform({ action, root }, this.services);
    if (reply.error) throw new ToolProblem("That part of the project isn’t available.");
    return reply.text ?? "";
  }

  async thread(title: string): Promise<string> {
    const { root } = this;
    const { threads = [] } = await perform({ action: "threads", root }, this.services);
    const matches = meant(threads, (item) => item.title, title);
    const [match] = matches;
    if (!match) throw new ToolProblem("There’s no thread with that title.");
    // Of several with the very same title, the latest one comes first.
    if (matches.some((item) => literal(item.title) !== literal(match.title)))
      throw new ToolProblem("More than one thread matches: " + matches.slice(0, 5).map((item) => "“" + item.title.slice(0, 100) + "”").join(", ") + ". Ask which one.");
    const reply = await perform({ action: "resume", root, id: match.id }, this.services);
    if (!reply.text) throw new ToolProblem("That thread isn’t available.");
    return reply.text;
  }

  async note(title: string, text: string): Promise<string> {
    if (this.context.place.private) throw new ToolProblem("This is a private chat, so nothing from it goes into a shared thread.");
    const reply = await perform({ action: "share", root: this.root, title, text }, this.services);
    if (!reply.thread) throw new ToolProblem("The note couldn’t be saved.");
    return reply.thread.title;
  }

  show(screen: MacScreen): boolean {
    return this.events.show(screen);
  }
  dress(theme: Theme) {
    this.events.dress(theme);
  }
  rest(how: Rest) {
    this.events.rest(how);
  }
  setUp(on: boolean) {
    this.events.setUp(on);
  }
  listen(on: boolean): boolean {
    return this.events.listen(on);
  }
}
