import { agentNames, type Access, type AgentID, type AgentModel, type JobState, type JobView, type Trouble } from "../../shared/voice.js";
import { overlap } from "../protection.js";
import type { AgentResult, RunAgent } from "./agents.js";
import type { Place } from "./context.js";
import { answerTask, goesOn, present, replyTask, transcript, verdict, viewTask, type Discussion } from "./discussion.js";
import type { Going } from "./work-log.js";

export interface Reply {
  agent: AgentID;
  text?: string;
  error?: string;
  trouble?: Trouble;
  model?: AgentModel;
  /** The model the person had picked when the work began. */
  picked?: string;
  ms: number;
  /** The round of the discussion it belongs to. Missing from a final answer and from work done alone. */
  round?: number;
  /** Whether the agent was satisfied after reading the others, and otherwise what was still open. */
  agrees?: boolean;
  open?: string;
}
export interface Job extends Omit<JobView, "excerpt" | "replies" | "discussion"> {
  replies: Reply[];
  discussion?: Discussion;
  /** Agents working at this moment, with their latest visible step. */
  active: Map<AgentID, string | undefined>;
  root?: string;
  place: Place;
  /** Why it ended early, when that wasn't an agent's doing. */
  why?: string;
}
export interface JobRequest {
  lead: AgentID;
  partners?: AgentID[];
  /** How often the lead and its partners answer each other at most. */
  rounds?: number;
  task: string;
  access: Access;
  context: string;
  root?: string;
  place: Place;
  models: Partial<Record<AgentID, string>>;
  /** Asked again right before files change. A discussion takes minutes, and the person may have turned changes off by then. */
  mayEdit: () => boolean;
  /** Whether another ctxfile on this computer is changing the same files. Also asked again by then. */
  elsewhere?: () => boolean;
  /** Asks the user for one step on their computer. */
  permit?: (job: Job, what: string) => Promise<boolean>;
}

/** The final word on a job: the lead's reply, or why there is none. */
export function outcome(job: Job): string {
  if (job.state === "working") return "Still working on it. An update comes by itself when it finishes.";
  if (job.why) return job.why;
  const reply = job.replies.findLast((item) => item.agent === job.lead);
  if (job.state === "stopped") return "Stopped before finishing.";
  if (reply?.text) return reply.text;
  const others = job.replies.some(({ agent, text }) => text && agent !== job.lead);
  return agentNames[job.lead] + " " + (reply?.error ?? "couldn’t finish") + "." + (others ? " What the others said can still be read." : "");
}

/** How much longer agents get to finish a round once the user wants the answer and there is something to go on. */
const PATIENCE = 20_000;
const partly = " Some files may already have changed.";

/** Runs agents in the background so the conversation never waits for them. */
export class Jobs {
  readonly all: Job[] = [];
  private readonly stops = new Map<string, AbortController>();
  /** Edits whose agent may still be running. A stopped job is over before its agent has quite ended. */
  private readonly writing = new Map<Job, { root: string; since: number; allowed: () => boolean }>();
  /** Called whenever a round that is going on may have to be cut short. */
  private readonly rounds = new Map<Job, () => void>();
  private count = 0;

  constructor(
    private readonly run: RunAgent,
    private readonly events: { changed: () => void; finished: (job: Job) => void },
    private readonly keep = 40,
  ) {}

  get working() {
    return this.all.filter((job) => job.state === "working");
  }
  on(agent: AgentID) {
    return this.working.find((job) => job.agents.includes(agent));
  }
  find(id: string) {
    return this.all.find((job) => job.id === id);
  }
  get changing() {
    return [...this.writing.values()].map(({ root, since }) => ({ root, since }));
  }
  isChanging(job: Job) {
    return this.writing.has(job);
  }

  /** Why nobody else may change files in this folder now, if so. "ending" passes within seconds. */
  taken(root: string): "working" | "ending" | undefined {
    if (this.working.some((job) => job.access === "edit" && job.root && overlap(job.root, root))) return "working";
    return this.changing.some((item) => overlap(item.root, root)) ? "ending" : undefined;
  }

  /** Ends edits the person no longer allows. Everything else goes on. */
  enforce() {
    for (const [job, { allowed }] of this.writing) {
      if (!allowed()) this.end((item) => item === job, "Stopped, because changes to this project are no longer allowed." + partly);
    }
  }

  /** Ends work the person no longer allows, and says why. */
  end(match: (job: Job) => boolean, why: string) {
    for (const job of this.working.filter(match)) {
      job.why = why;
      this.stops.get(job.id)?.abort();
      this.settle(job, "failed");
    }
  }

  /** Takes in work an earlier station couldn't finish, so people hear about it like any other result. */
  restore({ changing, thread, ...known }: Going) {
    const job: Job = {
      ...known,
      id: "job-" + ++this.count,
      state: "working",
      replies: [],
      active: new Map(),
      place: { thread, private: false },
      why: "This was cut off when ctxfile closed." + (changing ? partly : ""),
    };
    this.all.push(job);
    this.settle(job, "failed");
  }

  start(request: JobRequest): Job {
    const partners = [...new Set(request.partners ?? [])].filter((agent) => agent !== request.lead);
    const { lead, task, access, root, place } = request;
    const job: Job = {
      id: "job-" + ++this.count,
      kind: partners.length ? "team" : "solo",
      agents: [lead, ...partners],
      state: "working",
      startedAt: Date.now(),
      replies: [],
      active: new Map(),
      lead,
      task,
      access,
      root,
      place,
      ...(partners.length ? { discussion: { stage: "opening", round: 0, most: request.rounds ?? 0, remarks: [], finishing: false } } : {}),
    };
    const stop = new AbortController();
    this.stops.set(job.id, stop);
    this.all.push(job);
    // Keep running jobs no matter how old they are.
    while (this.all.length > this.keep) {
      const old = this.all.findIndex((item) => item.state !== "working");
      if (old < 0) break;
      this.all.splice(old, 1);
    }
    void this.perform(job, request, stop.signal);
    this.events.changed();
    return job;
  }

