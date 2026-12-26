import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { canonicalJson } from "../canonical-json.js";
import { replaceFile } from "../project-files.js";
import { redactContent } from "../redact.js";
import { setUp } from "./database.js";
import type { SyncEntry } from "../sync/client.js";
import type { TaskFreezeSyncPayload, TaskSyncPayload } from "../sync/payload.js";
import {
  applyAgentAction,
  applyHumanAction,
  createTaskRecord,
  endFrozenTask,
  FROZEN_REASON,
  isOpenState,
  isStoppedByFreeze,
  MAX_OPEN_TASKS_PER_PROJECT,
  MAX_OPEN_TASKS_PER_THREAD,
  normalizeTask,
  parseTaskRecord,
  type AgentContext,
  type HumanAction,
  type HumanContext,
  type PostTaskInput,
  type SignedBy,
  type TaskActor,
  type TaskRecord,
  type TaskTransition,
  type UpdateTaskInput,
} from "../tasks.js";

/**
 * Persistence for cross-agent tasks, in the same SQLite file as threads and
 * sessions (one connection, one WAL). Each task is one row: indexed columns
 * for the queries, plus the full record as JSON (the exact shape that syncs).
 *
 * Every state change runs inside BEGIN IMMEDIATE, so two agents in two
 * processes on one machine (say Claude Code and Cursor, both on stdio) can
 * never both win a claim. Across devices, the relay arbitrates with
 * compare-and-set at sync time: `synced_version` is the relay version this
 * row last agreed with.
 */

export type TaskPostResult = { ok: true; task: TaskRecord } | { ok: false; error: string };

interface TaskRow {
  root: string;
  task_id: string;
  doc: string;
  synced_version: number | null;
  updated_at: number;
}

const textEncoder = new TextEncoder();

function fingerprint(task: TaskRecord): string {
  return createHash("sha256").update(canonicalJson(task)).digest("hex");
}

function redact(text: string): string {
  return redactContent(text).text;
}

/** What an agent hears about a task that isn't there for it. */
export function noTask(taskId: string): string {
  return `no task ${taskId} in this project; call list_tasks for valid ids`;
}

export function redactPostInput(input: PostTaskInput): PostTaskInput {
  return {
    ...input,
    thread: redact(input.thread),
    title: redact(input.title),
    instructions: redact(input.instructions),
    input_artifacts: input.input_artifacts.map((a) => ({ ref: redact(a.ref), role: redact(a.role) })),
  };
}

export function redactUpdateInput(input: UpdateTaskInput): UpdateTaskInput {
  return {
    ...input,
    session_id: input.session_id ? redact(input.session_id) : undefined,
    reason: input.reason ? redact(input.reason) : undefined,
    result: input.result
      ? {
          summary: redact(input.result.summary),
          artifacts: input.result.artifacts.map((a) => ({ ref: redact(a.ref), role: redact(a.role) })),
        }
      : undefined,
    effect: input.effect
      ? { capability: input.effect.capability, summary: redact(input.effect.summary), details: redact(input.effect.details) }
      : undefined,
  };
}

/** The global kill switch (`ctxfile tasks off`): a small state file beside
    behavior.json, read by every door before any task tool runs. */
export interface TasksSwitchState {
  off: boolean;
  at?: string;
}

function switchPath(cacheDir: string): string {
  return path.join(cacheDir, "tasks.json");
}

export function readTasksSwitch(cacheDir: string): TasksSwitchState {
  try {
    const parsed = JSON.parse(readFileSync(switchPath(cacheDir), "utf8")) as Partial<TasksSwitchState>;
    return { off: parsed.off === true, at: typeof parsed.at === "string" ? parsed.at : undefined };
  } catch {
    return { off: false };
  }
}

export function writeTasksSwitch(cacheDir: string, state: TasksSwitchState): void {
  replaceFile(switchPath(cacheDir), `${JSON.stringify(state, null, 2)}\n`);
}

export function tasksSwitchExists(cacheDir: string): boolean {
  return existsSync(switchPath(cacheDir));
}

export class TaskStore {
  /** Local, never-pushed changes replaced by the relay's version since the
      last takeConflicts() (they lost a race to another device). */
  private conflicts = 0;

