import type Database from "better-sqlite3";

/**
 * Prepares a connection for a store and creates or upgrades its tables. No
 * other program can do so at the same time: AI tools often start together, and
 * each looks at which columns there are before it adds what is missing.
 */
export function setUp<T>(db: Database.Database, work: () => T): T {
  // SQLite's own lower() knows only A to Z. Titles are compared the way their
  // place in the vault is made, or "Über" and "über" would be two threads here
  // and one there. The index keeps lower(), which older builds can use too.
  db.function("folded", { deterministic: true }, (text: unknown) => (typeof text === "string" ? text.toLowerCase() : null));
  return db.transaction(work).immediate();
}