  stop(match: (job: Job) => boolean): Job[] {
    const stopped = this.working.filter(match);
    for (const job of stopped) {
      // Settling forgets the controller, so the agent has to be told first.
      this.stops.get(job.id)?.abort();
      this.settle(job, "stopped");
    }
    return stopped;
  }

  /** Takes something the user said into a discussion. False when there is none, or its final answer is already being written. */
  steer(job: Job, { say, finish }: { say?: string; finish?: boolean }): boolean {
    const talk = job.discussion;
    if (!talk || job.state !== "working" || talk.stage === "closing") return false;
    if (say) talk.remarks.push({ round: talk.round, after: job.replies.length, text: say });
    if (finish) talk.finishing = true;
    this.rounds.get(job)?.();
    this.events.changed();
    return true;
  }

  private async perform(job: Job, request: JobRequest, signal: AbortSignal) {
    const { lead } = request;
    const talk = job.discussion;
    if (talk) await this.discuss(job, talk, request, signal);
    if (signal.aborted) return;
    // When nobody could say anything, the lead included, there is nothing to conclude.
    const silent = job.replies.some(({ agent }) => agent === lead) && !job.replies.some(({ text }) => text);
    if (!silent) {
      const refused = job.access === "edit" ? this.claim(job, request) : undefined;
      if (refused) job.access = "read";
      const task = talk ? answerTask(job, talk) : request.task;
      const note = refused ? "\n\n" + refused + " Change nothing, and say what you would have changed." : "";
      await this.ask(job, request, signal, { agent: lead, task: task + note, access: job.access });
    }
    if (signal.aborted) return;
    this.settle(job, job.replies.at(-1)?.text ? "done" : "failed");
  }

  /** Takes the project for an edit, or says why that can't be. */
  private claim(job: Job, { root, mayEdit, elsewhere }: JobRequest): string | undefined {
    if (!mayEdit()) return "The user has turned file changes off in the meantime.";
    if (root) this.writing.set(job, { root, since: Date.now(), allowed: mayEdit });
    // Others hear about it before this looks for them. Of two that start at once, both may give way, but never none.
    this.events.changed();
    if (!elsewhere?.()) return;
    this.writing.delete(job);
    this.events.changed();
    return "Another ctxfile on this computer is changing this project.";
  }

  private async discuss(job: Job, talk: Discussion, request: JobRequest, signal: AbortSignal) {
    // Only the lead may ever edit, and only at the end, so two agents never change the same files.
    const access = request.access === "edit" ? "read" : request.access;
    const round = async (agents: AgentID[], task: (agent: AgentID) => string) => {
      const late = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const hurry = () => {
        if (talk.finishing && job.replies.some(({ text }) => text)) timer ??= setTimeout(() => late.abort(), PATIENCE);
      };
      this.rounds.set(job, hurry);
      const turn = async (agent: AgentID) => {
        await this.ask(job, request, signal, { agent, task: task(agent), access, round: talk.round, late: late.signal });
        hurry();
      };
      await Promise.all(agents.map(turn));
      this.rounds.delete(job);
      clearTimeout(timer);
    };
    await round(talk.most ? job.agents : job.agents.filter((agent) => agent !== job.lead), () => viewTask(job));
    while (!signal.aborted && goesOn(job, talk)) {
      talk.stage = "replying";
      talk.round++;
      await round(present(job), (agent) => replyTask(job, talk, agent));
    }
    talk.stage = "closing";
  }

  private async ask(
    job: Job,
    { models, root, context, permit }: JobRequest,
    stopped: AbortSignal,
    { agent, task, access, round, late }: { agent: AgentID; task: string; access: Access; round?: number; late?: AbortSignal },
  ) {
    const signal = late ? AbortSignal.any([stopped, late]) : stopped;
    // The discussion so far matters more than older material, so that is what makes room.
    const said = transcript(job);
    const material = [context.slice(said.length - 62_000), said].filter(Boolean).join("\n\n");
    job.active.set(agent, undefined);
    this.events.changed();
    const started = Date.now();
    const step = (value: string) => {
      if (job.active.get(agent) === value || !job.active.has(agent)) return;
      job.active.set(agent, value);
      this.events.changed();
    };
    const among = round !== undefined;
    const work = async (): Promise<AgentResult> => {
      try {
        return await this.run({ agent, task, context: material, access, root, model: models[agent], signal, step, among, permit: async (what) => !!(await permit?.(job, what)) });
      } catch {
        return { error: "couldn’t finish" };
      } finally {
        if (access === "edit" && this.writing.delete(job)) this.events.changed();
      }
    };
    // The others don't wait for a late agent to end, only for it to be told.
    const cut = new Promise<AgentResult>((resolve) => late?.addEventListener("abort", () => resolve({ error: "took too long" }), { once: true }));
    const result = await Promise.race([work(), cut]);
    job.active.delete(agent);
    if (stopped.aborted) return;
    const judged = round && "text" in result ? { ...result, ...verdict(result.text) } : result;
    job.replies.push({ agent, picked: models[agent], ms: Date.now() - started, ...judged, ...(round === undefined ? {} : { round }) });
    this.events.changed();
  }

  private settle(job: Job, state: Exclude<JobState, "working">) {
    if (job.state !== "working") return;
    job.state = state;
    job.endedAt = Date.now();
    job.active.clear();
    this.stops.delete(job.id);
    this.events.finished(job);
    this.events.changed();
  }
}
