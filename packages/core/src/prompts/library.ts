import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { redactContent } from "../redact.js";
import { decrypt, encrypt, type EncryptedBlob } from "../memory/crypto.js";

/**
 * The Playbook library: reusable prompts DISTILLED BY AN AI from the user's
 * own sessions and transcripts (never hand-authored into shape by us). Same
 * storage discipline as EncryptedMemoryStore: encrypted at rest (AES-256-GCM, key in
 * the OS keychain), AAD-bound to row metadata, redacted before write,
 * provenance mandatory.
 */

export interface PlaybookEntry {
  id: string;
  /** Short human label; plaintext so lists and MCP prompt pickers work
      without decrypting every row. Redacted like all stored text. */
  title: string;
  /** The reusable prompt body (encrypted at rest). */
  prompt: string;
  /** Where it came from: thread/sessions distilled and by which model. Plaintext like the title, and redacted. */
  provenance: string;
  createdAt: string;
}

interface Row {
  id: string;
  title: string;
  blob: string;
  provenance: string;
  created_at: string;
}

function playbookAad(fields: { id: string; title: string; provenance: string; createdAt: string }): string {
  return [fields.id, fields.title, fields.provenance, fields.createdAt].join("\n");
}

export class PlaybookLibrary {
  private readonly db: Database.Database;

  constructor(
    dbPath: string,
    private readonly key: Buffer
  ) {
    if (key.length !== 32) throw new Error("playbook key must be 32 bytes");
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        blob TEXT NOT NULL,
        provenance TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_playbooks_created ON playbooks (created_at DESC);
    `);
  }

  add(entry: Omit<PlaybookEntry, "id" | "createdAt">): PlaybookEntry {
    const full: PlaybookEntry = {
      id: randomUUID(),
      title: redactContent(entry.title).text.slice(0, 120),
      prompt: redactContent(entry.prompt).text,
      provenance: redactContent(entry.provenance).text,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO playbooks (id, title, blob, provenance, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(
        full.id,
        full.title,
        JSON.stringify(
          encrypt(full.prompt, this.key, playbookAad({ id: full.id, title: full.title, provenance: full.provenance, createdAt: full.createdAt }))
        ),
        full.provenance,
        full.createdAt
      );
    return full;
  }

  /** Newest first; rows that fail authenticated decryption are skipped (fail closed). */
  list(): PlaybookEntry[] {
    const rows = this.db.prepare("SELECT * FROM playbooks ORDER BY created_at DESC").all() as Row[];
    const entries: PlaybookEntry[] = [];
    for (const row of rows) {
      const prompt = this.decryptRow(row);
      if (prompt === null) continue;
      entries.push({ id: row.id, title: row.title, prompt, provenance: row.provenance, createdAt: row.created_at });
    }
    return entries;
  }

  get(id: string): PlaybookEntry | null {
    const row = this.db.prepare("SELECT * FROM playbooks WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    const prompt = this.decryptRow(row);
    if (prompt === null) return null;
    return { id: row.id, title: row.title, prompt, provenance: row.provenance, createdAt: row.created_at };
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM playbooks WHERE id = ?").run(id).changes > 0;
  }

  /** Whether this key is the right one: it opens at least one playbook, or there is none yet. */
  readable(): boolean {
    const rows = this.db.prepare("SELECT * FROM playbooks").all() as Row[];
    return rows.length === 0 || rows.some((row) => this.decryptRow(row) !== null);
  }

  private decryptRow(row: Row): string | null {
    try {
      const blob = JSON.parse(row.blob) as EncryptedBlob;
      return decrypt(blob, this.key, playbookAad({ id: row.id, title: row.title, provenance: row.provenance, createdAt: row.created_at }));
    } catch {
      return null;
    }
  }

  close(): void {
    this.db.close();
  }
}
