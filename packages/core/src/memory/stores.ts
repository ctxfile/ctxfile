import { existsSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { PlaybookLibrary } from "../prompts/library.js";
import { getOrCreateKey, type KeyOptions } from "./keychain.js";
import { EncryptedMemoryStore } from "./store.js";

const TABLES = { "memory.db": "memories", "playbooks.db": "playbooks" } as const;

function holdsRows(dir: string, file: keyof typeof TABLES): boolean {
  const dbPath = path.join(dir, file);
  if (!existsSync(dbPath)) return false;
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLES[file])) return false;
    return db.prepare(`SELECT 1 FROM ${TABLES[file]} LIMIT 1`).get() !== undefined;
  } catch {
    return true; // unreadable is not empty: a new key could lock what is in there for good
  } finally {
    db?.close();
  }
}

export interface PlaybookTitle {
  id: string;
  title: string;
  provenance: string;
}

const MAX_TITLES = 50;

function readTitles(dbPath: string): PlaybookTitle[] {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    return db.prepare("SELECT id, title, provenance FROM playbooks ORDER BY created_at DESC LIMIT ?").all(MAX_TITLES) as PlaybookTitle[];
  } catch (error) {
    console.error(`ctxfile: could not list the playbooks: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  } finally {
    db?.close();
  }
}

export interface EncryptedStores {
  memory(): Promise<EncryptedMemoryStore>;
  playbooks(): Promise<PlaybookLibrary>;
  /** null while nothing is stored, so that only looking never asks for the key. */
  savedMemory(): Promise<EncryptedMemoryStore | null>;
  savedPlaybooks(): Promise<PlaybookLibrary | null>;
  /** The newest playbooks' names, which aren't encrypted: needs no key and creates nothing. */
  playbookTitles(): PlaybookTitle[];
  close(): void;
}

/**
 * The encrypted stores of one data folder. Reading the key can make the OS ask
 * the user, so that waits until something encrypted is really needed.
 */
export function openEncryptedStores(
  dir: string,
  getKey: (options: KeyOptions) => Promise<Buffer> = getOrCreateKey
): EncryptedStores {
  let key: Promise<Buffer> | null = null;
  let memory: EncryptedMemoryStore | null = null;
  let playbooks: PlaybookLibrary | null = null;

  const readKey = async (): Promise<Buffer> => {
    key ??= getKey({ hasData: () => holdsRows(dir, "memory.db") || holdsRows(dir, "playbooks.db") });
    try {
      return await key;
    } catch (error) {
      key = null; // the user may unlock the keychain and try again
      throw error;
    }
  };

  const openMemory = async (): Promise<EncryptedMemoryStore> => {
    const value = await readKey();
    return (memory ??= new EncryptedMemoryStore(path.join(dir, "memory.db"), value));
  };
  const openPlaybooks = async (): Promise<PlaybookLibrary> => {
    const value = await readKey();
    return (playbooks ??= new PlaybookLibrary(path.join(dir, "playbooks.db"), value));
  };

  return {
    memory: openMemory,
    playbooks: openPlaybooks,
    savedMemory: async () => (holdsRows(dir, "memory.db") ? openMemory() : null),
    savedPlaybooks: async () => (holdsRows(dir, "playbooks.db") ? openPlaybooks() : null),
    playbookTitles: () => (holdsRows(dir, "playbooks.db") ? readTitles(path.join(dir, "playbooks.db")) : []),
    close() {
      memory?.close();
      playbooks?.close();
      memory = playbooks = null;
    },
  };
}
