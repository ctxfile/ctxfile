import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Connector } from "../types.js";
import type { Turn } from "./digest.js";
import {
  createTranscriptConnector,
  readFirstLine,
  textFromContent,
  type TranscriptFile,
} from "./transcript.js";

/**
 * OpenClaw keeps per-agent session transcripts at
 * `$OPENCLAW_STATE_DIR/agents/<agentId>/sessions/<sessionId>.jsonl`
 * (default state dir ~/.openclaw). Sessions are agent-global, not
 * project-scoped, so we match each transcript's header `cwd` against the
 * project root. Lines are a tree (`id`/`parentId`); we read in file order,
 * best-effort, keeping `message` entries with Anthropic-style content blocks
 * and skipping custom/compaction/branch bookkeeping.
 */

export interface OpenClawConnectorOptions {
  /** Override for tests; defaults to $OPENCLAW_STATE_DIR, then ~/.openclaw. */
  stateDir?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

function defaultStateDir(env: NodeJS.ProcessEnv): string {
  const explicit = env["OPENCLAW_STATE_DIR"]?.trim();
  if (explicit) return explicit;
  const home = env["OPENCLAW_HOME"]?.trim() || os.homedir();
  return path.join(home, ".openclaw");
}

interface OpenClawHeader {
  type?: string;
  id?: string;
  cwd?: string;
  timestamp?: string;
}

interface OpenClawEntry {
  type?: string;
  timestamp?: string;
  message?: { role?: string; content?: unknown };
}

function headerFor(filePath: string): OpenClawHeader | null {
  const line = readFirstLine(filePath);
  if (line === null) return null;
  try {
    const parsed = JSON.parse(line) as OpenClawHeader;
    return parsed.type === "session" ? parsed : null;
  } catch {
    return null;
  }
}

export function createOpenClawConnector(options: OpenClawConnectorOptions = {}): Connector {
  const stateDir = options.stateDir ?? defaultStateDir(process.env);
  const agentsDir = path.join(stateDir, "agents");

  return createTranscriptConnector(
    {
      name: "openclaw-sessions",
      source: "openclaw",

      isEnabled(): boolean {
        return existsSync(agentsDir);
      },

      listFiles(config): TranscriptFile[] {
        const root = config.root;
        const files: TranscriptFile[] = [];
        for (const agent of readdirSync(agentsDir, { withFileTypes: true })) {
          if (!agent.isDirectory()) continue;
          const sessionsDir = path.join(agentsDir, agent.name, "sessions");
          if (!existsSync(sessionsDir)) continue;
          for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
            // `.jsonl` only: this skips `.jsonl.bak` / `.jsonl.reset.*` /
            // `.jsonl.deleted.*` variants and the sessions.json index.
            if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
            const filePath = path.join(sessionsDir, entry.name);
            const header = headerFor(filePath);
            const cwd = header?.cwd;
            if (typeof cwd !== "string") continue;
            if (cwd !== root && !cwd.startsWith(`${root}${path.sep}`)) continue;
            try {
              files.push({
                filePath,
                sessionId: header?.id ?? path.basename(entry.name, ".jsonl"),
                mtimeMs: statSync(filePath).mtimeMs,
              });
            } catch {
              /* vanished between readdir and stat */
            }
          }
        }
        return files;
      },

      parseTurns(raw): Turn[] {
        const turns: Turn[] = [];
        for (const line of raw.split("\n")) {
          if (!line.trim()) continue;
          let entry: OpenClawEntry;
          try {
            entry = JSON.parse(line) as OpenClawEntry;
          } catch {
            continue;
          }
          // Skip the session header, extension state, compaction summaries,
          // and branch bookkeeping: only real messages become turns.
          if (entry.type !== "message") continue;
          const role = entry.message?.role;
          if (role !== "user" && role !== "assistant") continue; // toolResult etc.
          const text = textFromContent(entry.message?.content).trim();
          if (!text) continue;
          turns.push({
            role,
            text,
            timestamp: typeof entry.timestamp === "string" ? entry.timestamp : null,
          });
        }
        return turns;
      },
    },
    options
  );
}