  takeConflicts(): number {
    const n = this.conflicts;
    this.conflicts = 0;
    return n;
  }

  constructor(
    private readonly db: Database.Database,
    private readonly ensureThread: (root: string, title: string, now: number) => { id: number; title: string }
  ) {
    setUp(db, () => this.createTables());
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        root TEXT NOT NULL,
        task_id TEXT NOT NULL,
        thread_title TEXT NOT NULL,
        state TEXT NOT NULL,
        assignee TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        synced_version INTEGER,
        doc TEXT NOT NULL,
        PRIMARY KEY (root, task_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_root_state ON tasks (root, state, updated_at DESC);
    `);
    if (!(this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).some(({ name }) => name === "sent")) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN sent TEXT");
    }
    const threadColumns = new Set(
      (this.db.prepare("PRAGMA table_info(threads)").all() as { name: string }[]).map((c) => c.name)
    );
    if (!threadColumns.has("tasks_frozen")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN tasks_frozen INTEGER NOT NULL DEFAULT 0");
    }
    // A freeze is two clocks, not a flag: the latest freeze and the latest
    // unfreeze. Merging takes the max of each, so ordinary thread activity on
    // another device (which wins last-write-wins on the thread) can never
    // silently undo a freeze.
    if (!threadColumns.has("tasks_frozen_at")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN tasks_frozen_at INTEGER NOT NULL DEFAULT 0");
      this.db.exec("ALTER TABLE threads ADD COLUMN tasks_unfrozen_at INTEGER NOT NULL DEFAULT 0");
      this.db.exec("UPDATE threads SET tasks_frozen_at = last_active WHERE tasks_frozen = 1");
    }
  }

  /** Writes a normalized (lazily expired) record only if nobody changed the
      row since it was read: a compare-and-set on updated_at, so a reader's
      housekeeping can never overwrite a claim another process just made. */
  private writeIfUnchanged(root: string, task: TaskRecord, readAt: number): void {
    this.db
      .prepare(
        `UPDATE tasks SET thread_title = ?, state = ?, assignee = ?, updated_at = ?, deleted = ?, doc = ?
         WHERE root = ? AND task_id = ? AND updated_at = ?`
      )
      .run(task.thread, task.state, task.assignee, task.updated_at, task.deleted ? 1 : 0, JSON.stringify(task), root, task.task_id, readAt);
  }

  /** `sent` is the fingerprint of the record that went to the relay last. */
  private readRow(root: string, taskId: string): (TaskRow & { sent: string | null }) | undefined {
    return this.db.prepare("SELECT root, task_id, doc, synced_version, updated_at, sent FROM tasks WHERE root = ? AND task_id = ?").get(root, taskId) as
      | (TaskRow & { sent: string | null })
      | undefined;
  }

  private write(root: string, task: TaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO tasks (root, task_id, thread_title, state, assignee, updated_at, deleted, doc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (root, task_id) DO UPDATE SET thread_title = excluded.thread_title, state = excluded.state,
           assignee = excluded.assignee, updated_at = excluded.updated_at, deleted = excluded.deleted, doc = excluded.doc`
      )
      .run(root, task.task_id, task.thread, task.state, task.assignee, task.updated_at, task.deleted ? 1 : 0, JSON.stringify(task));
  }

  private parse(row: Pick<TaskRow, "doc">): TaskRecord | null {
    try {
      return parseTaskRecord(JSON.parse(row.doc));
    } catch {
      return null;
    }
  }

  /** Whether new tasks are blocked on this thread (`ctxfile tasks freeze`). */
  isFrozen(root: string, threadTitle: string): boolean {
    const row = this.db
      .prepare("SELECT tasks_frozen_at, tasks_unfrozen_at FROM threads WHERE root = ? AND folded(title) = folded(?) AND deleted = 0")
      .get(root, threadTitle) as { tasks_frozen_at: number; tasks_unfrozen_at: number } | undefined;
    return row !== undefined && row.tasks_frozen_at > row.tasks_unfrozen_at;
  }

