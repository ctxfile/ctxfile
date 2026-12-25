import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { SessionDigest } from "../../engine/types.js";
import { isWithin, realPath } from "../../paths.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

/**
 * Aider appends every session to one project-local markdown file at the git
 * root: `.aider.chat.history.md`. Sessions are delimited by
 * `# aider chat started at <ts>` headers; user turns are `#### `-prefixed
 * lines, assistant turns are unprefixed prose, `> ` lines are tool/system
 * output. Lossy by nature, but it lives inside the project, which makes it
 * the easiest capture of all.
 */

export interface AiderConnectorOptions {
  /** Override the history file (tests); defaults to <root>/.aider.chat.history.md. */
  historyFile?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

const SESSION_HEADER = /^# aider chat started at (.+)$/;

interface AiderSession {
  startedAt: string | null;
  turns: Turn[];
}

export function parseAiderHistory(raw: string): AiderSession[] {
  const sessions: AiderSession[] = [];
  let current: AiderSession | null = null;
  let userBuffer: string[] = [];
  let assistantBuffer: string[] = [];

  const flushUser = (): void => {
    const text = userBuffer.join("\n").trim();
    if (text && current) current.turns.push({ role: "user", text, timestamp: current.startedAt });
    userBuffer = [];
  };
  const flushAssistant = (): void => {
    const text = assistantBuffer.join("\n").trim();
    if (text && current) current.turns.push({ role: "assistant", text, timestamp: null });
    assistantBuffer = [];
  };
  const flushBoth = (): void => {
    flushUser();
    flushAssistant();
  };

  for (const line of raw.split("\n")) {
    const header = SESSION_HEADER.exec(line);
    if (header) {
      flushBoth();
      const parsed = new Date(header[1]!.trim().replace(" ", "T"));
      current = {
        startedAt: Number.isNaN(parsed.getTime()) ? null : parsed.toISOString(),
        turns: [],
      };
      sessions.push(current);
      continue;
    }
    if (current === null) continue; // preamble before any header
    if (line.startsWith("#### ") || line === "####") {
      flushAssistant();
      userBuffer.push(line.replace(/^####\s?/, ""));
      continue;
    }
    if (line.startsWith("> ")) {
      // tool/system output (tokens, applied edits, launch command): not a turn
      flushBoth();
      continue;
    }
    if (line.trim() === "") {
      if (userBuffer.length > 0) flushUser();
      else if (assistantBuffer.length > 0) assistantBuffer.push("");
      continue;
    }
    flushUser();
    assistantBuffer.push(line);
  }
  flushBoth();
  return sessions.filter((s) => s.turns.length > 0);
}

export function createAiderConnector(options: AiderConnectorOptions = {}): Connector {
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;

  /** null when there is none, or when it is a link out of the project. */
  const historyPath = (root: string): string | null => {
    const file = options.historyFile ?? path.join(root, ".aider.chat.history.md");
    if (!existsSync(file)) return null;
    return options.historyFile !== undefined || isWithin(realPath(file), realPath(root)) ? file : null;
  };

  return {
    name: "aider-sessions",

    isEnabled(config): boolean {
      return historyPath(config.root) !== null;
    },

    async snapshot({ config }) {
      const filePath = historyPath(config.root);
      if (filePath === null) return { sessions: [] };
      let raw: string;
      let mtimeMs: number;
      try {
        raw = readFileSync(filePath, "utf8");
        mtimeMs = statSync(filePath).mtimeMs;
      } catch {
        return { sessions: [] };
      }

      const parsed = parseAiderHistory(raw);
      // Newest sessions sit at the end of the file; emit newest first.
      const recent = parsed.slice(-maxSessions).reverse();

      const sessions: SessionDigest[] = recent.map((session, i) => ({
        source: "aider",
        sessionId: `aider-${session.startedAt ?? `session-${parsed.indexOf(session)}`}`,
        startedAt: session.startedAt,
        // Only the file's newest session can claim the file mtime.
        lastActiveAt: i === 0 ? new Date(mtimeMs).toISOString() : null,
        turnCount: session.turns.length,
        digest: buildDigest(session.turns, maxTokensPerSession),
      }));
      return { sessions };
    },
  };
}
