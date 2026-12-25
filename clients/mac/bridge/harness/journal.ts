import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export interface JournalEntry {
  event: "tool" | "job" | "voice" | "permission";
  name: string;
  outcome: string;
  /** How long it took. For a permission, how long the user thought about it. */
  ms: number;
  agents?: string[];
  access?: string;
  /** Who answered in this job, with which model and how fast, or why not. */
  replies?: { agent: string; model?: string; ms: number; problem?: string }[];
  /** How often agents answered each other, and whether that settled it. */
  rounds?: number;
  agreed?: boolean;
}
export type Journal = (entry: JournalEntry) => void;

/** One line per tool call, job and voice connection, for finding out what ran. Never holds tasks, replies or paths. */
export function fileJournal(file: string, limit = 1_000_000): Journal {
  return (entry) => {
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > limit) renameSync(file, file + ".1");
      appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
    } catch {
      console.error("Harness journal unavailable");
    }
  };
}
