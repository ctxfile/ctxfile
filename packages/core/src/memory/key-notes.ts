import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Which keychain entries hold a key to encrypted memory. A key gets an entry
 * of its own name, so that saving one can never replace another. The names are
 * noted in ctxfile's folder: the keychain gives the same answer for an entry
 * that isn't there and for one it doesn't let ctxfile read. The names say
 * nothing about the keys.
 */

/** The entry that all versions before used, for one key only. */
export const FIRST_ACCOUNT = "memory-encryption-key";
const ACCOUNT = /^memory-encryption-key(-[0-9a-f]{32})?$/;

export function accountOf(keyName: string): string {
  return `${FIRST_ACCOUNT}-${keyName}`;
}

/** Every entry that may hold a key, the first one before all others. */
export function accountsToTry(noted: string[], keyNames: string[]): string[] {
  return [...new Set([FIRST_ACCOUNT, ...noted, ...keyNames.map(accountOf)])].filter((account) => ACCOUNT.test(account));
}

function noteFile(homedir: string): string {
  return path.join(homedir, ".ctxfile", "memory-key-names");
}

export function notedAccounts(homedir: string): string[] {
  try {
    const lines = readFileSync(noteFile(homedir), "utf8").split("\n");
    return [...new Set(lines.filter((line) => ACCOUNT.test(line)))];
  } catch {
    return []; // none yet
  }
}

export function noteAccount(homedir: string, account: string): void {
  if (notedAccounts(homedir).includes(account)) return;
  mkdirSync(path.dirname(noteFile(homedir)), { recursive: true });
  // Only ever added to, so two programs can't lose each other's note.
  appendFileSync(noteFile(homedir), `\n${account}\n`, { mode: 0o600 });
}
