import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { agentIDs, SAMPLE_RATE, workKinds, type AgentID, type WorkKind } from "../../../shared/voice.js";
import { restCommand } from "../commands.js";
import type { VoiceProvider } from "../provider.js";

const names: Record<string, AgentID> = {
  ...Object.fromEntries(agentIDs.map((id) => [id, id])),
  chat: "chatgpt",
  gpt: "chatgpt",
  codex: "chatgpt",
};
const mention = new RegExp("\\b(" + Object.keys(names).join("|") + ")\\b", "gi");

// The first match describes the request. The order matters: "review the code" is a review.
const kinds: [WorkKind, RegExp][] = [
  ["review", /\b(reviews?|reviewing|check|audit)\b/i],
  ["coding", /\b(cod(e|ing)|fix|implement|refactor|debug|program(ming)?)\b/i],
  ["research", /\b(research|find out|look into|explain|investigate)\b/i],
  ["writing", /\b(writ(e|ing)|draft|rewrite)\b/i],
  ["other", /\b(everything|anything)( else)?\b/i],
];

const workIn = (text: string) => workKinds.filter((id) => kinds.some(([kind, words]) => kind === id && words.test(text)));

/** "Use Claude for coding and reviews". Only what follows "for" is the work, so "check the cart for bugs" isn't one. */
function preference(text: string, agents: AgentID[]) {
  const wanted = /\b(?:use|want|prefer|pick|choose)\b(.*)\bfor\b(.*)$/is.exec(text);
  if (!wanted || agents.length > 1 || /\bto\b/i.test(wanted[1] ?? "")) return;
  const work = workIn(wanted[2] ?? "");
  const [agent] = agents;
  if (!work.length || (!agent && !/\b(nobody|no one|none)\b/i.test(text))) return;
  return { name: "set_preference", input: { kinds: work, agent: agent ?? "none" } };
}

