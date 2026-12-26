import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionDigest } from "../../engine/types.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";
import { readBytes, readFirstLine } from "./transcript.js";

/**
 * Codex CLI (OpenAI) writes date-partitioned rollout transcripts to
 * `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`. The first line
 * is a session_meta record whose `payload.cwd` scopes the session to a
 * project. Rollouts can grow to hundreds of MB, so we read only the head (to
 * scope) and a bounded tail (to digest) — never the whole file. Three format
 * generations coexist; the parser prefers modern `response_item` messages and
 * falls back to `event_msg` user/agent messages, deduplicating by source.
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

function sessionCwd(firstLine: string | null): string | null {
  if (firstLine === null) return null;
  try {
    const parsed = JSON.parse(firstLine) as {
      type?: string;
      payload?: { cwd?: string };
    };
    if (parsed.type === "session_meta" && typeof parsed.payload?.cwd === "string") {
      return parsed.payload.cwd;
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

function cleanUserText(text: string): string | null {
  const trimmed = text.trim();
  // Injected environment/instruction wrappers are context plumbing, not conversation.
  if (trimmed.startsWith("<environment_context>") || trimmed.startsWith("<user_instructions>")) return null;
  return trimmed.startsWith(USER_PREFIX) ? trimmed.slice(USER_PREFIX.length).trim() : trimmed;
}

export function parseCodexTurns(raw: string): Turn[] {
  const primary: Turn[] = []; // response_item messages (persisted in every modern mode)
  const fallback: Turn[] = []; // event_msg user/agent messages (legacy history modes)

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
        if (text) fallback.push({ role: "user", text, timestamp });
      } else if (payloadType === "agent_message" && typeof message === "string" && message.trim()) {
        fallback.push({ role: "assistant", text: message.trim(), timestamp });
      }
      continue;
    }

    if (payloadType !== "message") continue;
    const role = payload["role"];
    if (role !== "user" && role !== "assistant") continue; // skip developer/system
    const text = textFromCodexContent(payload["content"]);
    if (!text.trim()) continue;
    const cleaned = role === "user" ? cleanUserText(text) : text.trim();
    if (!cleaned) continue;
    primary.push({ role, text: cleaned, timestamp });
  }

  return primary.length > 0 ? primary : fallback;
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
      const candidates = walkRollouts(sessionsDir)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .filter((f) => {
          const cwd = sessionCwd(readFirstLine(f.filePath));
          return cwd !== null && (cwd === root || cwd.startsWith(`${root}${path.sep}`));
        })
        .slice(0, maxSessions);

      const sessions: SessionDigest[] = [];
      for (const file of candidates) {
        let turns: Turn[];
        try {
          turns = parseCodexTurns(readTailLines(file.filePath, maxTailBytes));
        } catch {
          continue;
        }
        if (turns.length === 0) continue;
        sessions.push({
          source: "codex",
          sessionId: path.basename(file.filePath, ".jsonl").replace(/^rollout-/, ""),
          startedAt: turns[0]?.timestamp ?? null,
          lastActiveAt: turns[turns.length - 1]?.timestamp ?? new Date(file.mtimeMs).toISOString(),
          turnCount: turns.length,
          digest: buildDigest(turns, maxTokensPerSession),
        });
      }
      return { sessions };
    },
  };
}
