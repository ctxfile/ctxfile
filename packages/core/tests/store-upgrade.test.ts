import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestInputSchema } from "../src/ingest.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { MemoryStore } from "../src/storage/memory-store.js";
import { TaskStore } from "../src/storage/task-store.js";
import { postTaskSchema } from "../src/tasks.js";

const root = "/projects/shop";
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-upgrade-"));
  file = path.join(dir, "ingest.db");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function inFile<T>(work: (db: Database.Database) => T): T {
  const db = new Database(file, { timeout: 0 });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** The store as a version without these columns left it. */
function olderStore(): void {
  new IngestStore(file).close();
  inFile((db) => {
    const added = { threads: ["private_at", "tasks_frozen_at", "tasks_unfrozen_at"], memories: ["decided_at", "thread_id"], tasks: ["sent"] };
    for (const [table, columns] of Object.entries(added)) for (const column of columns) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  });
}

/** Another program that started at the same moment adds each column first, if
    it can: it finds the store in use when this one holds on to it. */
function anotherProgramStartsToo(): { attempts: () => number } {
  let attempts = 0;
  const exec = Database.prototype.exec;
  vi.spyOn(Database.prototype, "exec").mockImplementation(function (this: Database.Database, sql: string) {
    if (sql.startsWith("ALTER TABLE")) {
      attempts += 1;
      inFile((db) => {
        try {
          exec.call(db, sql);
        } catch (error) {
          expect(error).toMatchObject({ code: "SQLITE_BUSY" });
        }
      });
    }
    return exec.call(this, sql);
  });
  return { attempts: () => attempts };
}

describe("a store from an older version", () => {
  it("is upgraded once when two programs start at the same moment", () => {
    olderStore();
    const other = anotherProgramStartsToo();
    const store = new IngestStore(file);
    store.setThreadPrivate(root, store.ensureThread(root, "Plan", 1_000).id, true, 2_000);
    expect(store.threadIsPrivate(root, "Plan")).toBe(true);
    store.close();
    expect(other.attempts()).toBeGreaterThan(4);
  });

  it.each([
    { name: "TaskStore", open: (db: Database.Database) => void new TaskStore(db, () => ({ id: 1, title: "Plan" })) },
    { name: "MemoryStore", open: (db: Database.Database) => void new MemoryStore(db) },
  ])("is upgraded once by a program that uses only the $name too", ({ open }) => {
    olderStore();
    const other = anotherProgramStartsToo();
    inFile(open);
    expect(other.attempts()).toBeGreaterThan(0);
  });

  it("keeps where two threads that became one can be found", () => {
    const store = new IngestStore(file);
    const save = (thread: string, id: string, at: number) =>
      store.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary: id, thread } }), at, "save_session");
    const first = save("Über", "a", 1_000).threadId;
    const others = [save("Second", "b", 2_000).threadId, save("Third", "c", 3_000).threadId];
    store.close();
    // The unique index of older versions let these through.
    const rename = (from: string, to: string) => inFile((db) => db.prepare("UPDATE threads SET title = ? WHERE title = ?").run(to, from));
    rename("Second", "über");
    new IngestStore(file).close();
    rename("Third", "über");
    const merged = new IngestStore(file);
    expect(merged.listThreads(root).map(({ id }) => id)).toEqual([first]);
    expect(others.map((id) => merged.mergedThread(root, id ?? 0, "über"))).toEqual([first, first]);
    expect(merged.mergedThread(root, others[0] ?? 0, "Second")).toBeNull();
    expect(merged.mergedThread("/projects/other", others[0] ?? 0, "über")).toBeNull();
    expect(merged.mergedThread(root, first ?? 0, "Über")).toBeNull();
    merged.close();
  });
});

describe("the TaskStore on a connection of its own", () => {
  it("works like the one in the IngestStore", () => {
    const store = new IngestStore(file);
    store.ensureThread(root, "Überraschung", 1_000);
    store.tasks.freezeThread(root, "Überraschung", true, { now: 2_000, via: "cli" });
    inFile((db) => {
      const tasks = new TaskStore(db, (_root, title) => ({ id: 1, title }));
      expect(tasks.isFrozen(root, "ÜBERRASCHUNG")).toBe(true);
      const posted = tasks.post(
        root,
        postTaskSchema.parse({ thread: "Plan", title: "Call them", instructions: "Do it.", assignee: "any" }),
        { kind: "agent", harness: "claude", door: "post_task", client: null, token: null },
        { now: 3_000 }
      );
      expect(posted.ok).toBe(true);
    });
    store.close();
  });
});
