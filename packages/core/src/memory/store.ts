import { randomUUID } from "node:crypto";
import { redactContent } from "../redact.js";
import { decrypt, encrypt, type EncryptedBlob } from "./crypto.js";
import { EncryptedTable } from "./encrypted-table.js";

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

export class EncryptedMemoryStore extends EncryptedTable<Row> {
  constructor(dbPath: string, key: Buffer) {
    super(
      dbPath,
      key,
      "memories",
      `
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        blob TEXT NOT NULL,
        provenance TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_agent ON memories (agent_id, created_at DESC);
    `
    );
  }

  /** The row's stable metadata, so none of it can be altered either. */
  protected aad(row: Omit<Row, "blob">): string {
    return [row.id, row.agent_id, row.kind, row.provenance].join("\n");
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
    const row = { id: full.id, agent_id: full.agentId, kind: full.kind, provenance: full.provenance, created_at: full.createdAt };
    this.write(() =>
      this.db
        .prepare("INSERT INTO memories (id, agent_id, kind, blob, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(row.id, row.agent_id, row.kind, this.seal(row, full.content), row.provenance, row.created_at)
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

  /** Rows written before AAD binding was added decrypt without AAD; on that
      fallback path the row is migrated to the AAD-bound format so it
      authenticates next time. */
  protected override decryptRow(row: Row, key = this.key): string | null {
    const bound = super.decryptRow(row, key);
    if (bound !== null) return bound;
    let content: string;
    try {
      content = decrypt(JSON.parse(row.blob) as EncryptedBlob, key);
    } catch {
      return null;
    }
    try {
      this.db.prepare("UPDATE memories SET blob = ? WHERE id = ?").run(JSON.stringify(encrypt(content, key, this.aad(row))), row.id);
    } catch {
      /* migration is best-effort; the content is still returned */
    }
    return content;
  }

  /** Distinct agent ids present in the store — metadata only, nothing is decrypted. */
  agentIds(): string[] {
    const rows = this.db.prepare("SELECT DISTINCT agent_id FROM memories ORDER BY agent_id").all() as {
      agent_id: string;
    }[];
    return rows.map((row) => row.agent_id);
  }

  forget(id: string): boolean {
    return this.delete(id);
  }
}
