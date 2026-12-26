import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { SessionDigest } from "../../engine/types.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

/**
 * OpenCode stores sessions in a WAL-mode SQLite DB at
 * `$XDG_DATA_HOME/opencode/opencode.db` (same XDG path on every OS;
 * `OPENCODE_DB` overrides, nightly channels use `opencode-<channel>.db`).
 * `session.directory` records the cwd each session ran in, which scopes the
 * global DB to this project; conversation text lives as JSON blobs in the
 * `message` (role) and `part` (text blocks) tables. We read a COPY of the DB
 * plus its WAL/SHM sidecars, read-only, never checkpointing.
 */

export interface OpenCodeConnectorOptions {
  /** Override for tests; defaults to $XDG_DATA_HOME/opencode or ~/.local/share/opencode. */
  dataDir?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
}

export function defaultDataDir(env: NodeJS.ProcessEnv): string {
  const xdg = env["XDG_DATA_HOME"]?.trim();
  const base = xdg ? xdg : path.join(os.homedir(), ".local", "share");
  return path.join(base, "opencode");
}

/** opencode.db preferred; nightly channels write opencode-<channel>.db. */
function findDbPath(dataDir: string, env: NodeJS.ProcessEnv): string | null {
  const override = env["OPENCODE_DB"]?.trim();
  if (override && override !== ":memory:") {
    const resolved = path.isAbsolute(override) ? override : path.join(dataDir, override);
    return existsSync(resolved) ? resolved : null;
  }
  const stable = path.join(dataDir, "opencode.db");
  if (existsSync(stable)) return stable;
  try {
    const candidate = readdirSync(dataDir)
      .filter((name) => name.startsWith("opencode") && name.endsWith(".db"))
      .sort()[0];
    return candidate ? path.join(dataDir, candidate) : null;
  } catch {
    return null;
  }
}

interface SessionRow {
  id: string;
  time_created: number | null;
  time_updated: number | null;
}

interface MessageRow {
  id: string;
  data: string;
  time_created: number | null;
}

interface PartRow {
  message_id: string;
  data: string;
}

function msToIso(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function createOpenCodeConnector(options: OpenCodeConnectorOptions = {}): Connector {
  const dataDir = options.dataDir ?? defaultDataDir(process.env);
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;

  return {
    name: "opencode-sessions",

    isEnabled(): boolean {
      return findDbPath(dataDir, process.env) !== null;
    },

    async snapshot({ config }) {
      const dbPath = findDbPath(dataDir, process.env);
      if (dbPath === null) return { sessions: [] };

      const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cb-opencode-"));
      const copyPath = path.join(tmpDir, "opencode.db");
      let db: Database.Database | null = null;
      try {
        copyFileSync(dbPath, copyPath);
        for (const suffix of ["-wal", "-shm"]) {
          if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, copyPath + suffix);
        }
        db = new Database(copyPath, { readonly: true });

        const root = config.root;
        // Compared letter by letter: in a LIKE pattern, my_app would match myXapp too.
        const below = `${root.replace(/\\/g, "/")}/`;
        const sessionRows = db
          .prepare(
            `SELECT s.id, s.time_created, s.time_updated FROM session s
             WHERE s.parent_id IS NULL
               AND (s.directory = ? OR substr(REPLACE(s.directory, '\\', '/'), 1, length(?)) = ?
                    OR s.project_id IN (SELECT p.id FROM project p WHERE p.worktree = ?))
             ORDER BY COALESCE(s.time_updated, s.time_created) DESC
             LIMIT ?`
          )
          .all(root, below, below, root, maxSessions) as SessionRow[];

        const messageStmt = db.prepare(
          "SELECT id, data, time_created FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC"
        );
        const partStmt = db.prepare(
          "SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id ASC"
        );

        const sessions: SessionDigest[] = [];
        for (const row of sessionRows) {
          // Text parts grouped per message; tool/reasoning/synthetic parts skipped.
          const textByMessage = new Map<string, string[]>();
          for (const part of partStmt.all(row.id) as PartRow[]) {
            try {
              const data = JSON.parse(part.data) as { type?: string; text?: string; synthetic?: boolean };
              if (data.type !== "text" || typeof data.text !== "string" || data.synthetic === true) continue;
              const list = textByMessage.get(part.message_id) ?? [];
              list.push(data.text);
              textByMessage.set(part.message_id, list);
            } catch {
              /* malformed part */
            }
          }

          const turns: Turn[] = [];
          for (const message of messageStmt.all(row.id) as MessageRow[]) {
            let data: { role?: string; time?: { created?: number } };
            try {
              data = JSON.parse(message.data) as { role?: string; time?: { created?: number } };
            } catch {
              continue;
            }
            if (data.role !== "user" && data.role !== "assistant") continue;
            const text = (textByMessage.get(message.id) ?? []).join("\n").trim();
            if (!text) continue;
            turns.push({
              role: data.role,
              text,
              timestamp: msToIso(data.time?.created) ?? msToIso(message.time_created),
            });
          }
          if (turns.length === 0) continue;
          sessions.push({
            source: "opencode",
            sessionId: row.id,
            startedAt: msToIso(row.time_created),
            lastActiveAt: turns[turns.length - 1]?.timestamp ?? msToIso(row.time_updated),
            turnCount: turns.length,
            digest: buildDigest(turns, maxTokensPerSession),
          });
        }
        return { sessions };
      } catch {
        // Schema drift or unreadable DB: no sessions, never a crashed snapshot.
        return { sessions: [] };
      } finally {
        db?.close();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}
