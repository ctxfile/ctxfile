import { estimateTokens, truncateToTokens } from "../../engine/tokens.js";
import { redactContent } from "../../redact.js";

export interface Turn {
  role: string;
  text: string;
  timestamp: string | null;
}

const MAX_TOKENS_PER_TURN = 400;

/**
 * Builds a redacted digest from conversation turns, filling the token budget
 * from the most recent turn backwards (recent context is the valuable part).
 */
export function buildDigest(turns: Turn[], maxTokens: number): string {
  const parts: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]!;
    // Secrets go before anything is cut: half a token no longer looks like one.
    const capped = truncateToTokens(redactContent(turn.text).text, MAX_TOKENS_PER_TURN).text;
    const entryText = `${turn.role}: ${capped}`;
    const cost = estimateTokens(entryText);
    if (used + cost > maxTokens) break;
    parts.unshift(entryText);
    used += cost;
  }
  return redactContent(parts.join("\n---\n")).text;
}

/** A digest cut to fewer tokens: the oldest turns go first, and only the newest is ever shortened. */
export function newestTurns(digest: string, maxTokens: number): string {
  const turns = digest.split(/\n---\n(?=(?:user|assistant): )/);
  while (turns.length > 1 && estimateTokens(turns.join("\n---\n")) > maxTokens) turns.shift();
  return truncateToTokens(turns.join("\n---\n"), maxTokens).text;
}
