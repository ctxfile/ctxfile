import { randomUUID } from "node:crypto";
import { redactContent } from "../redact.js";
import { EncryptedTable } from "../memory/encrypted-table.js";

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

export class PlaybookLibrary extends EncryptedTable<Row> {
  constructor(dbPath: string, key: Buffer) {
    super(
      dbPath,
      key,
      "playbooks",
      `
      CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        blob TEXT NOT NULL,
        provenance TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_playbooks_created ON playbooks (created_at DESC);
    `
    );
  }

  protected aad(row: Omit<Row, "blob">): string {
    return [row.id, row.title, row.provenance, row.created_at].join("\n");
  }

  add(entry: Omit<PlaybookEntry, "id" | "createdAt">): PlaybookEntry {
    const full: PlaybookEntry = {
      id: randomUUID(),
      title: redactContent(entry.title).text.slice(0, 120),
      prompt: redactContent(entry.prompt).text,
      provenance: redactContent(entry.provenance).text,
      createdAt: new Date().toISOString(),
    };
    const row = { id: full.id, title: full.title, provenance: full.provenance, created_at: full.createdAt };
    this.write(() =>
      this.db
        .prepare("INSERT INTO playbooks (id, title, blob, provenance, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(row.id, row.title, this.seal(row, full.prompt), row.provenance, row.created_at)
    );
    return full;
  }

  /** Newest first; rows that fail authenticated decryption are skipped (fail closed). */
  list(): PlaybookEntry[] {
    const rows = this.db.prepare("SELECT * FROM playbooks ORDER BY created_at DESC, rowid DESC").all() as Row[];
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
    return this.delete(id);
  }
}
