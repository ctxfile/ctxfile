import { execFile, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { guard } from "./guard.js";

const run = promisify(execFile);
const list = ["/bin/ps", ["-axo", "pid=,ppid=,pgid=,lstart="], { encoding: "utf8", timeout: 2_000, maxBuffer: 8_000_000, env: { LC_ALL: "C" } }] as const;
/** How often a running program is looked at. */
const PACE = 2_000;
const PATIENCE = 1_000;

interface Process {
  id: number;
  parent: number;
  group: number;
  /** When it began. The system gives numbers out again, but not with the same time. */
  born: string;
}
const parse = (output: string): Process[] =>
  output.split("\n").flatMap((line) => {
    const [, id, parent, group, born = ""] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line) ?? [];
    return id ? [{ id: Number(id), parent: Number(parent), group: Number(group), born }] : [];
  });

/**
 * Everything a program starts. Clients run commands in groups of their own, which a signal to the client's
 * group doesn't reach, and once the client is gone nothing says whose they were. So they are noted on the way.
 */
export class Family {
  private known = new Map<number, string>();
  /** Every group with someone of the family in it, and how to take it off the guard's list. */
  private readonly groups = new Map<number, () => void>();
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly root: number) {
    this.groups.set(root, guard(root));
    this.timer = setInterval(() => void this.look(), PACE);
    this.timer.unref();
  }

  private note(all: Process[]) {
    const mine = new Map(all.filter(({ id, born }) => id === this.root || this.known.get(id) === born).map((item) => [item.id, item]));
    for (let size = -1; size !== mine.size; ) {
      size = mine.size;
      for (const item of all) if (mine.has(item.parent) || item.group === this.root) mine.set(item.id, item);
    }
    this.known = new Map([...mine.values()].map(({ id, born }) => [id, born]));
    const groups = new Set([this.root, ...[...mine.values()].map(({ group }) => group)]);
    for (const group of groups) if (!this.groups.has(group)) this.groups.set(group, guard(group));
    for (const [group, release] of this.groups) {
      if (groups.has(group)) continue;
      release();
      this.groups.delete(group);
    }
  }
  private async look() {
    try {
      this.note(parse((await run(...list)).stdout));
    } catch {
      console.error("Running programs couldn’t be listed");
    }
  }

  private send(name: NodeJS.Signals | 0): boolean {
    return [...this.groups.keys()].map((group) => {
      try {
        return process.kill(-group, name);
      } catch {
        return false;
      }
    }).includes(true);
  }
  /** Reaches everyone at once, before the program can go and leave the others behind. */
  signal(name: NodeJS.Signals) {
    try {
      this.note(parse(execFileSync(...list)));
    } catch {
      console.error("Running programs couldn’t be listed");
    }
    this.send(name);
  }

  /** Ends whoever is left, by force if they won't listen, and comes back once they are gone. */
  async end(...signals: NodeJS.Signals[]) {
    clearInterval(this.timer);
    for (const name of signals.length ? signals : (["SIGTERM", "SIGKILL"] as const)) {
      if (!this.send(0)) break;
      // Some may have ended in the meantime, and their numbers may be someone else's by now.
      await this.look();
      this.send(name);
      for (let waited = 0; waited < PATIENCE && this.send(0); waited += 50) await sleep(50);
    }
    this.release();
  }
  /** Lets go of everyone, and leaves them running. */
  release() {
    clearInterval(this.timer);
    for (const release of this.groups.values()) release();
    this.groups.clear();
  }
}
