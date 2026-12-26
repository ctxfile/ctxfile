import { autoCaptureBlocked, clearBehaviorState, readBehaviorState, writeBehaviorState } from "./behavior.js";
import type { ResolvedConfig } from "./config.js";
import { readTasksSwitch, writeTasksSwitch, type TasksSwitchState } from "./storage/task-store.js";

/**
 * What stops agents: `ctxfile pause` and `ctxfile tasks off`. Both hold for
 * every project, so they are kept in ctxfile's own folder, which no project's
 * settings can move. The project's data folder gets a copy: versions from
 * before this one look only there.
 */
type Folders = Pick<ResolvedConfig, "ownDir" | "cacheDir">;

const both = ({ ownDir, cacheDir }: Folders): string[] => [...new Set([ownDir, cacheDir])];

export const tasksOff = (folders: Folders): boolean => both(folders).some((dir) => readTasksSwitch(dir).off);

export function switchTasks(folders: Folders, state: TasksSwitchState): void {
  for (const dir of both(folders)) writeTasksSwitch(dir, state);
}

const isPaused = (folders: Folders): boolean => both(folders).some((dir) => readBehaviorState(dir).paused);

/** Why an automatic save must not happen right now; null when it may. */
export function captureStop(folders: Folders): string | null {
  return autoCaptureBlocked(isPaused(folders) && !readBehaviorState(folders.cacheDir).paused ? folders.ownDir : folders.cacheDir).reason;
}

export function pauseCapture(folders: Folders, pausedAt: string): void {
  for (const dir of both(folders)) writeBehaviorState(dir, { ...readBehaviorState(dir), paused: true, pausedAt });
}

export function resumeCapture(folders: Folders): void {
  for (const dir of both(folders)) writeBehaviorState(dir, { ...readBehaviorState(dir), paused: false, pausedAt: undefined });
}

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
