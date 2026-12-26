import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { UserError } from "./user-error.js";

/** Another ctxfile holds the lock. */
export class BusyError extends UserError {
  override name = "BusyError";
  constructor() {
    super("Another ctxfile is busy with this right now. Try again in a moment.");
  }
}

/**
 * Runs `work` while no other ctxfile on this computer holds the lock kept in
 * `file`, waiting at most `patience` milliseconds. SQLite holds the lock, so
 * the system lets go of it when a program dies. `work` has to be done when it
 * returns.
 */
export function withLock<T>(file: string, patience: number, work: () => T): T {
  mkdirSync(path.dirname(file), { recursive: true });
  const lock = new Database(file, { timeout: patience });
  try {
    return lock.transaction(work).exclusive();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw typeof code === "string" && code.startsWith("SQLITE_BUSY") ? new BusyError() : error;
  } finally {
    lock.close();
  }
}