/** Things people say to the voice itself. */
function personal(text: string): { name: string; input: Record<string, unknown> } | undefined {
  const how = restCommand(text, "");
  if (how) return { name: "stop_listening", input: { how } };
  const called = /^\s*(?:(?:i(?:'|’)?ll|let me|i want to) call you|call yourself|your name is(?: now)?|you(?:'|’)?re called)\s+([\p{L}'’ -]+?)[\s.!]*$/iu.exec(text);
  if (called?.[1]) return { name: "set_name", input: { name: called[1] } };
  const theme = /\b(?:switch|change|go|use|turn|set)\b.*\b(light|dark|system)\b(?:\s+(?:mode|theme|look))?[\s.!]*$/i.exec(text);
  if (theme?.[1]) return { name: "change_look", input: { theme: theme[1].toLowerCase() } };
  const kinds = /\bask me\b.*\b(?:about|for|who does)\b(.*)$/i.exec(text);
  const work = kinds?.[1] ? workIn(kinds[1]) : [];
  if (work.length) return { name: "set_preference", input: { kinds: work, agent: "ask" } };
  const yes = /^\s*(?:(yes|yeah|yep|sure|allow it|go ahead|do it)|(?:no|nope|don(?:'|’)?t|don(?:'|’)?t allow it))[\s.!,]*(?:please)?[\s.!]*$/i.exec(text);
  if (yes) return { name: "answer_request", input: { allow: !!yes[1] } };
  if (/^\s*always listen\b/i.test(text)) return { name: "always_listen", input: { on: true } };
  if (/^\s*(?:start (?:the )?setup|set (?:yourself|you) up|start over)[\s.!]*$/i.test(text)) return { name: "set_up", input: { step: "start" } };
  if (/^\s*(?:finish|end|close) (?:the )?setup[\s.!]*$/i.test(text)) return { name: "set_up", input: { step: "finish" } };
  return;
}

/** A small fixed grammar. It exists so the whole system can be tried without a voice key. */
export function parseCommand(text: string): { name: string; input: Record<string, unknown> } {
  const own = personal(text);
  if (own) return own;
  const errand = /^\s*(?:(?:hey|ok|okay)\s+)?(?:(?:tell|ask|have)\s+)?(?:(\w+)[\s,]+(?:to\s+)?)?(open|go to|click|type)\s+(.+)$/is.exec(text);
  const helper = names[errand?.[1]?.toLowerCase() ?? ""];
  if (errand?.[2] && errand[3] && (helper || (!errand[1] && !/\bproject\b/i.test(text) && /\b(e-?mail|gmail|app|website|browser|safari|chrome|mail)\b|\w\.\w/i.test(errand[3]))))
    return { name: "use_computer", input: { ...(helper ? { agent: helper } : {}), task: errand[2].replace(/^./, (letter) => letter.toUpperCase()) + " " + errand[3].trim() } };
  const agents = [...new Set([...text.matchAll(mention)].flatMap(([word]) => names[word.toLowerCase()] ?? []))];
  const access = /\b(fix|edit|change|write|implement|refactor)\b/i.test(text)
    ? "edit"
    : /\b(project|code|repo|file|files|codebase)\b/i.test(text)
      ? "read"
      : "answer";
  if (/^\s*(stop|cancel)\b/i.test(text)) return { name: "stop_agents", input: { agents } };
  if (/\b(wrap (it |this |that )?up|that'?s enough|finish up)\b/i.test(text)) return { name: "steer_discussion", input: { agents, finish: true } };
  const remark = /^\s*(?:please\s+)?(?:tell|remind) (?:them|everyone|both)(?: to| that)?[\s,:]+(.+)$/is.exec(text);
  if (remark?.[1]) return { name: "steer_discussion", input: { agents: [], say: remark[1].trim() } };
  if (/\b(status|progress|what'?s everyone|how('s| is) it going)\b/i.test(text)) return { name: "check_agents", input: {} };
  const remember = preference(text, agents);
  if (remember) return remember;
  const fact = /^\s*(?:please\s+)?remember(?: that)?[\s,:]+(.+)$/is.exec(text);
  if (fact?.[1]) return { name: "remember", input: { text: fact[1].trim(), scope: /\b(every|all) (my )?projects?\b|\beverywhere\b/i.test(text) ? "global" : "project" } };
  const project = /^\s*(?:use|open|switch to|choose)\s+(?:the\s+)?(?:project\s+)?([\w .-]+?)(?:\s+project)?\s*$/i.exec(text);
  if (project?.[1] && !agents.length) return { name: "choose_project", input: { name: project[1] } };
  const [lead, ...partners] = agents;
  const kind = kinds.find(([, words]) => words.test(text))?.[0] ?? "other";
  const request = text.replace(/^\s*(hey|ok|okay)\s+/i, "");
  const task = (lead ? request.replace(/^\s*[\w]+\s*[,:]?\s*/, "") : request).trim().replace(/^[a-z]/, (letter) => letter.toUpperCase());
  if (lead && partners.length && /\b(partner|team up|work with|together|with|discuss|debate|argue)\b/i.test(text)) {
    const rounds = /\b(quick|quickly)\b/i.test(text) ? { rounds: 0 } : /\buntil (they|you) (all )?agree\b/i.test(text) ? { rounds: 4 } : {};
    return { name: "team_up", input: { lead, partners, task: task || text, access, ...rounds } };
  }
  return { name: "ask_agents", input: { agents, kind, task: task || text, access } };
}

const voices = ["Samantha", "Daniel", "Karen", "Moira"];

async function speech(text: string, voice: string, signal: AbortSignal): Promise<Buffer | undefined> {
  if (process.platform !== "darwin") return;
  const folder = mkdtempSync(join(tmpdir(), "ctxfile-say-"));
  try {
    const file = join(folder, "line.wav");
    // The text goes through "--" so a reply that starts with a dash is never read as an option.
    const args = ["-o", file, "--file-format=WAVE", "--data-format=LEI16@" + SAMPLE_RATE, ...(voices.includes(voice) ? ["-v", voice] : []), "--", text.slice(0, 600)];
    await promisify(execFile)("/usr/bin/say", args, { signal, timeout: 30_000 });
    const wave = readFileSync(file);
    const start = wave.indexOf("data", 12, "latin1");
    return start < 0 ? undefined : wave.subarray(start + 8);
  } catch {
    return;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** One or two sentences at a time, so the caption on screen matches what is being said. */
export function captions(text: string, limit = 150): string[] {
  const parts: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…:])\s+|\n+/)) {
    const last = parts.at(-1);
    if (last && last.length + sentence.length < limit) parts[parts.length - 1] = last + " " + sentence;
    else if (sentence.trim()) parts.push(sentence.trim());
  }
  return parts;
}

const short = (text: string) => (text.length > 320 ? text.slice(0, 320).replace(/\s+\S*$/, "") + "…" : text);

export const practice: VoiceProvider = {
  id: "practice",
  label: "Practice",
  needsKey: false,
  typed: true,
  model: "Typed commands",
  voice: "Samantha",
  voices,
  about: "Type requests and hear replies in a Mac voice. Nothing is sent to a voice service.",
  open({ voice }, events) {
    let closed = false;
    let calls = 0;
    let request: string | undefined;
    let results: string[] = [];
    let current = new AbortController();
    let queue = Promise.resolve();

    const speak = (text: string) => {
      const { signal } = current;
      queue = queue.then(async () => {
        if (closed || signal.aborted) return;
        events.responding(true);
        const parts = captions(text);
        let next = parts[0] ? speech(parts[0], voice, signal) : undefined;
        for (const [index, part] of parts.entries()) {
          if (closed || signal.aborted) break;
          events.said(part, true);
          const sound = await next;
          if (closed || signal.aborted) break;
          // Prepared while this one plays, so there is no gap between them.
          const following = parts[index + 1];
          next = following ? speech(following, voice, signal) : undefined;
          if (!sound) continue;
          for (let at = 0; at < sound.length; at += 9600) events.audio(sound.subarray(at, at + 9600));
          await pause((sound.length / 2 / SAMPLE_RATE) * 1000, undefined, { signal }).catch(() => undefined);
        }
        if (!closed) events.responding(false);
      });
    };
    setImmediate(() => {
      if (!closed) events.ready();
    });
    return {
      audio: () => undefined,
      text(value) {
        const { name, input } = parseCommand(value);
        events.responding(true);
        events.call({ id: "practice-" + ++calls, name, input: JSON.stringify(name === "answer_request" ? { request: request ?? "", ...input } : input) });
        events.responding(false);
      },
      cue(cue) {
        request = cue.request ?? request;
        speak(cue.read);
      },
      brief: () => undefined,
      inform(news) {
        speak(news.map(({ who, reply, discussion }) => (discussion ? discussion + ". " : "") + who + (/ and |,/.test(who) ? " say: " : " says: ") + short(reply)).join(" "));
      },
      result(_id, output) {
        const parsed: unknown = JSON.parse(output);
        const message = parsed && typeof parsed === "object" && "message" in parsed ? parsed.message : undefined;
        if (typeof message === "string") results.push(message);
      },
      proceed() {
        const text = results.join(" ");
        results = [];
        speak(text || "Done.");
      },
      interrupt() {
        current.abort();
        current = new AbortController();
      },
      close() {
        closed = true;
        current.abort();
      },
    };
  },
};

