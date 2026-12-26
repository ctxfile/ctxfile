import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { SessionDigest } from "../../engine/types.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

/**
 * Hermes Agent (NousResearch/hermes-agent) stores every conversation in one
 * global WAL-mode SQLite DB: `$HERMES_HOME/state.db` (default ~/.hermes).
 * Sessions carry `cwd` / `git_repo_root`, which is how we scope the global DB
 * to this project. The live DB is shared by gateway + CLI processes, so we
 * read a COPY (including -wal/-shm sidecars) and never touch the original.
 */

export interface HermesConnectorOptions {
  /** Override for tests; defaults to $HERMES_HOME, then ~/.hermes. */
  hermesHome?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

export function defaultHermesHome(env: NodeJS.ProcessEnv): string {
  const fromEnv = env["HERMES_HOME"]?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === "win32") {
    return path.join(env["LOCALAPPDATA"] ?? path.join(os.homedir(), "AppData", "Local"), "hermes");
  }
  return path.join(os.homedir(), ".hermes");
}

interface SessionRow {
  id: string;
  started_at: number | null;
  ended_at: number | null;
}

interface MessageRow {
  role: string;
  content: string | null;
  timestamp: number | null;
}

function epochToIso(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return new Date(seconds * 1000).toISOString();
}

export function createHermesConnector(options: HermesConnectorOptions = {}): Connector {
  const hermesHome = options.hermesHome ?? defaultHermesHome(process.env);
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;
  const dbPath = path.join(hermesHome, "state.db");

  return {
    name: "hermes-sessions",

    isEnabled(): boolean {
      return existsSync(dbPath);
    },

    async snapshot({ config }) {
      // Copy DB + WAL/SHM sidecars: Hermes runs WAL mode with concurrent
      // writers, and the newest rows live in the -wal until checkpointed.
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cb-hermes-"));
      const copyPath = path.join(tmpDir, "state.db");
      let db: Database.Database | null = null;
      try {
        copyFileSync(dbPath, copyPath);
        for (const suffix of ["-wal", "-shm"]) {
          if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, copyPath + suffix);
        }
        db = new Database(copyPath, { readonly: true });

        const root = config.root;
        // "/" on both sides, because cwd paths on Windows use "\". Compared letter
        // by letter: in a LIKE pattern, my_app would match myXapp too.
        const below = `${root.replace(/\\/g, "/")}/`;
        const sessionRows = db
          .prepare(
            `SELECT id, started_at, ended_at FROM sessions
             WHERE archived = 0
               AND (git_repo_root = ? OR cwd = ? OR substr(REPLACE(cwd, '\\', '/'), 1, length(?)) = ?)
             ORDER BY COALESCE(ended_at, started_at) DESC
             LIMIT ?`
          )
          .all(root, root, below, below, maxSessions) as SessionRow[];

        const messageStmt = db.prepare(
          `SELECT role, content, timestamp FROM messages
           WHERE session_id = ? AND active = 1 AND compacted = 0
             AND role IN ('user', 'assistant') AND content IS NOT NULL
           ORDER BY timestamp ASC, id ASC`
        );

        const sessions: SessionDigest[] = [];
        for (const row of sessionRows) {
          const turns: Turn[] = (messageStmt.all(row.id) as MessageRow[])
            .filter((m) => typeof m.content === "string" && m.content.trim() !== "")
            .map((m) => ({
              role: m.role,
              text: (m.content as string).trim(),
              timestamp: epochToIso(m.timestamp),
            }));
          if (turns.length === 0) continue;
          sessions.push({
            source: "hermes",
            sessionId: row.id,
            startedAt: epochToIso(row.started_at),
            lastActiveAt: turns[turns.length - 1]?.timestamp ?? epochToIso(row.ended_at),
            turnCount: turns.length,
            digest: buildDigest(turns, maxTokensPerSession),
          });
        }
        return { sessions };
      } catch {
        // Schema drift, locked copy, unreadable DB: no sessions, never a crash.
        return { sessions: [] };
      } finally {
        db?.close();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}
