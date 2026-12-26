import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";
import { newestSessions, readBytes, readFirstLine, sessionIdOr } from "./transcript.js";

/**
 * Codex CLI (OpenAI) writes date-partitioned rollout transcripts to
 * `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`. The first line
 * is a session_meta record whose `payload.cwd` scopes the session to a
 * project. Rollouts can grow to hundreds of MB, so we read only the head (to
 * scope) and a bounded tail (to digest) — never the whole file. Three format
 * generations coexist; the parser prefers modern `response_item` messages and
 * falls back to `event_msg` user/agent messages, deduplicating by source.
 * When the user goes back, a `thread_rolled_back` event says how many of their
 * turns are taken out again; the lines themselves stay in the file.
 */

export interface CodexConnectorOptions {
  /** Override for tests; defaults to $CODEX_HOME, then ~/.codex. */
  codexHome?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
  /** How much of a rollout's tail to parse (default 512 KiB). */
  maxTailBytes?: number;
}

export function defaultCodexHome(env: NodeJS.ProcessEnv): string {
  const fromEnv = env["CODEX_HOME"]?.trim();
  return fromEnv ? fromEnv : path.join(os.homedir(), ".codex");
}

/** The file's last maxBytes, aligned to the first complete line. */
function readTailLines(filePath: string, maxBytes: number): string {
  const size = statSync(filePath).size;
  const start = Math.max(0, size - maxBytes);
  let text = readBytes(filePath, start, Math.min(size, maxBytes));
  if (start > 0) {
    const nl = text.indexOf("\n");
    text = nl === -1 ? "" : text.slice(nl + 1);
  }
  return text;
}

function sessionMeta(firstLine: string | null): { cwd: string; id: unknown } | null {
  if (firstLine === null) return null;
  try {
    const parsed = JSON.parse(firstLine) as {
      type?: string;
      payload?: { cwd?: unknown; id?: unknown };
    };
    if (parsed.type === "session_meta" && typeof parsed.payload?.cwd === "string") {
      return { cwd: parsed.payload.cwd, id: parsed.payload.id };
    }
  } catch {
    /* unparseable header */
  }
  return null; // legacy bare headers carry no cwd: not scopeable, skip
}

interface ContentItem {
  type?: string;
  text?: string;
}

function textFromCodexContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as ContentItem[])
    .filter((c) => (c?.type === "input_text" || c?.type === "output_text") && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
}

const USER_PREFIX = "## My request for Codex:";

/** Texts Codex sends in the user's name: how they begin and end. */
const INJECTED = [
  ["<environment_context>", ""],
  ["<user_instructions>", ""],
  ["# AGENTS.md instructions", "</INSTRUCTIONS>"],
  ["<skill>", "</skill>"],
  ["<turn_aborted>", "</turn_aborted>"],
] as const;

function cleanUserText(text: string): string | null {
  const trimmed = text.trim();
  // Injected environment/instruction wrappers are context plumbing, not conversation.
  if (INJECTED.some(([start, end]) => trimmed.startsWith(start) && trimmed.endsWith(end))) return null;
  return trimmed.startsWith(USER_PREFIX) ? trimmed.slice(USER_PREFIX.length).trim() : trimmed;
}

interface Message extends Turn {
  /** response_item (persisted in every modern mode) or event_msg (legacy history modes). */
  from: "item" | "event";
}

/** Takes the user's last turns out, with all that followed them. */
function rollBack(messages: Message[], turns: unknown): void {
  if (typeof turns !== "number" || !Number.isInteger(turns) || turns < 1) return;
  const asked = messages.flatMap(({ role, from }, index) => (role === "user" ? [{ from, index }] : []));
  // An event is there for each turn the user began, while an item can also be a note by Codex.
  const events = asked.filter(({ from }) => from === "event");
  const began = events.length > 0 ? events : asked;
  // It can go back further than the part of the file that was read.
  let cut = began.at(-turns)?.index ?? 0;
  const before = messages[cut - 1];
  if (messages[cut]?.from === "event" && before?.role === "user" && before.from === "item") cut -= 1;
  messages.splice(cut);
}

export function parseCodexTurns(raw: string): Turn[] {
  const messages: Message[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const timestamp = typeof record["timestamp"] === "string" ? (record["timestamp"] as string) : null;
    // Modern lines wrap the item in `payload`; oldest legacy lines ARE the item.
    const payload = (record["payload"] ?? record) as Record<string, unknown>;
    const payloadType = payload["type"];

    if (record["type"] === "event_msg") {
      const message = payload["message"];
      if (payloadType === "user_message" && typeof message === "string") {
        const text = cleanUserText(message);
        if (text !== null) messages.push({ role: "user", text, timestamp, from: "event" });
      } else if (payloadType === "agent_message" && typeof message === "string") {
        messages.push({ role: "assistant", text: message.trim(), timestamp, from: "event" });
      } else if (payloadType === "thread_rolled_back") {
        rollBack(messages, payload["num_turns"]);
      }
      continue;
    }

    if (payloadType !== "message") continue;
    const role = payload["role"];
    if (role !== "user" && role !== "assistant") continue; // skip developer/system
    const text = textFromCodexContent(payload["content"]);
    const cleaned = role === "user" ? cleanUserText(text) : text.trim();
    if (cleaned === null) continue;
    messages.push({ role, text: cleaned, timestamp, from: "item" });
  }

  // One without text, like a picture, only counts when the user goes back.
  const said = messages.filter(({ text }) => text);
  const items = said.filter(({ from }) => from === "item");
  return (items.length > 0 ? items : said).map(({ role, text, timestamp }) => ({ role, text, timestamp }));
}

function walkRollouts(sessionsDir: string): { filePath: string; mtimeMs: number }[] {
  const files: { filePath: string; mtimeMs: number }[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          files.push({ filePath: full, mtimeMs: statSync(full).mtimeMs });
        } catch {
          /* vanished */
        }
      }
    }
  };
  walk(sessionsDir, 0);
  return files;
}

export function createCodexConnector(options: CodexConnectorOptions = {}): Connector {
  const codexHome = options.codexHome ?? defaultCodexHome(process.env);
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;
  const maxTailBytes = options.maxTailBytes ?? 512 * 1024;
  const sessionsDir = path.join(codexHome, "sessions");

  return {
    name: "codex-sessions",

    isEnabled(): boolean {
      return existsSync(sessionsDir);
    },

    async snapshot({ config }) {
      const root = config.root;
      const sessions = newestSessions(walkRollouts(sessionsDir), maxSessions, (file) => {
        const meta = sessionMeta(readFirstLine(file.filePath));
        if (!meta || (meta.cwd !== root && !meta.cwd.startsWith(`${root}${path.sep}`))) return null;
        const turns = parseCodexTurns(readTailLines(file.filePath, maxTailBytes));
        if (turns.length === 0) return null;
        return {
          source: "codex",
          sessionId: sessionIdOr(meta.id, path.basename(file.filePath, ".jsonl").replace(/^rollout-/, "")),
          startedAt: turns[0]?.timestamp ?? null,
          lastActiveAt: turns[turns.length - 1]?.timestamp ?? new Date(file.mtimeMs).toISOString(),
          turnCount: turns.length,
          digest: buildDigest(turns, maxTokensPerSession),
        };
      });
      return { sessions };
    },
  };
}
