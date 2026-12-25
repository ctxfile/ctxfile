import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Connector } from "../types.js";
import type { Turn } from "./digest.js";
import { createTranscriptConnector, textFromContent, type TranscriptFile } from "./transcript.js";

/**
 * Gemini CLI records every session automatically under
 * `~/.gemini/tmp/<projectId>/chats/`. The projectId scheme changed over time
 * (sha256 of the root path, later a registry short id), so we ENUMERATE all
 * project dirs and match each session's own metadata (`directories`,
 * `projectHash`) against the target root instead of computing a lookup.
 * Formats: current append-only .jsonl (metadata first line, `$set`/`$rewindTo`
 * control records) and the legacy monolithic .json with `messages: []`.
 */

export interface GeminiConnectorOptions {
  /** Override for tests; defaults to ~/.gemini. */
  geminiHome?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

interface GeminiMessage {
  type?: string;
  content?: unknown;
  timestamp?: string;
}

interface GeminiMeta {
  sessionId?: string;
  projectHash?: string;
  directories?: string[];
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** First JSON value in the file: the metadata line (.jsonl) or the whole object (.json). */
function readMeta(filePath: string): GeminiMeta | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    const firstLine = raw.slice(0, raw.indexOf("\n") === -1 ? raw.length : raw.indexOf("\n"));
    const parsed: unknown = JSON.parse(filePath.endsWith(".json") ? raw : firstLine);
    if (parsed !== null && typeof parsed === "object") return parsed as GeminiMeta;
    return null;
  } catch {
    return null;
  }
}

function matchesRoot(meta: GeminiMeta | null, dirName: string, root: string): boolean {
  if (meta?.directories?.some((d) => path.resolve(d) === root)) return true;
  const rootHash = sha256Hex(root);
  if (meta?.projectHash === rootHash) return true;
  return dirName === rootHash;
}

function recordToTurn(record: GeminiMessage): Turn | null {
  if (record.type !== "user" && record.type !== "gemini") return null;
  const content = record.content;
  const text = (Array.isArray(content)
    ? textFromContent(content)
    : typeof content === "string"
      ? content
      : content !== null && typeof content === "object" && typeof (content as { text?: unknown }).text === "string"
        ? ((content as { text: string }).text)
        : ""
  ).trim();
  if (!text) return null;
  return {
    role: record.type === "gemini" ? "assistant" : "user",
    text,
    timestamp: typeof record.timestamp === "string" ? record.timestamp : null,
  };
}

export function createGeminiConnector(options: GeminiConnectorOptions = {}): Connector {
  const geminiHome = options.geminiHome ?? path.join(os.homedir(), ".gemini");
  const tmpDir = path.join(geminiHome, "tmp");

  return createTranscriptConnector(
    {
      name: "gemini-sessions",
      source: "gemini-cli",

      isEnabled(): boolean {
        return existsSync(tmpDir);
      },

      listFiles(config): TranscriptFile[] {
        const files: TranscriptFile[] = [];
        for (const project of readdirSync(tmpDir, { withFileTypes: true })) {
          if (!project.isDirectory()) continue;
          const chatsDir = path.join(tmpDir, project.name, "chats");
          if (!existsSync(chatsDir)) continue;
          // Top level only: nested dirs hold subagent sidechains.
          for (const entry of readdirSync(chatsDir, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            if (!entry.name.endsWith(".jsonl") && !entry.name.endsWith(".json")) continue;
            const filePath = path.join(chatsDir, entry.name);
            const meta = readMeta(filePath);
            if (!matchesRoot(meta, project.name, config.root)) continue;
            try {
              files.push({
                filePath,
                sessionId: meta?.sessionId ?? path.basename(entry.name, path.extname(entry.name)),
                mtimeMs: statSync(filePath).mtimeMs,
              });
            } catch {
              // vanished between readdir and stat: skip
            }
          }
        }
        return files;
      },

      parseTurns(raw): Turn[] {
        // Legacy monolithic .json: one object with a messages array.
        const trimmed = raw.trim();
        if (trimmed.startsWith("{") && !trimmed.includes("\n{")) {
          try {
            const obj = JSON.parse(trimmed) as { messages?: GeminiMessage[] };
            if (Array.isArray(obj.messages)) {
              return obj.messages.map(recordToTurn).filter((t): t is Turn => t !== null);
            }
          } catch {
            /* fall through to line scan */
          }
        }
        const turns: Turn[] = [];
        for (const line of raw.split("\n")) {
          if (!line.trim()) continue;
          let record: GeminiMessage & Record<string, unknown>;
          try {
            record = JSON.parse(line) as GeminiMessage & Record<string, unknown>;
          } catch {
            continue;
          }
          // Skip the metadata first line and $set/$rewindTo control records.
          if ("$set" in record || "$rewindTo" in record) continue;
          const turn = recordToTurn(record);
          if (turn) turns.push(turn);
        }
        return turns;
      },
    },
    options
  );
}
