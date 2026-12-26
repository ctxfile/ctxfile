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

/** The names of the keys that the stores in this folder were written with. */
function keyNames(dir: string): string[] {
  return Object.keys(TABLES).flatMap((file) => {
    const dbPath = path.join(dir, file);
    if (!existsSync(dbPath)) return [];
    let db: Database.Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
      return (db.prepare("SELECT name FROM key_name").all() as { name: string }[]).map(({ name }) => name);
    } catch {
      return []; // from a version that didn't keep it
    } finally {
      db?.close();
    }
  });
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
    return db.prepare("SELECT id, title, provenance FROM playbooks ORDER BY created_at DESC, rowid DESC LIMIT ?").all(MAX_TITLES) as PlaybookTitle[];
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
  let key: Buffer | null = null;
  let memory: EncryptedMemoryStore | null = null;
  let playbooks: PlaybookLibrary | null = null;
  const opened: { close(): void }[] = [];
  const names = (): string[] => keyNames(dir);
  const hasData = (): boolean => holdsRows(dir, "memory.db") || holdsRows(dir, "playbooks.db");

  /** Opens a store with the key that reads it. The one that read the other store goes first, so the user isn't asked twice. */
  const open = async <T extends EncryptedMemoryStore | PlaybookLibrary>(
    file: keyof typeof TABLES,
    Store: new (dbPath: string, key: Buffer) => T
  ): Promise<T> => {
    const dbPath = path.join(dir, file);
    const opens = (candidate: Buffer): boolean => {
      if (!holdsRows(dir, file)) return true;
      const store = new Store(dbPath, candidate);
      try {
        return store.readable();
      } finally {
        store.close();
      }
    };
    if (key === null || !opens(key)) key = await getKey({ hasData, opens, names });
    const store = new Store(dbPath, key);
    opened.push(store);
    if (!store.complete()) {
      // An earlier version may have written the rest with another key. Without that one, the rest stays as it is.
      await getKey({ hasData, opens: (other) => store.adopt(other) > 0, names }).catch(() => undefined);
    }
    return store;
  };
  /** The open store, unless another program has begun again with another key since. */
  const usable = <T extends EncryptedMemoryStore | PlaybookLibrary>(store: T | null): T | null => (store?.readable() ? store : null);

  // One after the other: tools that start together share one key and one store.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = last.then(work);
    last = result.catch(() => undefined); // whoever asked hears about it; the next one tries again
    return result;
  };
  const openMemory = (): Promise<EncryptedMemoryStore> => inTurn(async () => (memory = usable(memory) ?? (await open("memory.db", EncryptedMemoryStore))));
  const openPlaybooks = (): Promise<PlaybookLibrary> => inTurn(async () => (playbooks = usable(playbooks) ?? (await open("playbooks.db", PlaybookLibrary))));

  return {
    memory: openMemory,
    playbooks: openPlaybooks,
    savedMemory: async () => (holdsRows(dir, "memory.db") ? openMemory() : null),
    savedPlaybooks: async () => (holdsRows(dir, "playbooks.db") ? openPlaybooks() : null),
    playbookTitles: () => (holdsRows(dir, "playbooks.db") ? readTitles(path.join(dir, "playbooks.db")) : []),
    close() {
      for (const store of opened.splice(0)) store.close();
      memory = playbooks = null;
    },
  };
}