  /** Posts a task (redacted at write, like every other ingested text). */
  /** Posts a task. A task the user posts (dashboard or CLI) is signed with
      their device key in the same transaction; without a signer it is stored
      as unapproved, like an agent's proposal. */
  post(
    root: string,
    input: PostTaskInput,
    postedBy: TaskActor,
    options: { now?: number; defaultTtlDays?: number; signer?: SignedBy } = {}
  ): TaskPostResult {
    const now = options.now ?? Date.now();
    const clean = redactPostInput(input);
    return this.db.transaction((): TaskPostResult => {
      if (this.isFrozen(root, clean.thread)) {
        return { ok: false, error: `thread "${clean.thread}" is frozen for tasks; the user can unfreeze it with 'ctxfile tasks freeze <thread> --off'` };
      }
      const open = this.list(root, now).filter((t) => isOpenState(t.state));
      const onThread = open.filter((t) => t.thread.toLowerCase() === clean.thread.toLowerCase()).length;
      if (onThread >= MAX_OPEN_TASKS_PER_THREAD) {
        return { ok: false, error: `thread "${clean.thread}" already has ${onThread} open tasks (limit ${MAX_OPEN_TASKS_PER_THREAD}); finish or cancel some first` };
      }
      if (open.length >= MAX_OPEN_TASKS_PER_PROJECT) {
        return { ok: false, error: `this project already has ${open.length} open tasks (limit ${MAX_OPEN_TASKS_PER_PROJECT}); finish or cancel some first` };
      }
      const thread = this.ensureThread(root, clean.thread, now);
      let task = createTaskRecord({ ...clean, thread: thread.title }, { now, postedBy, defaultTtlDays: options.defaultTtlDays });
      if (postedBy.kind === "human" && options.signer) {
        const signed = applyHumanAction(task, { kind: "approve" }, { now, via: postedBy.door === "dashboard" ? "dashboard" : "cli", signer: options.signer });
        if (!signed.ok) return { ok: false, error: signed.error };
        task = signed.task;
      }
      this.write(root, task);
      this.touchThread(root, thread.id, now);
      return { ok: true, task };
    }).immediate();
  }

  private touchThread(root: string, threadId: number, now: number): void {
    this.db.prepare("UPDATE threads SET last_active = MAX(last_active, ?) WHERE root = ? AND id = ?").run(now, root, threadId);
  }

  /** One task, with lazy expiry applied (and persisted). */
  get(root: string, taskId: string, now = Date.now()): TaskRecord | null {
    const row = this.readRow(root, taskId);
    if (!row) return null;
    const task = this.parse(row);
    if (!task || task.deleted) return null;
    const normalized = normalizeTask(task, now);
    if (normalized !== task) this.writeIfUnchanged(root, normalized, task.updated_at);
    return normalized;
  }

  /** Every live task for this project, newest first, lazily normalized. */
  list(root: string, now = Date.now()): TaskRecord[] {
    const rows = this.db
      .prepare("SELECT root, task_id, doc, synced_version, updated_at FROM tasks WHERE root = ? AND deleted = 0 ORDER BY updated_at DESC")
      .all(root) as TaskRow[];
    const out: TaskRecord[] = [];
    for (const row of rows) {
      const task = this.parse(row);
      if (!task || task.deleted) continue;
      const normalized = normalizeTask(task, now);
      if (normalized !== task) this.writeIfUnchanged(root, normalized, task.updated_at);
      out.push(normalized);
    }
    return out;
  }

  /** Open tasks in every project, newest first. Only reads: expiry is applied
      to the result, never saved. Tasks on private or deleted threads stay out. */
  listEverywhere(now: number, present: (task: TaskRecord) => TaskRecord): { root: string; task: TaskRecord }[] {
    const rows = this.db
      .prepare(
        `SELECT k.root, k.task_id, k.doc, k.synced_version, k.updated_at FROM tasks k
         WHERE k.deleted = 0 AND NOT EXISTS (
           SELECT 1 FROM threads t
           WHERE t.root = k.root AND folded(t.title) = folded(k.thread_title) AND (t.private = 1 OR t.deleted = 1))
         ORDER BY k.updated_at DESC`
      )
      .all() as TaskRow[];
    return rows.flatMap((row) => {
      const task = this.parse(row);
      if (!task || task.deleted) return [];
      const current = present(normalizeTask(task, now));
      return isOpenState(current.state) ? [{ root: row.root, task: current }] : [];
    });
  }

