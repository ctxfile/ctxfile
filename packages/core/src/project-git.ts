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

const CLOSED = ["core.fsmonitor=false", "core.hooksPath=/dev/null", "log.showSignature=false", "diff.autoRefreshIndex=false"];
/** Settings that name a program under a name of their own. */
const NAMED = { filter: ["clean=", "smudge=", "process=", "required=false"], hook: ["enabled=false"] };

/** Runs git without the programs that the project's settings name. Filters and
    hooks have names of their own, so git is asked for its settings first. */
export async function closedGit(run: RunGit): Promise<RunGit> {
  const keys = (await run(["config", "-z", "--name-only", "--list"])).split("\0");
  const switches = CLOSED.flatMap((setting) => ["-c", setting]);
  for (const [section, settings] of Object.entries(NAMED)) {
    const names = new Set(keys.flatMap((key) => new RegExp(`^${section}\\.(.*)\\.[^.]+$`, "s").exec(key)?.[1] ?? []));
    for (const name of names) {
      // Git takes everything after the first "=" for the value, and a name that isn't valid text arrives here as another one.
      if (/[=\uFFFD]/.test(name)) throw new Error("This project's git settings name a program that can't be switched off.");
      switches.push(...settings.flatMap((setting) => ["-c", `${section}.${name}.${setting}`]));
    }
  }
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
