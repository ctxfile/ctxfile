import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

type Lookup = { state: "found"; key: Buffer } | { state: "none"; entry: KeyEntry } | { state: "unreadable" };

async function findKeychainKey(openEntry: NonNullable<KeyOptions["openEntry"]>): Promise<Lookup> {
  let entry: KeyEntry;
  let stored: string | null;
  let old: string | null = null;
  try {
    entry = await openEntry(SERVICE);
    stored = entry.getPassword();
    if (stored === null) old = (await openEntry(LEGACY_SERVICE)).getPassword();
  } catch {
    return { state: "unreadable" };
  }
  if (stored !== null) return { state: "found", key: parseKey(stored, "in the keychain") };
  if (old === null) return { state: "none", entry };
  const key = parseKey(old, "in the keychain");
  try {
    entry.setPassword(old);
  } catch {
    // The old entry still works, so there is another chance next time.
  }
  return { state: "found", key };
}

/**
 * The 32-byte key to encrypted memory: from the OS keychain, or from a file
 * only the user can read where there is none. A new key is made only while
 * nothing is encrypted. After that a key that can't be found, or that doesn't
 * open what is there, is an error: with another one, what the user stored would
 * seem forgotten.
 */
export async function getOrCreateKey(options: KeyOptions = {}): Promise<Buffer> {
  const { homedir = os.homedir(), hasData = () => false, opens = () => true, openEntry = openKeychainEntry } = options;
  const keychain = await findKeychainKey(openEntry);
  if (keychain.state === "found" && opens(keychain.key)) return keychain.key;
  const fileKey = findFileKey(homedir);
  if (fileKey && opens(fileKey)) return fileKey;

  if (hasData()) {
    throw new KeyUnavailableError(
      keychain.state === "unreadable"
        ? "ctxfile can't read the key to its encrypted memory. Unlock your keychain and try again."
        : "ctxfile has encrypted memory here, but its key is missing. Restore the \"ctxfile\" keychain entry, or move memory.db and playbooks.db away to start over."
    );
  }
  if (keychain.state === "none") {
    try {
      keychain.entry.setPassword(randomBytes(KEY_BYTES).toString("base64"));
      const saved = keychain.entry.getPassword();
      if (saved !== null) return parseKey(saved, "in the keychain");
    } catch {
      // It can be read but not written, so the file has to do.
    }
  }
  console.error("ctxfile: no OS keychain here; keeping the memory key in ~/.ctxfile/memory.key, readable by you only");
  return getOrCreateFileKey(path.join(homedir, ".ctxfile", "memory.key"));
}
