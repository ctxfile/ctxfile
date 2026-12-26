import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { UserError } from "../user-error.js";
import { keyName } from "./crypto.js";
import { accountOf, accountsToTry, FIRST_ACCOUNT, noteAccount, notedAccounts } from "./key-notes.js";

const SERVICE = "ctxfile";
/** The name before ctxfile: only read, so what was stored then stays readable. */
const LEGACY_SERVICE = "context-bridge";
const KEY_BYTES = 32;

/** The part of an OS keychain entry that is used here. */
export interface KeyEntry {
  /** null when there is no such entry, and also when it can't be read: the
      library tells the two apart only from its version 2 on, by throwing. */
  getPassword(): string | null;
  setPassword(password: string): void;
}

export interface KeyOptions {
  /** Whether something is already encrypted, which only its own key can open. */
  hasData?: () => boolean;
  /** Whether this key opens what is stored. There can be two: one from the keychain, one in a file from when it was locked. */
  opens?: (key: Buffer) => boolean;
  /** The names of the keys that the stores were written with. */
  names?: () => string[];
  homedir?: string;
  openEntry?: (service: string, account: string) => KeyEntry | Promise<KeyEntry>;
  /** How long to wait while another program makes the first key, in milliseconds. */
  patience?: number;
}

/** Encrypted memory can't be opened right now. */
export class KeyUnavailableError extends UserError {
  override name = "KeyUnavailableError";
}

async function openKeychainEntry(service: string, account: string): Promise<KeyEntry> {
  const { Entry } = await import("@napi-rs/keyring");
  return new Entry(service, account);
}

function parseKey(stored: string, where: string): Buffer {
  const key = Buffer.from(stored.trim(), "base64");
  if (key.length !== KEY_BYTES) {
    throw new KeyUnavailableError(`ctxfile's encryption key is damaged (${where}). Restore it from a backup to open what is stored.`);
  }
  return key;
}

function writeKeyFile(filePath: string, key: Buffer): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  // "wx": when two programs start at once, the first key stays.
  writeFileSync(filePath, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(filePath, 0o600);
}

function readKeyFile(filePath: string): Buffer | null {
  return existsSync(filePath) ? parseKey(readFileSync(filePath, "utf8"), filePath) : null;
}

export function getOrCreateFileKey(filePath: string): Buffer {
  const existing = readKeyFile(filePath);
  if (existing) return existing;
  const key = randomBytes(KEY_BYTES);
  try {
    writeKeyFile(filePath, key);
    return key;
  } catch (error) {
    const theirs = (error as NodeJS.ErrnoException).code === "EEXIST" ? readKeyFile(filePath) : null;
    if (theirs) return theirs;
    throw error;
  }
}

/** The key file of an earlier run without a keychain, from the old folder too. */
function findFileKey(homedir: string): Buffer | null {
  const current = path.join(homedir, ".ctxfile", "memory.key");
  const key = readKeyFile(current);
  if (key) return key;
  const legacy = readKeyFile(path.join(homedir, ".context-bridge", "memory.key"));
  if (legacy) {
    try {
      writeKeyFile(current, legacy);
    } catch {
      // The old file still works, so there is another chance next time.
    }
  }
  return legacy;
}

interface NamedEntry {
  account: string;
  entry: KeyEntry;
}

interface Keychain {
  /** Those that may hold a key. */
  entries: NamedEntry[];
  /** Under the name from before ctxfile. */
  former: KeyEntry;
  /** For a new key. No other key can have the same entry, so none is ever replaced. */
  fresh: NamedEntry & { key: Buffer };
}

async function openKeychain(openEntry: NonNullable<KeyOptions["openEntry"]>, accounts: string[]): Promise<Keychain | null> {
  const open = async (account: string): Promise<NamedEntry> => ({ account, entry: await openEntry(SERVICE, account) });
  const key = randomBytes(KEY_BYTES);
  try {
    return {
      entries: await Promise.all(accounts.map(open)),
      former: await openEntry(LEGACY_SERVICE, FIRST_ACCOUNT),
      fresh: { key, ...(await open(accountOf(keyName(key)))) },
    };
  } catch {
    return null;
  }
}

