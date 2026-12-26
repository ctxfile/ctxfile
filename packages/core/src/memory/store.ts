import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { redactContent } from "../redact.js";
import { decrypt, encrypt, type EncryptedBlob } from "./crypto.js";

export interface MemoryEntry {
  id: string;
  agentId: string;
  kind: "fact" | "decision" | "preference";
  content: string;
  /** Who/what wrote this entry — mandatory provenance (§8b). */
  provenance: string;
  createdAt: string;
}

interface Row {
  id: string;
  agent_id: string;
  kind: string;
  blob: string;
  provenance: string;
  created_at: string;
}

/** AAD binding each ciphertext to its row's stable metadata, so a ciphertext
    cannot be relocated to another row or have its id/agent/kind/provenance
    altered without failing authentication. */
function memoryAad(fields: { id: string; agentId: string; kind: string; provenance: string }): string {
  return [fields.id, fields.agentId, fields.kind, fields.provenance].join("\n");
}

export class EncryptedMemoryStore {
  private readonly db: Database.Database;

  constructor(
    dbPath: string,
    private readonly key: Buffer
  ) {
    if (key.length !== 32) throw new Error("memory key must be 32 bytes");
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        blob TEXT NOT NULL,
        provenance TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_agent ON memories (agent_id, created_at DESC);
    `);
  }

  remember(entry: Omit<MemoryEntry, "id" | "createdAt">): MemoryEntry {
    // Redact before storing so no path (tool or direct API) can persist a
    // secret in cleartext-recallable form — e.g. an agent tricked by prompt
    // injection into "remembering" an API key.
    const full: MemoryEntry = {
      ...entry,
      content: redactContent(entry.content).text,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO memories (id, agent_id, kind, blob, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(
        full.id,
        full.agentId,
        full.kind,
        JSON.stringify(
          encrypt(full.content, this.key, memoryAad({ id: full.id, agentId: full.agentId, kind: full.kind, provenance: full.provenance }))
        ),
        full.provenance,
        full.createdAt
      );
    return full;
  }

  recall(agentId: string, query: string, limit = 10): MemoryEntry[] {
    // v1 ranking: decrypt agent-scoped entries newest-first and filter by
    // case-insensitive substring; embeddings come later.
    const rows = this.db
      .prepare("SELECT * FROM memories WHERE agent_id = ? ORDER BY created_at DESC, rowid DESC")
      .all(agentId) as Row[];
    const needle = query.trim().toLowerCase();
    const results: MemoryEntry[] = [];
    for (const row of rows) {
      if (results.length >= limit) break;
      const content = this.decryptRow(row);
      if (content === null) continue; // wrong key, tampered metadata, or corrupt row: fail closed
      if (needle && !content.toLowerCase().includes(needle)) continue;
      results.push({
        id: row.id,
        agentId: row.agent_id,
        kind: row.kind as MemoryEntry["kind"],
        content,
        provenance: row.provenance,
        createdAt: row.created_at,
      });
    }
    return results;
  }

  /** Whether this key is the right one: it opens at least one entry, or there is none yet. */
  readable(): boolean {
    const rows = this.db.prepare("SELECT * FROM memories").all() as Row[];
    return rows.length === 0 || rows.some((row) => this.decryptRow(row) !== null);
  }

  /** Decrypts a memory row. Rows written before AAD binding was added decrypt
      without AAD; on that fallback path the row is migrated to the AAD-bound
      format so it authenticates next time. Returns null if truly unreadable
      (wrong key, tampered, or corrupt) so the caller fails closed. */
  private decryptRow(row: Row): string | null {
    let blob: EncryptedBlob;
    try {
      blob = JSON.parse(row.blob) as EncryptedBlob;
    } catch {
      return null;
    }
    const aad = memoryAad({ id: row.id, agentId: row.agent_id, kind: row.kind, provenance: row.provenance });
    try {
      return decrypt(blob, this.key, aad);
    } catch {
      // Legacy (pre-AAD) row: try the unbound form, then migrate on success.
      let content: string;
      try {
        content = decrypt(blob, this.key);
      } catch {
        return null;
      }
      try {
        this.db.prepare("UPDATE memories SET blob = ? WHERE id = ?").run(JSON.stringify(encrypt(content, this.key, aad)), row.id);
      } catch {
        /* migration is best-effort; the content is still returned */
      }
      return content;
    }
  }

  /** Distinct agent ids present in the store — metadata only, nothing is decrypted. */
  agentIds(): string[] {
    const rows = this.db.prepare("SELECT DISTINCT agent_id FROM memories ORDER BY agent_id").all() as {
      agent_id: string;
    }[];
    return rows.map((row) => row.agent_id);
  }

  forget(id: string): boolean {
    return this.db.prepare("DELETE FROM memories WHERE id = ?").run(id).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
