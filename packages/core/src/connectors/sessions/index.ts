import { SESSION_SOURCES, sessionSources, type SessionSource } from "../../permissions.js";
import { estimateTokens, type TokenBudget } from "../../engine/tokens.js";
import type { SessionDigest } from "../../engine/types.js";
import type { Connector } from "../types.js";
import { createAiderConnector } from "./aider.js";
import { createClaudeCodeConnector } from "./claudeCode.js";
import { createCodexConnector } from "./codex.js";
import { createCursorConnector } from "./cursor.js";
import { newestTurns } from "./digest.js";
import { createGeminiConnector } from "./gemini.js";
import { createHermesConnector } from "./hermes.js";
import { createOpenClawConnector } from "./openclaw.js";
import { createOpenCodeConnector } from "./opencode.js";

const CREATE: Record<SessionSource, () => Connector> = {
  "claude-code": () => createClaudeCodeConnector(),
  cursor: () => createCursorConnector(),
  codex: () => createCodexConnector(),
  opencode: () => createOpenCodeConnector(),
  gemini: () => createGeminiConnector(),
  aider: () => createAiderConnector(),
  openclaw: () => createOpenClawConnector(),
  hermes: () => createHermesConnector(),
};

/** The most of the token budget that chats may take, shared by the tools that are on. Files get the rest. */
const SHARE = 1 / 3;

/** The newest chats that fit; the one that no longer does is cut. */
function fit(sessions: SessionDigest[], room: number, budget: TokenBudget): SessionDigest[] {
  let left = Math.min(room, budget.remaining());
  return sessions.flatMap((session) => {
    const digest = newestTurns(session.digest, left);
    const tokens = estimateTokens(digest);
    if (digest === "" || !budget.take(tokens)) return [];
    left -= tokens;
    return [{ ...session, digest }];
  });
}

/** One connector per tool. Each reads nothing until the user allowed that tool for the project. */
export function createSessionConnectors(homedir?: string): Connector[] {
  return SESSION_SOURCES.map((source) => {
    const connector = CREATE[source]();
    return {
      name: connector.name,
      first: true,
      isEnabled: (config) => sessionSources(config.root, homedir).includes(source) && connector.isEnabled(config),
      async snapshot(input) {
        const { sessions = [], ...rest } = await connector.snapshot(input);
        const { root, tokenBudget } = input.config;
        const room = Math.floor((tokenBudget * SHARE) / Math.max(1, sessionSources(root, homedir).length));
        return { ...rest, sessions: fit(sessions, room, input.budget) };
      },
    };
  });
}
