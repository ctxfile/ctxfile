import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionDigest } from "../../engine/types.js";
import { isWithin } from "../../paths.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";
import { currentBranch, modifiedAt } from "./transcript.js";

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
  uuid?: string;
  /** The line this one follows. */
  parentUuid?: string | null;
  /** The same after Claude Code shortened a long chat, where the chain starts anew. */
  logicalParentUuid?: string;
  isSidechain?: boolean;
  /** Written by Claude Code in the user's name. */
  isMeta?: boolean;
  isCompactSummary?: boolean;
  timestamp?: unknown;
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

function isMessage(entry: TranscriptLine): entry is TranscriptLine & { type: "user" | "assistant" } {
  return (entry.type === "user" || entry.type === "assistant") && !entry.isSidechain;
}

/** The conversation as it is now, without the ways the user left; everything where lines don't say what they follow. */
function conversation(entries: TranscriptLine[]): TranscriptLine[] {
  if (entries.every(({ parentUuid }) => parentUuid === undefined)) return entries;
  return currentBranch(entries, {
    id: ({ uuid }) => uuid,
    before: ({ parentUuid, logicalParentUuid }) => parentUuid ?? logicalParentUuid,
    last: entries.filter((entry) => isMessage(entry) && typeof entry.uuid === "string").at(-1)?.uuid,
  });
}

/** What was said in a line, without what Claude Code added to the user's words. */
function said({ type, message }: TranscriptLine): string {
  const text = extractText(message?.content);
  return (type === "user" ? text.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/gi, "") : text).trim();
}

/** Null for a transcript without messages, and for one that ran elsewhere: /x/my-app and /x/my.app share a folder. */
function parseSessionFile(filePath: string, root: string, maxTokens: number): SessionDigest | null {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const entries: TranscriptLine[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as TranscriptLine | null;
      if (entry !== null && typeof entry === "object") entries.push(entry);
    } catch {
      continue; // tolerate corrupt/partial lines
    }
  }
  const startedIn = entries.find(({ cwd }) => typeof cwd === "string")?.cwd;
  if (startedIn === undefined || !isWithin(startedIn, root)) return null;

  const turns: Turn[] = [];
  for (const entry of conversation(entries)) {
    // The format is internal to Claude Code and mixes many line types
    // (last-prompt, mode, bridge-session, hook attachments, ...). Only
    // user/assistant message lines matter; skip subagent sidechains.
    if (!isMessage(entry) || entry.isMeta || entry.isCompactSummary) continue;
    const text = said(entry);
    if (!text) continue;
    turns.push({ role: entry.type, text, timestamp: typeof entry.timestamp === "string" ? entry.timestamp : null });
  }
  if (turns.length === 0) return null;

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
        .flatMap((name) => {
          const filePath = path.join(projectDir, name);
          const mtimeMs = modifiedAt(filePath);
          return mtimeMs === null ? [] : [{ filePath, mtimeMs }];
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
