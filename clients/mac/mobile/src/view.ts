// What the screens say, worked out from the station's state. No components, so it is easy to test.
import {
  agentNames,
  workKinds,
  workNames,
  type AgentID,
  type AgentState,
  type DiscussionView,
  type JobView,
  type Line,
  type MapKind,
  type MemoryMap,
  type Preferences,
  type VoiceState,
} from "../../shared/voice";
import type { Snapshot } from "./remote/remote";
import { cast, type Mood } from "./scene/stage";

export function moodOf(snapshot: Snapshot | undefined, talking: boolean, still: boolean): Mood {
  const { voice, link } = snapshot ?? {};
  if (!voice) {
    const figures = cast.map((_, index) => ({ presence: 0.35, working: false, lead: index }));
    return { phase: link === "looking" ? "connecting" : "idle", figures, measured: true, still };
  }
  const figures = cast.map((id, index) => {
    const agent = voice.agents.find((item) => item.id === id);
    const job = agent?.job ? voice.jobs.find((item) => item.id === agent.job) : undefined;
    // In a discussion an agent rests between its turns, so you can see who is talking to whom.
    const working = job?.discussion ? !!(agent?.step ?? agent?.to) : !!agent?.job;
    const lead = agent?.to ?? (job?.discussion ? id : job?.lead);
    const presence = { ready: 1, installed: 1, checking: 0.4, signIn: 0.4, missing: 0.16 }[agent?.availability ?? "missing"];
    return { presence, working, lead: lead ? cast.indexOf(lead) : index };
  });
  return { phase: voice.phase, figures, measured: talking, still };
}

/** What an agent is doing, or why it can't, in a word or two. What it is working on is on its card. */
export function note({ job, availability, details }: AgentState): string | undefined {
  if (job) return "Working";
  const missing = { checking: "Checking", missing: "Not installed", signIn: "Needs sign-in", installed: undefined, ready: undefined }[availability];
  if (missing || !details?.trouble) return missing;
  return { update: "Needs an update", signIn: "Needs sign-in", limit: "At its limit", blocked: "Couldn’t start" }[details.trouble];
}

export function statusOf(agent: AgentState): string {
  const { job, with: partners, step, availability, details } = agent;
  if (job) return step ?? (partners.length ? "Working with " + list(partners) : "Working");
  // Some apps never say whether they are signed in. A reply proves it.
  const proven = availability === "ready" || details?.last?.failed === false;
  return note(agent) ?? (proven ? "Ready" : "Installed. The first task shows whether it’s signed in.");
}

export function modelLine({ details, availability }: AgentState): string {
  return details?.model?.name ?? (availability === "missing" ? "No model yet" : "Named with its first reply");
}

export function advice({ details }: AgentState): string | undefined {
  if (!details?.trouble) return;
  return {
    update: "Its last task failed because its app on the computer is outdated. Update it there, then try again.",
    signIn: "Its last task failed because it needs you to sign in again on the computer.",
    limit: "Its last task failed because it reached its usage limit.",
    blocked: "It couldn’t start. The computer may be showing a question that needs an answer.",
  }[details.trouble];
}

/** Only what is known. An unknown version or plan is left out. */
export function facts({ id, details }: AgentState, preferences: Preferences = {}): { name: string; value: string }[] {
  const work = workKinds.filter((kind) => preferences[kind] === id).map((kind) => workNames[kind].toLowerCase());
  const { replies = 0, average, plan = "", version = "" } = details ?? {};
  const session = replies ? replies + (replies === 1 ? " reply" : " replies") + (average ? ", about " + took(average) + " each" : "") : "No replies yet";
  return [
    { name: "This session", value: session },
    { name: "Preferred for", value: series(work) },
    { name: "Plan", value: plan },
    { name: "App version", value: version },
  ].filter(({ value }) => value);
}

/** Who has replied on a job so far, with which model and how fast. */
export function credits({ agents, replies = [] }: JobView): string[] {
  return replies.map(({ agent, model, ms, failed }) => {
    const name = agentNames[agent];
    if (failed) return name + " couldn’t answer, " + took(ms);
    if (agents.length === 1) return (model ? model + ", " : "") + took(ms);
    return name + (model ? " with " + model : "") + ", " + took(ms);
  });
}

export function took(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  return seconds < 60 ? seconds + " s" : Math.floor(seconds / 60) + " min" + (seconds % 60 ? " " + (seconds % 60) + " s" : "");
}

export const list = (ids: AgentID[]) => series(ids.map((id) => agentNames[id]));

function series(names: string[]): string {
  return names.length > 1 ? names.slice(0, -1).join(", ") + " and " + (names.at(-1) ?? "") : (names[0] ?? "");
}

