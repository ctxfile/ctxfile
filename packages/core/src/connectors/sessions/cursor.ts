import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { SessionDigest } from "../../engine/types.js";
import { hasNamesake } from "../../paths.js";
import type { Connector } from "../types.js";
import { buildDigest, type Turn } from "./digest.js";

export interface CursorConnectorOptions {
  /** ~/.cursor override (newer agent transcripts). */
  cursorHomeDir?: string;
  /** Application Support/Cursor/User override (classic state.vscdb). */
  cursorUserDir?: string;
  maxSessions?: number;
  maxTokensPerSession?: number;
  /** Opt-in only: read the GLOBAL composer DB (all Cursor chats across every
      project, not scoped to this one) when the project has no transcripts.
      Off by default so a project never ingests unrelated conversations. */
  includeGlobalComposer?: boolean;
}

// ~/.cursor/projects slug: leading separator stripped, the rest joined with
// "-" (verified against real ~/.cursor/projects entries). On Windows, Cursor
// drops the drive colon and lower-cases the drive letter, so "C:\proj" becomes
// "c-proj" (not "C--proj") — mirror that or the lookup dir won't exist.
export function encodeCursorProjectPath(root: string): string {
  return root
    .replace(/^([A-Za-z]):/, (_m, drive: string) => drive.toLowerCase())
    .replace(/^[/\\]+/, "")
    .replace(/[/\\]/g, "-");
}

export function defaultCursorUserDir(): string {
  switch (process.platform) {
    case "darwin":
      return path.join(os.homedir(), "Library", "Application Support", "Cursor", "User");
    case "win32":
      return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Cursor", "User");
    default:
      return path.join(os.homedir(), ".config", "Cursor", "User");
  }
}

interface TranscriptLine {
  role?: string;
  message?: { content?: { type?: string; text?: string }[] | string };
}

function parseTranscript(filePath: string): Turn[] {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const turns: Turn[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(line) as TranscriptLine;
    } catch {
      continue;
    }
    if (entry.role !== "user" && entry.role !== "assistant") continue;
    const content = entry.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter((b) => b?.type === "text" && typeof b.text === "string")
              .map((b) => b.text as string)
              .join("\n")
          : "";
    if (text.trim()) turns.push({ role: entry.role, text: text.trim(), timestamp: null });
  }
  return turns;
}

function transcriptSessions(
  cursorHomeDir: string,
  root: string,
  maxSessions: number,
  maxTokens: number
): SessionDigest[] {
  const transcriptsDir = path.join(cursorHomeDir, "projects", encodeCursorProjectPath(root), "agent-transcripts");
  if (!existsSync(transcriptsDir)) return [];
  // The transcripts don't say where they ran, so a shared folder name can't be told apart.
  if (hasNamesake(root)) {
    console.error("ctxfile: Cursor's chats are left out: another folder on this computer gets the same name in Cursor");
    return [];
  }

  const files: { filePath: string; id: string; mtimeMs: number }[] = [];
  for (const entry of readdirSync(transcriptsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(transcriptsDir, entry.name);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const filePath = path.join(dir, name);
      try {
        files.push({ filePath, id: entry.name, mtimeMs: statSync(filePath).mtimeMs });
      } catch {
        // unreadable transcript: skip
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const sessions: SessionDigest[] = [];
  for (const file of files.slice(0, maxSessions)) {
    const turns = parseTranscript(file.filePath);
    if (turns.length === 0) continue;
    sessions.push({
      source: "cursor",
      sessionId: file.id,
      startedAt: null,
      lastActiveAt: new Date(file.mtimeMs).toISOString(),
      turnCount: turns.length,
      digest: buildDigest(turns, maxTokens),
    });
  }
  return sessions;
}

interface ComposerHeader {
  bubbleId?: string;
  type?: number;
}

interface ComposerData {
  composerId?: string;
  createdAt?: number;
  fullConversationHeadersOnly?: ComposerHeader[];
}

function composerSessions(cursorUserDir: string, maxSessions: number, maxTokens: number): SessionDigest[] {
  const dbPath = path.join(cursorUserDir, "globalStorage", "state.vscdb");
  if (!existsSync(dbPath)) return [];

  // Read a COPY: Cursor may hold the live DB locked mid-write.
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cb-cursor-"));
  const copyPath = path.join(tmpDir, "state.vscdb");
  let db: Database.Database | null = null;
  try {
    copyFileSync(dbPath, copyPath);
    db = new Database(copyPath, { readonly: true });

    const rows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'").all() as {
      key: string;
      value: string;
    }[];

    const composers: ComposerData[] = [];
    for (const row of rows) {
      try {
        composers.push(JSON.parse(row.value) as ComposerData);
      } catch {
        // undocumented format; tolerate anything unparseable
      }
    }
    composers.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

    const bubbleText = db.prepare("SELECT value FROM cursorDiskKV WHERE key = ?");
    const sessions: SessionDigest[] = [];
    for (const composer of composers.slice(0, maxSessions)) {
      const headers = composer.fullConversationHeadersOnly;
      if (!composer.composerId || !Array.isArray(headers) || headers.length === 0) continue;
      const turns: Turn[] = [];
      for (const header of headers) {
        if (!header.bubbleId) continue;
        const row = bubbleText.get(`bubbleId:${composer.composerId}:${header.bubbleId}`) as
          | { value: string }
          | undefined;
        if (!row) continue;
        try {
          const bubble = JSON.parse(row.value) as { text?: string; type?: number };
          const text = bubble.text?.trim();
          if (text) turns.push({ role: (header.type ?? bubble.type) === 1 ? "user" : "assistant", text, timestamp: null });
        } catch {
          // skip malformed bubble
        }
      }
      if (turns.length === 0) continue;
      sessions.push({
        source: "cursor",
        sessionId: composer.composerId,
        startedAt: composer.createdAt ? new Date(composer.createdAt).toISOString() : null,
        lastActiveAt: null,
        turnCount: turns.length,
        // Global DB is not workspace-scoped; flag that in the digest.
        digest: `(workspace unverified)\n${buildDigest(turns, maxTokens)}`,
      });
    }
    return sessions;
  } catch {
    return [];
  } finally {
    db?.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function createCursorConnector(options: CursorConnectorOptions = {}): Connector {
  const cursorHomeDir = options.cursorHomeDir ?? path.join(os.homedir(), ".cursor");
  const cursorUserDir = options.cursorUserDir ?? defaultCursorUserDir();
  const maxSessions = options.maxSessions ?? 3;
  const maxTokensPerSession = options.maxTokensPerSession ?? 2_000;
  const includeGlobalComposer = options.includeGlobalComposer ?? false;

  return {
    name: "cursor-sessions",

    isEnabled(): boolean {
      return existsSync(cursorHomeDir) || (includeGlobalComposer && existsSync(cursorUserDir));
    },

    async snapshot({ config }) {
      // Workspace-scoped transcripts are authoritative and project-specific.
      const fromTranscripts = transcriptSessions(cursorHomeDir, config.root, maxSessions, maxTokensPerSession);
      if (fromTranscripts.length > 0) return { sessions: fromTranscripts };
      // The global composer DB is NOT project-scoped: it holds every Cursor
      // chat across all projects. Only read it when explicitly opted in, so a
      // project with no transcripts never ingests unrelated conversations.
      if (!includeGlobalComposer) return { sessions: [] };
      return { sessions: composerSessions(cursorUserDir, Math.min(2, maxSessions), maxTokensPerSession) };
    },
  };
}
