import { autoCaptureBlocked, clearBehaviorState, readBehaviorState, writeBehaviorState } from "./behavior.js";
import type { ResolvedConfig } from "./config.js";
import { readTasksSwitch, writeTasksSwitch, type TasksSwitchState } from "./storage/task-store.js";
import { singleLine } from "./tasks.js";

/**
 * What stops agents: `ctxfile pause` and `ctxfile tasks off`. Both hold for
 * every project, so they are kept in ctxfile's own folder, which no project's
 * settings can move. The project's data folder gets a copy: versions from
 * before this one look only there.
 */
type Folders = Pick<ResolvedConfig, "ownDir" | "cacheDir" | "askedCacheDir">;

const written = ({ ownDir, cacheDir }: Folders): string[] => [...new Set([ownDir, cacheDir])];

/**
 * Older versions used the folder a project's settings name without asking, and
 * kept the user's stops there. So those count before the user agrees to that
 * folder. It can only add a stop: nothing else is taken from it, or written.
 */
const heeded = (folders: Folders): string[] => [...written(folders), ...(folders.askedCacheDir === null ? [] : [folders.askedCacheDir])];

export const tasksOff = (folders: Folders): boolean => heeded(folders).some((dir) => readTasksSwitch(dir).off);

export function switchTasks(folders: Folders, state: TasksSwitchState): void {
  for (const dir of written(folders)) writeTasksSwitch(dir, state);
}

const pausedIn = (folders: Folders): string | undefined => heeded(folders).find((dir) => readBehaviorState(dir).paused);

/** Why an automatic save must not happen right now; null when it may. */
export const captureStop = (folders: Folders): string | null => autoCaptureBlocked(pausedIn(folders) ?? folders.cacheDir).reason;

export function pauseCapture(folders: Folders, pausedAt: string): void {
  for (const dir of written(folders)) writeBehaviorState(dir, { ...readBehaviorState(dir), paused: true, pausedAt });
}

export function resumeCapture(folders: Folders): void {
  for (const dir of written(folders)) writeBehaviorState(dir, { ...readBehaviorState(dir), paused: false, pausedAt: undefined });
}

const remains = ({ askedCacheDir }: Folders, what: string, again: string): string =>
  `${what} for this project: an older version of ctxfile stored that in ${singleLine(askedCacheDir ?? "")}, the data folder its settings name. ` +
  `ctxfile changes nothing there until you agree to that folder. Run 'ctxfile allow', then '${again}' again.`;

/** What to tell the user when tasks were turned on and are still off here; null when they are on. */
export const remainingTasksStop = (folders: Folders): string | null =>
  tasksOff(folders) ? remains(folders, "Tasks are still OFF", "ctxfile tasks on") : null;

/** The same for automatic saves after `ctxfile resume`. */
export const remainingPause = (folders: Folders): string | null =>
  pausedIn(folders) === undefined ? null : remains(folders, "Automatic saves are still paused", "ctxfile resume");

/** Keeps the answer to `ctxfile init`. Only a yes ends a pause. */
export function setConsent(folders: Folders, autoCapture: boolean, consentAt: string): void {
  writeBehaviorState(folders.cacheDir, { ...readBehaviorState(folders.cacheDir), autoCapture, consentAt });
  if (autoCapture) resumeCapture(folders);
}

/** Takes the consent back and leaves a pause as it is. False when there was no consent to take back. */
export function forgetConsent(folders: Folders): boolean {
  const { autoCapture, paused, pausedAt } = readBehaviorState(folders.cacheDir);
  clearBehaviorState(folders.cacheDir);
  if (paused) writeBehaviorState(folders.cacheDir, { autoCapture: false, paused, pausedAt });
  return autoCapture;
}
