import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { UserError } from "../user-error.js";

const SERVICE = "ctxfile";
/** The name before ctxfile: only read, so what was stored then stays readable. */
const LEGACY_SERVICE = "context-bridge";
const ACCOUNT = "memory-encryption-key";
const KEY_BYTES = 32;

/** The part of an OS keychain entry that is used here. */
export interface KeyEntry {
  /** null when there is no such entry; throws when the keychain can't be read. */
  getPassword(): string | null;
  setPassword(password: string): void;
}

export interface KeyOptions {
  /** Whether something is already encrypted, which only its own key can open. */
  hasData?: () => boolean;
  /** Whether this key opens what is stored. There can be two: one from the keychain, one in a file from when it was locked. */
  opens?: (key: Buffer) => boolean;
  homedir?: string;
  openEntry?: (service: string) => KeyEntry | Promise<KeyEntry>;
  /** How long to wait while another program makes the first key, in milliseconds. */
  patience?: number;
}

/** Encrypted memory can't be opened right now. */
export class KeyUnavailableError extends UserError {
  override name = "KeyUnavailableError";
}

async function openKeychainEntry(service: string): Promise<KeyEntry> {
  const { Entry } = await import("@napi-rs/keyring");
  return new Entry(service, ACCOUNT);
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

interface Keychain {
  current: KeyEntry;
  /** Under the name from before ctxfile. */
  former: KeyEntry;
}

async function openKeychain(openEntry: NonNullable<KeyOptions["openEntry"]>): Promise<Keychain | null> {
  try {
    return { current: await openEntry(SERVICE), former: await openEntry(LEGACY_SERVICE) };
  } catch {
    return null;
  }
}

type Lookup = { state: "found"; key: Buffer } | { state: "none" } | { state: "unreadable" };

function findKeychainKey(keychain: Keychain | null): Lookup {
  if (!keychain) return { state: "unreadable" };
  const { current, former } = keychain;
  let stored: string | null;
  let old: string | null = null;
  try {
    stored = current.getPassword();
    if (stored === null) old = former.getPassword();
  } catch {
    return { state: "unreadable" };
  }
  if (stored !== null) return { state: "found", key: parseKey(stored, "in the keychain") };
  if (old === null) return { state: "none" };
  const key = parseKey(old, "in the keychain");
  try {
    current.setPassword(old);
  } catch {
    // The old entry still works, so there is another chance next time.
  }
  return { state: "found", key };
}

type Search = Required<Pick<KeyOptions, "hasData" | "opens" | "homedir">> & { keychain: Keychain | null };

/** The key that is there already; null when there is none yet and nothing it would have to open. */
function findKey({ keychain, homedir, hasData, opens }: Search): Buffer | null {
  const found = findKeychainKey(keychain);
  if (found.state === "found" && opens(found.key)) return found.key;
  const fileKey = findFileKey(homedir);
  if (fileKey && opens(fileKey)) return fileKey;
  if (!hasData()) return null;
  throw new KeyUnavailableError(
    found.state === "unreadable"
      ? "ctxfile can't read the key to its encrypted memory. Unlock your keychain and try again."
      : "ctxfile has encrypted memory here, but its key is missing. Restore the \"ctxfile\" keychain entry, or move memory.db and playbooks.db away to start over."
  );
}

function createKey({ keychain, homedir }: Search): Buffer {
  // A key that is there but opens nothing here belongs to something else, so it stays.
  if (keychain && findKeychainKey(keychain).state === "none") {
    try {
      keychain.current.setPassword(randomBytes(KEY_BYTES).toString("base64"));
      const saved = keychain.current.getPassword();
      if (saved !== null) return parseKey(saved, "in the keychain");
    } catch {
      // It can be read but not written, so the file has to do.
    }
  }
  console.error("ctxfile: no OS keychain here; keeping the memory key in ~/.ctxfile/memory.key, readable by you only");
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
  const { homedir = os.homedir(), hasData = () => false, opens = () => true, openEntry = openKeychainEntry, patience = 10_000 } = options;
  const search: Search = { homedir, hasData, opens, keychain: await openKeychain(openEntry) };
  return findKey(search) ?? alone(homedir, patience, () => findKey(search) ?? createKey(search));
}
