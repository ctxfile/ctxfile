import { SESSION_SOURCES, sessionSources, type SessionSource } from "../../permissions.js";
import type { Connector } from "../types.js";
import { createAiderConnector } from "./aider.js";
import { createClaudeCodeConnector } from "./claudeCode.js";
import { createCodexConnector } from "./codex.js";
import { createCursorConnector } from "./cursor.js";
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

/** One connector per tool. Each reads nothing until the user allowed that tool for the project. */
export function createSessionConnectors(homedir?: string): Connector[] {
  return SESSION_SOURCES.map((source) => {
    const connector = CREATE[source]();
    return {
      name: connector.name,
      isEnabled: (config) => sessionSources(config.root, homedir).includes(source) && connector.isEnabled(config),
      snapshot: (input) => connector.snapshot(input),
    };
  });
}
