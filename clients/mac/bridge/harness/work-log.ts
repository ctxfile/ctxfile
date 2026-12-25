import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { accesses, agentIDs } from "../../shared/voice.js";
import { overlap } from "../protection.js";

const going = z.object({
  lead: z.enum(agentIDs),
  agents: z.array(z.enum(agentIDs)).min(1),
  kind: z.enum(["solo", "team"]),
  access: z.enum(accesses),
  root: z.string().optional(),
  thread: z.string().optional(),
  /** Redacted and short, just enough to recognize it. */
  task: z.string().max(400),
  startedAt: z.number(),
  /** Whether files were being changed at that moment. */
  changing: z.boolean(),
});
/** Work that was going on when its station was last heard of. */
export type Going = z.infer<typeof going>;

const note = z.object({
  /** When the computer started. After a restart the same process number means nothing. */
  boot: z.number(),
  changing: z.array(z.object({ root: z.string(), since: z.number() })),
  jobs: z.array(going),
});
type Note = z.infer<typeof note>;

const boot = () => Date.now() - uptime() * 1000;
/** A little longer than an agent's longest turn. */
const LONGEST = 16 * 60_000;
const OLD = 3 * 24 * 3_600_000;

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * A small note on disk about what this station's agents are doing. It outlives a crash, so the next
 * station can say what was cut off, and it keeps two stations from changing one project at once.
 */
export class WorkLog {
  private last = "";

  constructor(
    private readonly folder: string,
    private readonly id = process.pid,
  ) {}

  save(current: Omit<Note, "boot">) {
    const text = current.jobs.length || current.changing.length ? JSON.stringify(current) : "";
    if (text === this.last) return;
    this.last = text;
    const file = this.id + ".json";
    this.write(file, text ? { boot: boot(), ...current } : undefined);
  }

  private write(file: string, content: Note | undefined) {
    const path = join(this.folder, file);
    try {
      if (!content) return rmSync(path, { force: true });
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      // Written whole or not at all, since another station may be reading it.
      writeFileSync(path + ".new", JSON.stringify(content), { mode: 0o600 });
      renameSync(path + ".new", path);
    } catch {
      console.error("Work can’t be noted down");
    }
  }

  private read(file: string): Note | undefined {
    try {
      return note.safeParse(JSON.parse(readFileSync(join(this.folder, file), "utf8"))).data;
    } catch {
      return undefined;
    }
  }

  private others(): { file: string; pid: number }[] {
    try {
      return readdirSync(this.folder).flatMap((file) => {
        const pid = Number(/^(\d+)\.json$/.exec(file)?.[1]);
        return pid && pid !== this.id ? [{ file, pid }] : [];
      });
    } catch {
      return [];
    }
  }

  private current(pid: number, found: Note | undefined): boolean {
    return !!found && Math.abs(found.boot - boot()) < 120_000 && running(pid);
  }

  /** Whether another station on this computer is changing files in this project right now. */
  elsewhere(root: string): boolean {
    return this.others().some(({ file, pid }) => {
      const found = this.read(file);
      return this.current(pid, found) && !!found?.changing.some((item) => Date.now() - item.since < LONGEST && overlap(item.root, root));
    });
  }

  /** What stations that are gone left unfinished. Each is only ever told once, and stays for later when it isn't `ours`. */
  lost(ours: (job: Going) => boolean = () => true): Going[] {
    return this.others().flatMap(({ file, pid }) => {
      const found = this.read(file);
      if (this.current(pid, found)) return [];
      const mine = join(this.folder, file + "." + this.id);
      try {
        // Of two stations starting at once, only one gets to move it.
        renameSync(join(this.folder, file), mine);
        rmSync(mine);
      } catch {
        return [];
      }
      const jobs = found?.jobs.filter((job) => Date.now() - job.startedAt < OLD) ?? [];
      const others = jobs.filter((job) => !ours(job));
      if (found && others.length) this.write(file, { ...found, changing: [], jobs: others });
      return jobs.filter(ours);
    });
  }
}
