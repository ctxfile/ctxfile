import { spawnSync } from "node:child_process";

/** Whether a program is still running. One that has ended keeps its number until it is collected, and answers signals until then. */
export function running(pid: number): boolean {
  const state = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return state !== "" && !state.startsWith("Z");
}