  /** An agent's update_task, atomic across processes. `present` is the
      reader's trust filter (presentTask with its trusted keys): the state
      machine decides on the verified view, and the stored approval fields are
      put back on write (agent actions never change them). */
  agentAction(
    root: string,
    input: UpdateTaskInput,
    ctx: AgentContext,
    present: (task: TaskRecord) => TaskRecord = (task) => task
  ): TaskTransition | { ok: false; code: "not_found"; error: string } {
    const clean = redactUpdateInput(input);
    return this.db.transaction(() => {
      const row = this.readRow(root, clean.task_id);
      const task = row ? this.parse(row) : null;
      if (!task || task.deleted) {
        return { ok: false as const, code: "not_found" as const, error: noTask(clean.task_id) };
      }
      if (isStoppedByFreeze(clean.action) && this.isFrozen(root, task.thread)) {
        return { ok: false as const, code: "forbidden" as const, error: `thread "${task.thread}" is frozen for tasks by the user` };
      }
      const shown = present(task);
      const result = applyAgentAction(shown, clean, ctx);
      if (!result.ok || result.task === shown) return result;
      this.write(root, { ...result.task, approval: task.approval, effect_decisions: task.effect_decisions });
      return result;
    }).immediate();
  }

  /** The dashboard's and CLI's approve / reject / cancel / effect decisions. */
  humanAction(root: string, taskId: string, action: HumanAction, ctx: HumanContext): TaskTransition | { ok: false; code: "not_found"; error: string } {
    const clean: HumanAction =
      action.kind === "reject" || action.kind === "cancel" || action.kind === "deny_effect"
        ? { ...action, reason: action.reason ? redact(action.reason) : undefined }
        : action;
    return this.db.transaction(() => {
      const row = this.readRow(root, taskId);
      const task = row ? this.parse(row) : null;
      if (!task || task.deleted) return { ok: false as const, code: "not_found" as const, error: `no task ${taskId} in this project` };
      const result = applyHumanAction(task, clean, ctx);
      if (result.ok && result.task !== task) this.write(root, result.task);
      return result;
    }).immediate();
  }

  /** Freezing a thread cancels its open tasks and blocks new posts and
      claims; unfreezing only lifts the block. Returns the canceled count, or
      null when the thread does not exist. */
  freezeThread(root: string, threadTitle: string, frozen: boolean, ctx: HumanContext): number | null {
    return this.db.transaction(() => {
      const thread = this.db
        .prepare("SELECT id, title FROM threads WHERE root = ? AND folded(title) = folded(?) AND deleted = 0")
        .get(root, threadTitle) as { id: number; title: string } | undefined;
      if (!thread) return null;
      // Move the matching clock past both clocks, so this decision is the
      // latest one wherever the freeze record syncs.
      const clocks = this.db.prepare("SELECT tasks_frozen_at, tasks_unfrozen_at FROM threads WHERE id = ?").get(thread.id) as {
        tasks_frozen_at: number;
        tasks_unfrozen_at: number;
      };
      const at = Math.max(ctx.now, clocks.tasks_frozen_at + 1, clocks.tasks_unfrozen_at + 1);
      this.db
        .prepare(`UPDATE threads SET tasks_frozen = ?, ${frozen ? "tasks_frozen_at" : "tasks_unfrozen_at"} = ? WHERE id = ?`)
        .run(frozen ? 1 : 0, at, thread.id);
      if (!frozen) return 0;
      let canceled = 0;
      for (const task of this.list(root, ctx.now)) {
        if (task.thread.toLowerCase() !== thread.title.toLowerCase() || !isOpenState(task.state)) continue;
        const result = applyHumanAction(task, { kind: "cancel", reason: FROZEN_REASON }, ctx);
        if (result.ok) {
          this.write(root, result.task);
          canceled += 1;
        }
      }
      return canceled;
    }).immediate();
  }

  // -------------------------------------------------------------------------
  // Sync: tasks ride the same encrypted blob mailbox as sessions, with one
  // difference. Sessions converge by last-write-wins; a task's state must not
  // (two devices could both "win" a claim). So each task push names the relay
  // version it was based on, the relay refuses a stale one with 409, and on
  // pull the relay's newer version always wins over local unpushed changes.
  // -------------------------------------------------------------------------

