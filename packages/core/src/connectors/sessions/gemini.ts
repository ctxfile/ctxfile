import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Connector } from "../types.js";
import type { Turn } from "./digest.js";
import { createTranscriptConnector, readBytes, readFirstLine, sessionIdOr, textFromContent, type TranscriptFile } from "./transcript.js";

/**
 * Gemini CLI records every session automatically under
 * `~/.gemini/tmp/<projectId>/chats/`. The projectId scheme changed over time
 * (sha256 of the root path, later a registry short id), so we ENUMERATE all
 * project dirs and match each session's own metadata (`directories`,
 * `projectHash`) against the target root instead of computing a lookup.
 * Formats: current append-only .jsonl (metadata first line, then messages, of
 * which a later one with the same id replaces the earlier, and the control
 * records `$set`, `$patch` and `$rewindTo`, which removes a message and all
 * after it) and the legacy monolithic .json with `messages: []`.
 * Of a chat only the metadata is read until it is known to be this project's.
 */

export interface GeminiConnectorOptions {
  /** Override for tests; defaults to ~/.gemini. */
  geminiHome?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

interface GeminiMessage {
  id?: string;
  type?: string;
  content?: unknown;
  timestamp?: string;
}

interface GeminiPatch extends Pick<GeminiMessage, "id" | "content"> {
  updates?: Pick<GeminiMessage, "id" | "content">[];
  removeIds?: string[];
}

interface GeminiRecord extends GeminiMessage {
  $set?: { messages?: GeminiMessage[] };
  $patch?: GeminiPatch;
  $rewindTo?: string;
}

interface GeminiMeta {
  sessionId?: unknown;
  projectHash?: unknown;
  directories?: unknown;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const LEGACY_HEAD_BYTES = 4 * 1024;

/** What a legacy .json says before its messages, as an object of its own. */
function legacyHead(filePath: string): string {
  const head = readBytes(filePath, 0, LEGACY_HEAD_BYTES);
  const messages = head.search(/,?\s*"messages"\s*:/);
  return messages === -1 ? head : `${head.slice(0, messages)}}`;
}

/** The metadata line (.jsonl), or what stands before the messages (.json). */
function readMeta(filePath: string): GeminiMeta | null {
  try {
    const parsed: unknown = JSON.parse(filePath.endsWith(".json") ? legacyHead(filePath) : (readFirstLine(filePath) ?? ""));
    if (parsed !== null && typeof parsed === "object") return parsed as GeminiMeta;
    return null;
  } catch {
    return null;
  }
}

function matchesRoot(meta: GeminiMeta | null, dirName: string, root: string): boolean {
  const directories: unknown[] = Array.isArray(meta?.directories) ? meta.directories : [];
  if (directories.some((d) => typeof d === "string" && path.resolve(d) === root)) return true;
  const rootHash = sha256Hex(root);
  if (meta?.projectHash === rootHash) return true;
  return dirName === rootHash;
}

/** The messages of an append-only file as they are in the end. */
class GeminiHistory {
  /** One without an id is its own key, so nothing replaces or removes it by mistake. */
  private readonly messages = new Map<unknown, GeminiMessage>();

  add(record: GeminiRecord): void {
    if (typeof record.$rewindTo === "string") this.rewind(record.$rewindTo);
    else if (record.$patch) this.patch(record.$patch);
    else if (record.$set) {
      if (!Array.isArray(record.$set.messages)) return;
      this.messages.clear();
      for (const message of record.$set.messages) this.add(message);
    } else if (typeof record.type === "string") this.messages.set(record.id ?? record, record);
  }

  /** Takes a message out with all after it. When it isn't there, nobody can tell what was taken out, so everything goes. */
  private rewind(id: string): void {
    const ids = [...this.messages.keys()];
    for (const gone of ids.slice(Math.max(0, ids.indexOf(id)))) this.messages.delete(gone);
  }

  private patch({ updates, removeIds, ...own }: GeminiPatch): void {
    for (const { id, content } of [own, ...(Array.isArray(updates) ? updates : [])]) {
      const message = this.messages.get(id);
      if (message && content !== undefined) this.messages.set(id, { ...message, content });
    }
    for (const id of Array.isArray(removeIds) ? removeIds : []) this.messages.delete(id);
  }

  turns(): Turn[] {
    return [...this.messages.values()].map(recordToTurn).filter((turn): turn is Turn => turn !== null);
  }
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
                sessionId: sessionIdOr(meta?.sessionId, path.basename(entry.name, path.extname(entry.name))),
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
        const history = new GeminiHistory();
        for (const line of raw.split("\n")) {
          if (!line.trim()) continue;
          try {
            history.add(JSON.parse(line) as GeminiRecord);
          } catch {
            continue; // a line cut off, or something new
          }
        }
        return history.turns();
      },
    },
    options
  );
}
