import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import type { ResolvedConfig } from "../../config.js";
import type { SessionDigest } from "../../engine/types.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

/**
 * Shared harness for file-based session connectors. Every supported tool
 * reduces to the same loop: find this project's recent transcript files,
 * parse each into user/assistant turns, digest, redact. Adapters supply the
 * tool-specific parts; the harness owns ordering, capping, per-file fault
 * isolation, and the SessionDigest shape.
 */

export interface TranscriptFile {
  filePath: string;
  sessionId: string;
  mtimeMs: number;
}

export interface TranscriptAdapter {
  /** Connector name shown in meta.connectors, e.g. "codex-sessions". */
  name: string;
  /** SessionDigest.source label, e.g. "codex". */
  source: string;
  isEnabled(config: ResolvedConfig): boolean;
  /** Candidate transcript files for this project; may throw (harness catches). */
  listFiles(config: ResolvedConfig): TranscriptFile[];
  /** Parse one transcript's raw text into ordered turns; tolerate garbage. */
  parseTurns(raw: string): Turn[];
}

export interface TranscriptConnectorOptions {
  maxSessions?: number;
  maxTokensPerSession?: number;
}

export function createTranscriptConnector(
  adapter: TranscriptAdapter,
  options: TranscriptConnectorOptions = {}
): Connector {
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;

  return {
    name: adapter.name,

    isEnabled(config): boolean {
      try {
        return adapter.isEnabled(config);
      } catch {
        return false;
      }
    },

    async snapshot({ config }) {
      const files = adapter
        .listFiles(config)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, maxSessions);

      const sessions: SessionDigest[] = [];
      for (const file of files) {
        let turns: Turn[];
        try {
          turns = adapter.parseTurns(readFileSync(file.filePath, "utf8"));
        } catch {
          continue; // unreadable/corrupt transcript: skip, never fail the run
        }
        if (turns.length === 0) continue;
        sessions.push({
          source: adapter.source,
          sessionId: file.sessionId,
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

/** Reads a byte range without loading the file (transcripts can be huge). */
export function readBytes(filePath: string, start: number, length: number): string {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** First line of a file (up to maxBytes), or null if unreadable. */
export function readFirstLine(filePath: string, maxBytes = 16 * 1024): string | null {
  try {
    const head = readBytes(filePath, 0, maxBytes);
    const nl = head.indexOf("\n");
    return nl === -1 ? head : head.slice(0, nl);
  } catch {
    return null;
  }
}

/** Extracts plain text from the string-or-blocks content shapes most tools use. */
export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === "string") return block;
        if (block !== null && typeof block === "object") {
          const rec = block as Record<string, unknown>;
          if (typeof rec["text"] === "string") return rec["text"];
        }
        return "";
      })
      .filter((s) => s !== "")
      .join("\n");
  }
  return "";
}
