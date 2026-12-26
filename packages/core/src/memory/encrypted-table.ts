import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { decrypt, encrypt, keyName, type EncryptedBlob } from "./crypto.js";
import { KeyUnavailableError } from "./keychain.js";

export interface EncryptedRow {
  id: string;
  blob: string;
}

/**
 * One file with one table of encrypted entries, all with the same key. Two
 * programs can hold different keys, when only one of them can use the
 * keychain. So the key is checked together with each write, not only when the
 * file is opened.
 */
export abstract class EncryptedTable<Row extends EncryptedRow> {
  protected readonly db: Database.Database;

  protected constructor(
    dbPath: string,
    protected readonly key: Buffer,
    private readonly table: "memories" | "playbooks",
    createTable: string
  ) {
    if (key.length !== 32) throw new Error("encryption key must be 32 bytes");
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(createTable);
    this.db.exec("CREATE TABLE IF NOT EXISTS key_name (only_one INTEGER PRIMARY KEY CHECK (only_one = 1), name TEXT NOT NULL)");
  }

  /** Binds a ciphertext to its row, so that it can't be moved to another one. */
  protected abstract aad(row: Omit<Row, "blob">): string;

  private rows(): Row[] {
    return this.db.prepare(`SELECT * FROM ${this.table}`).all() as Row[];
  }

  /** null when the entry can't be read: wrong key, changed, or damaged. */
  protected decryptRow(row: Row, key = this.key): string | null {
    try {
      return decrypt(JSON.parse(row.blob) as EncryptedBlob, key, this.aad(row));
    } catch {
      return null;
    }
  }

  protected seal(row: Omit<Row, "blob">, text: string): string {
    return JSON.stringify(encrypt(text, this.key, this.aad(row)));
  }

  /** Whether this key is the right one: it opens at least one entry, or there is none yet. */
  readable(): boolean {
    const rows = this.rows();
    return rows.length === 0 || rows.some((row) => this.decryptRow(row) !== null);
  }

  /** Whether this key opens every entry. */
  complete(): boolean {
    return this.rows().every((row) => this.decryptRow(row) !== null);
  }

  /** Runs `work` unless another program has stored something with another key
      since this one opened the file. Also keeps the name of the key, which
      says where to look for it and nothing about it. */
  protected write<T>(work: () => T): T {
    return this.db
      .transaction(() => {
        if (!this.readable()) throw new KeyUnavailableError("Another ctxfile has just stored something with another key. Try again in a moment.");
        this.db.prepare("INSERT OR REPLACE INTO key_name (only_one, name) VALUES (1, ?)").run(keyName(this.key));
        return work();
      })
      .immediate();
  }

  /** Takes over the entries that only `other` opens: earlier versions could
      write one file with two keys. Returns how many there were. */
  adopt(other: Buffer): number {
    return this.db
      .transaction(() => {
        let adopted = 0;
        for (const row of this.rows()) {
          const text = this.decryptRow(row) === null ? this.decryptRow(row, other) : null;
          if (text === null) continue;
          this.db.prepare(`UPDATE ${this.table} SET blob = ? WHERE id = ?`).run(this.seal(row, text), row.id);
          adopted += 1;
        }
        return adopted;
      })
      .immediate();
  }

  protected delete(id: string): boolean {
    return this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
