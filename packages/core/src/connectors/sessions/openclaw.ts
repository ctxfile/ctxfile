import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Connector } from "../types.js";
import type { Turn } from "./digest.js";
import {
  createTranscriptConnector,
  readFirstLine,
  sessionIdOr,
  textFromContent,
  type TranscriptFile,
} from "./transcript.js";

/**
 * OpenClaw keeps per-agent session transcripts at
 * `$OPENCLAW_STATE_DIR/agents/<agentId>/sessions/<sessionId>.jsonl`
 * (default state dir ~/.openclaw). Sessions are agent-global, not
 * project-scoped, so we match each transcript's header `cwd` against the
 * project root. Lines are a tree (`id`/`parentId`): the conversation is the
 * way from the last entry, or from where a `leaf` entry points, back to the
 * start. Of those we keep `message` entries with Anthropic-style content
 * blocks and skip custom/compaction/branch bookkeeping.
 */

export interface OpenClawConnectorOptions {
  /** Override for tests; defaults to $OPENCLAW_STATE_DIR, then ~/.openclaw. */
  stateDir?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

export function defaultStateDir(env: NodeJS.ProcessEnv): string {
  const explicit = env["OPENCLAW_STATE_DIR"]?.trim();
  if (explicit) return explicit;
  const home = env["OPENCLAW_HOME"]?.trim() || os.homedir();
  return path.join(home, ".openclaw");
}

interface OpenClawHeader {
  type?: string;
  id?: unknown;
  cwd?: string;
  timestamp?: string;
}

interface OpenClawEntry {
  type?: string;
  id?: string;
  parentId?: string | null;
  /** Of a `leaf` entry: where the conversation went back to. */
  targetId?: string | null;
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

/** What belongs to the conversation as it is now, without the ways it left; everything where entries don't say what they follow. */
function currentBranch(entries: OpenClawEntry[]): OpenClawEntry[] {
  if (entries.every(({ parentId }) => parentId === undefined)) return entries;
  const byId = new Map<string, OpenClawEntry>();
  const before = (entry: OpenClawEntry) => (entry.type === "leaf" ? entry.targetId : entry.parentId);
  let next: string | null | undefined;
  for (const entry of entries) {
    if (typeof entry.id !== "string") continue;
    byId.set(entry.id, entry);
    next = entry.type === "leaf" ? before(entry) : entry.id;
  }
  const branch = new Set<OpenClawEntry>();
  while (typeof next === "string") {
    const entry = byId.get(next);
    if (!entry || branch.has(entry)) break;
    branch.add(entry);
    next = before(entry);
  }
  return entries.filter((entry) => branch.has(entry));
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
                sessionId: sessionIdOr(header?.id, path.basename(entry.name, ".jsonl")),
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
        const entries: OpenClawEntry[] = [];
        for (const line of raw.split("\n")) {
          if (!line.trim()) continue;
          try {
            const entry = JSON.parse(line) as OpenClawEntry;
            if (entry.type !== "session") entries.push(entry);
          } catch {
            continue;
          }
        }
        const turns: Turn[] = [];
        for (const entry of currentBranch(entries)) {
          // Skip extension state, compaction summaries,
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
