import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Reading a project's git without running anything of the project. A folder
 * that somebody handed over brings its own `.git`, and git starts the programs
 * its settings name: a file monitor, filters, hooks, a signature check, and
 * whatever fetches a part that is missing.
 */

/** Runs git with these arguments in the project, and says what it wrote. */
export type RunGit = (args: string[]) => Promise<string>;

/** For every git command: nothing is fetched, asked for or written. */
export const CLOSED_GIT_ENV = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: "none",
  GIT_TERMINAL_PROMPT: "0",
} as const;

const CLOSED = ["core.fsmonitor=false", "core.hooksPath=/dev/null", "log.showSignature=false"];

/** Runs git without the programs that the project's settings name. Filters
    have names of their own, so git is asked for them first. */
export async function closedGit(run: RunGit): Promise<RunGit> {
  const keys = await run(["config", "-z", "--name-only", "--get-regexp", "^filter\\."]).catch((error: unknown) => {
    // How git says that there are none.
    if (error instanceof Error && "code" in error && error.code === 1) return "";
    throw error;
  });
  const names = new Set(keys.split("\0").flatMap((key) => /^filter\.(.*)\.[^.]+$/s.exec(key)?.[1] ?? []));
  // Git takes everything after the first "=" for the value.
  if ([...names].some((name) => name.includes("="))) throw new Error("This project's git settings name a filter that can't be switched off.");
  const filters = [...names].flatMap((name) => ["clean=", "smudge=", "process=", "required=false"].map((setting) => `filter.${name}.${setting}`));
  const switches = [...CLOSED, ...filters].flatMap((setting) => ["-c", setting]);
  return (args) => run([...switches, ...args]);
}

/** Git in this folder. It starts elsewhere, because Windows would also look
    for the program itself in the folder it starts in. */
export function gitIn(root: string): RunGit {
  return (args) =>
    new Promise((resolve, reject) => {
      const options = { cwd: path.dirname(process.execPath), env: { ...process.env, ...CLOSED_GIT_ENV }, maxBuffer: 64 * 1024 * 1024, windowsHide: true };
      execFile("git", ["-C", root, ...args], options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
}
