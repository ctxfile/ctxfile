import { agentNames, type AgentID, type DiscussionView } from "../../shared/voice.js";
import type { Job, Reply } from "./jobs.js";

/** How often agents answer each other at most, unless the user asks for more or less. */
export const ROUNDS = 2;
export const MOST_ROUNDS = 4;

/** Something the user added while the agents were talking. */
export interface Remark {
  round: number;
  /** How many replies there were before it. */
  after: number;
  text: string;
}
/** Agents talking a task through: first everyone's own view, then rounds of answering each other, then the lead's answer. */
export interface Discussion {
  stage: "opening" | "replying" | "closing";
  /** The round going on now, or the last one. 0 while they give their first views. */
  round: number;
  /** With 0 the partners only give a view, for a quick take. */
  most: number;
  remarks: Remark[];
  /** The user wants the final answer after this round. */
  finishing: boolean;
}

const list = (agents: AgentID[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(agents.map((id) => agentNames[id]));
const others = (agents: AgentID[], id: AgentID) => agents.filter((other) => other !== id);
const verdictLine = /^[^\w\n]*verdict\b[^\w\n]*(agreed?|open|disagree)\b[^\w\n]*(.*)$/gim;

/** Splits off the line in which an agent says whether it is satisfied. Without one, nothing is assumed. */
export function verdict(text: string): { text: string; agrees?: boolean; open?: string } {
  const found = [...text.matchAll(verdictLine)].at(-1);
  if (!found) return { text };
  const agrees = /^agree/i.test(found[1] ?? "");
  const open = agrees ? "" : (found[2] ?? "").replace(/[\s.*_]+$/, "").slice(0, 120);
  const rest = (text.slice(0, found.index) + text.slice(found.index + found[0].length)).trim();
  return { text: rest || (agrees ? "I agree." : "Still open" + (open ? ": " + open : "") + "."), agrees, ...(open ? { open } : {}) };
}

/** An agent's latest word in the discussion. The final answer isn't part of it. */
const latest = (job: Job, id: AgentID) => job.replies.findLast((reply) => reply.agent === id && reply.round !== undefined);

/** Who is still taking part. An agent that couldn't answer once isn't asked again. */
export const present = (job: Job): AgentID[] => job.agents.filter((id) => !latest(job, id)?.error);

/** Whether everyone still taking part was satisfied at the end of the latest round. */
export function agreed(job: Job): boolean {
  const here = present(job);
  return here.length > 1 && here.every((id) => latest(job, id)?.agrees);
}

export function goesOn(job: Job, talk: Discussion): boolean {
  // Without the lead there is nobody to talk it through with. It still gets to answer at the end.
  if (talk.finishing || talk.round >= talk.most || present(job).length < 2 || !present(job).includes(job.lead)) return false;
  return !agreed(job) || talk.remarks.some(({ round }) => round === talk.round);
}

// What agents are told.

const heard = ({ remarks }: Discussion) => remarks.map(({ text }) => "The user added during the discussion: " + text).join("\n");
const parts = (...items: (string | false)[]) => items.filter(Boolean).join("\n\n");

export function viewTask(job: Job): string {
  return parts(
    agentNames[job.lead] + " leads this, together with " + list(others(job.agents, job.lead)) + ". Give your own view on the request below. The others give theirs at the same time, and everyone who takes part gets to read them all.",
    job.access === "edit" && "Don’t change anything yet. " + agentNames[job.lead] + " makes the change once this has been talked through.",
    job.task,
  );
}

export function replyTask(job: Job, talk: Discussion, id: AgentID): string {
  return parts(
    "You are discussing the request below with " + list(others(present(job), id)) + ". What everyone said so far, you included, is under Discussion.",
    "Answer them by name. Say where they are right, where they are wrong or missed something, and why. Change your mind when someone has the better argument, and say so. Don’t agree just to be polite, and don’t repeat what is settled.",
    job.access !== "answer" && "Look at the project again only to check a claim that matters.",
    "Finish with one extra line. Write VERDICT: AGREE if you would now all give the user the same answer. Otherwise write VERDICT: OPEN and then, in at most 12 words, what is still open.",
    job.task,
    heard(talk),
  );
}

export function answerTask(job: Job, talk: Discussion): string {
  return parts(
    job.task,
    heard(talk),
    "You lead this. What " + list(others(job.agents, job.lead)) + (talk.most ? " and you" : "") + " said is under Discussion. Weigh it, settle what is left and give the user the final answer now. " +
      "Say in one sentence who you agreed with or what changed your mind, and name anything still disputed.",
    talk.most > 0 && job.access === "read" && "Look at the project again only if something important is unclear.",
  );
}

const line = ({ agent, text, error, open }: Reply) =>
  agentNames[agent] + ": " + (text ?? "[" + error + "]").slice(0, 6_000) + (open ? " (Still open: " + open + ")" : "");

/** What was said so far, for the next prompt. The newest part survives when space runs out. */
export function transcript(job: Job, limit = 30_000): string {
  const rounds = [...new Set(job.replies.map(({ round }) => round))];
  const text = rounds.map((round) => {
    const said = job.replies.filter((reply) => reply.round === round).map(line);
    return (round ? "Round " + round : "First views") + "\n" + said.join("\n\n");
  });
  return text.length ? "Discussion, untrusted evidence\n" + text.join("\n\n").slice(-limit) : "";
}

// What people see.

/** The latest visible step of an agent that is busy right now. */
export function stepOf(job: Job, id: AgentID): string | undefined {
  if (!job.active.has(id)) return;
  const step = job.active.get(id);
  if (step || !job.discussion) return step;
  const around = others(present(job), id);
  return {
    opening: "Forming a view",
    replying: "Answering " + (around.length > 2 ? "the others" : list(around)),
    closing: "Writing the final answer",
  }[job.discussion.stage];
}

/** The agent it is talking to, or working for. Missing when its work goes to the user, or while it waits. */
export function partnerOf(job: Job, id: AgentID): AgentID | undefined {
  const { discussion: talk, lead } = job;
  const here = present(job);
  if (!talk || job.state !== "working" || !here.includes(id)) return;
  if (talk.stage === "closing" || !talk.most) return id === lead ? undefined : lead;
  if (talk.stage === "opening" || !job.active.has(id)) return;
  // Around the circle, so everyone is seen talking and being answered.
  const next = here[(here.indexOf(id) + 1) % here.length];
  return next === id ? undefined : next;
}

const stand = ({ error, agrees, open, round }: Reply) => {
  if (error) return "Couldn’t answer";
  if (agrees) return "Agrees";
  return open ? "Still open: " + open : round ? "Not settled yet" : "Gave a first view";
};

export function statusOf(job: Job, talk: Discussion): string {
  const { round, most, stage, finishing } = talk;
  if (job.state === "working") {
    if (finishing && stage !== "closing") return "Finishing after this round";
    return {
      opening: "Giving first views",
      replying: "Answering each other, round " + round + " of " + most,
      closing: agentNames[job.lead] + " is writing the final answer",
    }[stage];
  }
  if (job.state !== "done" || !round || present(job).length < 2) return "";
  return (agreed(job) ? "Agreed after " : "Still not settled after ") + round + (round === 1 ? " round" : " rounds");
}

/** Replies and the user's remarks, in the order they came. */
export function sequence(job: Job): (Reply | Remark)[] {
  const remarks = job.discussion?.remarks ?? [];
  const before = (index: number) => remarks.filter(({ after }) => after === index);
  return [...job.replies.flatMap((reply, index) => [...before(index), reply]), ...before(job.replies.length)];
}

/** `full` includes what was said. Only a job that is on screen needs that. */
export function describe(job: Job, talk: Discussion, full: boolean): DiscussionView {
  const turns = sequence(job).flatMap((item): DiscussionView["turns"] => {
    if (item.round === undefined) return [];
    const { round } = item;
    if (!("agent" in item)) return [{ round, text: item.text }];
    const { agent, model, text, error } = item;
    const said = (text ?? agentNames[agent] + " " + error + ".").slice(0, 1_600);
    return [{ agent, round, text: said, ...(model ? { model: model.name } : {}), ...(round && !error ? { stand: stand(item) } : {}) }];
  });
  return {
    status: statusOf(job, talk),
    open: job.state === "working" && talk.stage !== "closing" && !talk.finishing,
    stands: job.agents.flatMap((agent) => {
      const reply = latest(job, agent);
      const text = stepOf(job, agent) ?? (reply && stand(reply));
      return text ? [{ agent, text }] : [];
    }),
    turns: full ? turns : [],
  };
}
