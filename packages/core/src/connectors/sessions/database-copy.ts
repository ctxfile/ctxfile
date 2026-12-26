import { copyFileSync, existsSync, rmSync, statSync } from "node:fs";

const MAX_TRIES = 5;

/** Another one after each write to the file. */
function stamp(file: string): string {
  const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
  return [ino, size, mtimeNs, ctimeNs].join(".");
}

/**
 * Copies a SQLite database another program may be writing to, with its -wal
 * file, which holds the newest changes. When the program moves them into the
 * main file between the two copies, both lack them, and what was removed or
 * archived would be back. So it starts over until the main file stayed as it
 * was, and throws when it never does. SQLite makes the -shm file itself.
 */
export function copyDatabase(from: string, to: string): void {
  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    const before = stamp(from);
    copyFileSync(from, to);
    rmSync(`${to}-wal`, { force: true });
    try {
      copyFileSync(`${from}-wal`, `${to}-wal`);
    } catch (error) {
      // Gone, also when it was there a moment ago: then the main file has it all.
      if (existsSync(`${from}-wal`)) throw error;
    }
    if (stamp(from) === before) return;
  }
  throw new Error("the database kept changing while it was copied");
}
