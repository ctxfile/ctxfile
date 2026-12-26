import type { IngestedSession } from "../ingest.js";
import { consult, type ConsultOptions } from "../consult/consult.js";
import type { Provider } from "../consult/providers.js";

/**
 * Distillation: turn records of successful sessions into ONE reusable prompt
 * (a "playbook"). The analysis runs wherever the user's consult providers
 * run — a local Ollama model means nothing leaves the machine; a cloud
 * provider is an explicit user choice, and the context was redacted at
 * ingest. Validated 2026-07-13 against a real session with qwen3:8b.
 */

const TRANSCRIPT_BUDGET = 6_000;

export const DISTILL_META_PROMPT =
  "You are distilling a REUSABLE PROMPT from records of successful AI work sessions. " +
  "Study what the sessions accomplished and HOW, then write one prompt the user could give a fresh AI assistant " +
  "to redo this KIND of task for a different subject. Requirements: generalize (no session-specific names or facts " +
  "as givens; turn them into <placeholders>); encode the hard-won method visible in the records (what to check, in " +
  "what order, which traps to avoid — the gotchas are gold); be self-contained and directly usable. " +
  "Output ONLY:\nTITLE: <5-8 words>\nPROMPT: <the reusable prompt, under 250 words>";

export interface PlaybookCandidate {
  title: string;
  prompt: string;
  provider: string;
}

/** Compact, token-lean context: digests always, transcripts capped. */
export function buildDistillContext(sessions: IngestedSession[]): string {
  return JSON.stringify(
    sessions.map((s) => ({
      summary: s.summary,
      state: s.state,
      key_decisions: s.keyDecisions,
      gotchas: s.gotchas,
      open_items: s.openItems,
      files_touched: s.filesTouched,
      transcript_excerpt: s.transcript ? s.transcript.slice(0, TRANSCRIPT_BUDGET) : undefined,
    }))
  );
}

export function parseDistillOutput(raw: string): { title: string; prompt: string } | null {
  // Tolerant of thinking-model preambles and bold labels. Only those: in the prompt, ** can be part of a path.
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/\*\*(TITLE|PROMPT):(.*?)\*\*/g, "$1:$2");
  const titleMatch = cleaned.match(/TITLE:\s*(.+)/);
  const promptMatch = cleaned.match(/PROMPT:\s*([\s\S]+)/);
  if (!titleMatch?.[1] || !promptMatch?.[1]) return null;
  const title = titleMatch[1].trim().slice(0, 120);
  const prompt = promptMatch[1].trim();
  if (title.length === 0 || prompt.length < 40) return null;
  return { title, prompt };
}

/** One candidate per configured provider; providers that fail or return
    unparseable output are skipped, never fatal. */
export async function distillPlaybook(
  sessions: IngestedSession[],
  providers: Provider[],
  options: Pick<ConsultOptions, "signal" | "timeoutMs"> = {}
): Promise<PlaybookCandidate[]> {
  if (sessions.length === 0) throw new Error("no sessions to distill from");
  const context = buildDistillContext(sessions);
  const result = await consult(providers, context, DISTILL_META_PROMPT, options);
  const candidates: PlaybookCandidate[] = [];
  for (const answer of result.answers) {
    if (!answer.answer) continue;
    const parsed = parseDistillOutput(answer.answer);
    if (parsed) candidates.push({ ...parsed, provider: answer.provider });
  }
  return candidates;
}