export function who({ lead, agents, kind }: JobView): string {
  const partners = agents.filter((id) => id !== lead);
  if (!partners.length) return agentNames[lead];
  return agentNames[lead] + (kind === "team" ? " with " : " and ") + list(partners);
}

/** What was said in a discussion, round by round. */
export function rounds({ turns }: DiscussionView): { title: string; turns: DiscussionView["turns"] }[] {
  return [...new Set(turns.map(({ round }) => round))].map((round) => ({
    title: round ? "Round " + round : "First views",
    turns: turns.filter((turn) => turn.round === round),
  }));
}

/** Working jobs first, then the latest result, until it is put away or newer work begins. */
export function cards(jobs: JobView[], hidden: ReadonlySet<string>): JobView[] {
  const working = jobs.filter(({ state }) => state === "working");
  const newest = Math.max(0, ...jobs.map(({ startedAt }) => startedAt));
  const done = jobs.filter(({ id, state, startedAt, endedAt = startedAt }) => (state === "done" || state === "failed") && endedAt >= newest && !hidden.has(id));
  return [...working, ...done.slice(-1)];
}

/** The latest sentences that fit. A caption follows the voice, and the whole reply is on the computer. */
export function recent(text: string, limit = 170): string {
  const sentences = (text.match(/\S.*?[.!?…]["”’)]*(?=\s|$)|\S.*$/gs) ?? []).map((sentence) => sentence.trim());
  let kept = sentences.pop() ?? "";
  for (let next = sentences.pop(); next && kept.length + next.length < limit; next = sentences.pop()) kept = next + " " + kept;
  return kept;
}

export interface Caption {
  id: number;
  text: string;
}

/** The latest question until its reply begins, then only the reply, so neither covers the scene. */
export function captions(lines: Line[]): { you?: Caption; voice?: Caption } {
  // Told apart by their places, not their numbers: a question can be written down after its reply has begun.
  const [asked, said] = [lines.findLastIndex(({ who }) => who === "you"), lines.findLastIndex(({ who }) => who === "voice")];
  const [you, voice] = [lines[asked], lines[said]];
  return voice && (said > asked || !voice.final) ? { voice: { id: voice.id, text: recent(voice.text) } } : { you };
}

export function status({ phase, muted, provider }: VoiceState): string {
  if (muted) return "Muted";
  return {
    idle: "Off",
    connecting: "Connecting",
    listening: provider.typed ? "Ready" : "Listening",
    hearing: "Hearing you",
    thinking: "Thinking",
    speaking: "Speaking",
  }[phase];
}

export function clock(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

const kindNames: Record<MapKind, [string, string]> = {
  core: ["everything", "everything"],
  project: ["project", "projects"],
  thread: ["thread", "threads"],
  decision: ["decision", "decisions"],
  fact: ["fact", "facts"],
  task: ["task", "tasks"],
  agent: ["agent", "agents"],
};
export function counted(count: number, kind: MapKind): string {
  return kindNames[kind][count === 1 ? 0 : 1];
}

/** What is on the map, for the row of switches under it. */
export function legend({ points }: MemoryMap): { kind: MapKind; count: number }[] {
  const kinds: MapKind[] = ["project", "thread", "decision", "fact", "task", "agent"];
  return kinds.map((kind) => ({ kind, count: points.filter((point) => point.kind === kind).length })).filter(({ count }) => count);
}

/** How a sentence about what didn't fit on the map begins. */
export function omitted({ hidden }: MemoryMap): string {
  return hidden + (hidden === 1 ? " older item isn’t" : " older items aren’t");
}

/** Everything one step away: what it belongs to, what hangs from it, and who was involved. */
export function ties({ points, links }: MemoryMap, index: number): number[] {
  return links.flatMap(([from, to]) => (from === index ? [to] : to === index ? [from] : [])).filter((at) => points[at] && points[at].kind !== "core");
}

/** Places on the map whose words match, with matching titles first. Everything when nothing was typed. */
export function search({ points }: MemoryMap, words: string): number[] {
  const wanted = words.trim().toLowerCase();
  const all = points.flatMap(({ kind }, index) => (kind === "core" ? [] : [index]));
  const has = (index: number, field: "title" | "text") => !!points[index]?.[field]?.toLowerCase().includes(wanted);
  return [...all.filter((index) => has(index, "title")), ...all.filter((index) => !has(index, "title") && has(index, "text"))];
}

export function since(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const [hours, days] = [Math.floor(minutes / 60), Math.floor(minutes / 1_440)];
  const ago = (count: number, unit: string) => "Changed " + count + " " + unit + (count === 1 ? "" : "s") + " ago";
  if (minutes < 1) return "Changed just now";
  if (hours < 1) return ago(minutes, "minute");
  if (days < 1) return ago(hours, "hour");
  if (days < 60) return ago(days, "day");
  return ago(Math.floor(days / 30), "month");
}