  /** `hidden` are the private threads, by lowercased title. An open task there
      stays on this device. One that is over is over everywhere, but how it
      went stays here too. */
  exportSyncEntries(root: string, hidden: ReadonlySet<string> = new Set()): SyncEntry[] {
    const rows = this.db.prepare("SELECT root, task_id, doc, synced_version, updated_at FROM tasks WHERE root = ?").all(root) as TaskRow[];
    const entries: SyncEntry[] = [];
    for (const row of rows) {
      const task = this.parse(row);
      if (!task) continue;
      const isHidden = hidden.has(task.thread.toLowerCase());
      const payload: TaskSyncPayload = { kind: "task", ...task, ...(isHidden ? { result: null, reason: null, pending_effect: null, effect_decisions: [] } : {}) };
      const naturalId = `task:${task.task_id}`;
      entries.push({
        naturalId,
        version: task.updated_at,
        deleted: task.deleted,
        payload: textEncoder.encode(JSON.stringify(payload)),
        // A task never pushed must not exist on the relay yet (null).
        baseVersion: row.synced_version,
        ...(isHidden ? (isOpenState(task.state) && !task.deleted ? { withheld: true } : { onlyWith: naturalId }) : {}),
      });
    }
    return entries;
  }

  /** Once a thread is public again, the vault gets how its tasks went. */
  shareAgain(root: string, thread: string): void {
    const rows = this.db
      .prepare("SELECT root, task_id, doc, synced_version, updated_at FROM tasks WHERE root = ? AND folded(thread_title) = folded(?) AND synced_version = updated_at")
      .all(root, thread) as TaskRow[];
    for (const row of rows) {
      const task = this.parse(row);
      if (!task || !(task.result ?? task.reason ?? task.pending_effect ?? task.effect_decisions[0])) continue;
      this.write(root, { ...task, updated_at: task.updated_at + 1 });
    }
  }

  /** One freeze record per thread that was ever frozen or unfrozen, versioned
      by its latest decision. */
  exportFreezeEntries(root: string, hidden: ReadonlySet<string> = new Set()): SyncEntry[] {
    const rows = this.db
      .prepare("SELECT title, tasks_frozen_at, tasks_unfrozen_at FROM threads WHERE root = ? AND (tasks_frozen_at > 0 OR tasks_unfrozen_at > 0)")
      .all(root) as { title: string; tasks_frozen_at: number; tasks_unfrozen_at: number }[];
    return rows.map((row) => {
      const payload: TaskFreezeSyncPayload = {
        kind: "task_freeze",
        thread: row.title,
        frozen_at: row.tasks_frozen_at,
        unfrozen_at: row.tasks_unfrozen_at,
      };
      return {
        naturalId: `task-freeze:${row.title.toLowerCase()}`,
        version: Math.max(row.tasks_frozen_at, row.tasks_unfrozen_at),
        deleted: false,
        merges: true,
        payload: textEncoder.encode(JSON.stringify(payload)),
        ...(hidden.has(row.title.toLowerCase()) ? { onlyWith: `thread:${row.title.toLowerCase()}` } : {}),
      };
    });
  }

  /** Merges a freeze record: each clock takes the max, so neither device's
      latest decision is lost. A freeze and an unfreeze of the very same time
      leave the thread frozen, one tick later, so that every device says so.
      Returns 1 when local state changed. */
  applyFreezePayload(root: string, payload: TaskFreezeSyncPayload): number {
    let row = this.db
      .prepare("SELECT id, tasks_frozen_at, tasks_unfrozen_at FROM threads WHERE root = ? AND folded(title) = folded(?)")
      .get(root, payload.thread) as { id: number; tasks_frozen_at: number; tasks_unfrozen_at: number } | undefined;
    if (!row) {
      const created = this.ensureThread(root, payload.thread, Math.max(payload.frozen_at, payload.unfrozen_at));
      row = { id: created.id, tasks_frozen_at: 0, tasks_unfrozen_at: 0 };
    }
    const unfrozenAt = Math.max(row.tasks_unfrozen_at, payload.unfrozen_at);
    let frozenAt = Math.max(row.tasks_frozen_at, payload.frozen_at);
    if (frozenAt === unfrozenAt && frozenAt > 0) frozenAt += 1;
    if (frozenAt === row.tasks_frozen_at && unfrozenAt === row.tasks_unfrozen_at) return 0;
    this.db
      .prepare("UPDATE threads SET tasks_frozen_at = ?, tasks_unfrozen_at = ?, tasks_frozen = ? WHERE id = ?")
      .run(frozenAt, unfrozenAt, frozenAt > unfrozenAt ? 1 : 0, row.id);
    return 1;
  }

