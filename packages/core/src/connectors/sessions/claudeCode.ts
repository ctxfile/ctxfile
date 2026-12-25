import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionDigest } from "../../engine/types.js";
import { isWithin } from "../../paths.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

export interface ClaudeCodeConnectorOptions {
  /** Override for tests; defaults to ~/.claude. */
  claudeDir?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

// Claude Code encodes the project cwd by replacing every non-alphanumeric
// character with "-" (verified against real ~/.claude/projects entries).
export function encodeProjectPath(root: string): string {
  return root.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Newest transcripts looked at for the ones that belong to the project. */
const MAX_FILES = 20;

interface TranscriptLine {
  type?: string;
  cwd?: string;
  isSidechain?: boolean;
  timestamp?: string;
  message?: {
    role?: string;
    content?: string | { type?: string; text?: string }[];
  };
}

function extractText(content: string | { type?: string; text?: string }[] | undefined): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n");
  }
  return "";
}

/** Null for a transcript without messages, and for one that ran elsewhere: /x/my-app and /x/my.app share a folder. */
function parseSessionFile(filePath: string, root: string, maxTokens: number): SessionDigest | null {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const turns: Turn[] = [];
  let startedIn: string | null = null;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(line) as TranscriptLine;
    } catch {
      continue; // tolerate corrupt/partial lines
    }
    startedIn ??= typeof entry.cwd === "string" ? entry.cwd : null;
    // The format is internal to Claude Code and mixes many line types
    // (last-prompt, mode, bridge-session, hook attachments, ...). Only
    // user/assistant message lines matter; skip subagent sidechains.
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    if (entry.isSidechain) continue;
    const text = extractText(entry.message?.content).trim();
    if (!text) continue;
    turns.push({ role: entry.type, text, timestamp: entry.timestamp ?? null });
  }
  if (turns.length === 0 || startedIn === null || !isWithin(startedIn, root)) return null;

  return {
    source: "claude-code",
    sessionId: path.basename(filePath, ".jsonl"),
    startedAt: turns[0]!.timestamp,
    lastActiveAt: turns[turns.length - 1]!.timestamp,
    turnCount: turns.length,
    digest: buildDigest(turns, maxTokens),
  };
}

export function createClaudeCodeConnector(options: ClaudeCodeConnectorOptions = {}): Connector {
  const claudeDir = options.claudeDir ?? path.join(os.homedir(), ".claude");
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;

  return {
    name: "claude-code-sessions",

    isEnabled(config): boolean {
      return existsSync(path.join(claudeDir, "projects", encodeProjectPath(config.root)));
    },

    async snapshot({ config }) {
      const projectDir = path.join(claudeDir, "projects", encodeProjectPath(config.root));
      const files = readdirSync(projectDir)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => {
          const filePath = path.join(projectDir, name);
          return { filePath, mtimeMs: statSync(filePath).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, MAX_FILES);

      const sessions: SessionDigest[] = [];
      for (const file of files) {
        if (sessions.length === maxSessions) break;
        const session = parseSessionFile(file.filePath, config.root, maxTokensPerSession);
        if (session) sessions.push(session);
      }
      return { sessions };
    },
  };
}