/** null when there is no key, or when the keychain doesn't give it out right now. */
function readEntry(entry: KeyEntry): Buffer | null {
  let stored: string | null;
  try {
    stored = entry.getPassword();
  } catch {
    return null;
  }
  return stored === null ? null : parseKey(stored, "in the keychain");
}

interface Search extends Required<Pick<KeyOptions, "opens" | "homedir">> {
  keychain: Keychain | null;
  noted: string[];
}

/** The key that is there already. Each one is read only when those before it don't fit: reading can make the OS ask the user. */
function findKey({ keychain, noted, homedir, opens }: Search): Buffer | null {
  for (const { account, entry } of keychain?.entries ?? []) {
    const key = readEntry(entry);
    if (!key || !opens(key)) continue;
    try {
      if (!noted.includes(account)) noteAccount(homedir, account);
    } catch {
      // The key is found without the note too, so there is another chance next time.
    }
    return key;
  }
  const former = keychain && readEntry(keychain.former);
  if (former && opens(former)) return former;
  const fileKey = findFileKey(homedir);
  return fileKey && opens(fileKey) ? fileKey : null;
}

function createKey({ keychain, noted, homedir }: Search): Buffer {
  // Where one is noted, the keychain just doesn't give it out right now.
  if (keychain && noted.length === 0) {
    const { key, account, entry } = keychain.fresh;
    try {
      entry.setPassword(key.toString("base64"));
      if (readEntry(entry)?.equals(key)) {
        noteAccount(homedir, account);
        return key;
      }
    } catch {
      // It can't be written, so the file has to do.
    }
  }
  console.error("ctxfile: can't use the OS keychain here; keeping the memory key in ~/.ctxfile/memory.key, readable by you only");
  return getOrCreateFileKey(path.join(homedir, ".ctxfile", "memory.key"));
}

/**
 * Runs `work` while no other ctxfile on this computer does. SQLite holds the
 * lock, so the system lets go of it when a program dies. `work` has to be
 * done when it returns.
 */
function alone<T>(homedir: string, patience: number, work: () => T): T {
  const dir = path.join(homedir, ".ctxfile");
  mkdirSync(dir, { recursive: true });
  const lock = new Database(path.join(dir, "memory.lock"), { timeout: patience });
  try {
    return lock.transaction(work).exclusive();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code !== "string" || !code.startsWith("SQLITE_BUSY")) throw error;
    throw new KeyUnavailableError("Another ctxfile is setting up encrypted memory right now. Try again in a moment.");
  } finally {
    lock.close();
  }
}

/**
 * The 32-byte key to encrypted memory: from the OS keychain, or from a file
 * only the user can read where there is none. A new key is made only while
 * nothing is encrypted, and by one program at a time: AI tools often start
 * together. After that a key that can't be found, or that doesn't open what is
 * there, is an error: with another one, what the user stored would seem
 * forgotten.
 */
export async function getOrCreateKey(options: KeyOptions = {}): Promise<Buffer> {
  const { homedir = os.homedir(), hasData = () => false, opens = () => true, names = () => [], openEntry = openKeychainEntry, patience = 10_000 } = options;
  for (;;) {
    const noted = notedAccounts(homedir);
    const search: Search = { homedir, opens, noted, keychain: await openKeychain(openEntry, accountsToTry(noted, names())) };
    // Another program may make a key meanwhile. Its entry has to be opened first, so the search starts again.
    const isCurrent = (): boolean => notedAccounts(homedir).length === noted.length;
    const found = findKey(search);
    if (found) return found;
    const made = hasData() ? null : alone(homedir, patience, () => (isCurrent() ? (findKey(search) ?? createKey(search)) : null));
    if (made) return made;
    if (isCurrent()) {
      throw new KeyUnavailableError(
        "ctxfile can't open its encrypted memory: the key is missing, or the keychain doesn't give it out. " +
          "Unlock your keychain, allow ctxfile when it asks, and try again. Nothing that is stored was changed."
      );
    }
  }
}