  /** Ends the open tasks of frozen threads: those that were claimed or posted
      on a device that didn't know of the freeze yet. */
  endFrozenTasks(root: string): void {
    const rows = this.db
      .prepare(
        `SELECT k.doc, t.tasks_frozen_at AS frozen_at FROM tasks k JOIN threads t ON t.root = k.root AND folded(t.title) = folded(k.thread_title)
         WHERE k.root = ? AND k.deleted = 0 AND t.deleted = 0 AND t.tasks_frozen_at > t.tasks_unfrozen_at`
      )
      .all(root) as (Pick<TaskRow, "doc"> & { frozen_at: number })[];
    for (const row of rows) {
      const task = this.parse(row);
      if (task && isOpenState(task.state)) this.write(root, endFrozenTask(task, row.frozen_at));
    }
  }

  /** Notes what is about to go to the relay. If the answer gets lost, the
      relay's record is recognized as this device's own the next time. */
  markSending(root: string, payload: Uint8Array): void {
    const task = parseTaskRecord(JSON.parse(new TextDecoder().decode(payload)));
    if (task) this.db.prepare("UPDATE tasks SET sent = ? WHERE root = ? AND task_id = ?").run(fingerprint(task), root, task.task_id);
  }

  /** Records that the relay holds this version. Another process may have
      gone further by now, so this only moves forward. */
  markSynced(root: string, taskId: string, version: number): void {
    this.db.prepare("UPDATE tasks SET synced_version = MAX(COALESCE(synced_version, 0), ?) WHERE root = ? AND task_id = ?").run(version, root, taskId);
  }

  /** Applies a task payload from the relay. The relay is the arbiter: any
      version newer than the one this row last agreed with replaces it, even
      over local changes that were never pushed (they lost the race). Returns
      1 when local state changed. */
  applySyncPayload(root: string, payload: TaskSyncPayload): number {
    const task = parseTaskRecord(payload);
    if (!task) return 0;
    const row = this.readRow(root, task.task_id);
    const remoteVersion = task.updated_at;
    if (row) {
      const agreed = row.synced_version ?? -1;
      if (remoteVersion <= agreed) return 0;
      // Sent from here, only the answer never came. What changed since then stays.
      if (row.sent === fingerprint(task) && row.updated_at >= remoteVersion) {
        this.markSynced(root, task.task_id, remoteVersion);
        return 0;
      }
      // A local change never pushed, replaced by different content (two
      // devices can even reach the same version number from one base).
      const local = this.parse(row);
      if (row.updated_at > agreed && (!local || canonicalJson(local) !== canonicalJson(task))) {
        this.conflicts += 1;
        console.error(`ctxfile sync: task ${task.task_id} changed on another device first; its version replaces the local one`);
      }
    }
    // Create the thread if this device has never seen it, but never bump an
    // existing thread's clock here: that would re-push the thread on the next
    // sync for no change at all.
    const threadExists = this.db
      .prepare("SELECT 1 FROM threads WHERE root = ? AND folded(title) = folded(?)")
      .get(root, task.thread);
    if (!threadExists) this.ensureThread(root, task.thread, task.created_at);
    this.write(root, task);
    this.markSynced(root, task.task_id, remoteVersion);
    return 1;
  }

  /** Counts for the dashboard and status lines. */
  counts(root: string, now = Date.now()): { open: number; proposals: number; awaitingApproval: number } {
    const tasks = this.list(root, now);
    return {
      open: tasks.filter((t) => isOpenState(t.state)).length,
      proposals: tasks.filter((t) => t.state === "proposed").length,
      awaitingApproval: tasks.filter((t) => t.state === "awaiting_approval").length,
    };
  }
}
