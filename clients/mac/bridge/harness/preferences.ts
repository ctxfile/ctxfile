import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { agentIDs, agentNames, workKinds, type Choice, type Preferences as Choices, type WorkKind } from "../../shared/voice.js";

const saved = z.record(z.string(), z.unknown());
const choice = z.enum([...agentIDs, "ask"]);

/** What agents are called, in any spelling. The voice can't share a name with one of them. */
const agents = new Set([...Object.values(agentNames), "chat", "gpt", "codex"].map((name) => name.toLowerCase()));

/** A name the user gives the voice. It ends up in what the voice is told, so only letters get through. */
export function voiceName(text: string): { name: string } | { problem: string } {
  const name = text.trim().replace(/\s+/g, " ");
  if (!/^\p{L}[\p{L}\p{M}'’ -]{1,23}$/u.test(name) || name.split(" ").length > 3) return { problem: "Use a name of 2 to 24 letters." };
  if (agents.has(name.toLowerCase().replaceAll(" ", ""))) return { problem: name + " is already an agent’s name. Pick another one." };
  return { name };
}

/**
 * What the voice is called, and which agent does which kind of work when the user names nobody. One small
 * file that every station on this computer shares, so a choice made by voice, on the phone or in settings
 * is the same choice.
 */
export class Preferences {
  all: Choices = {};
  name?: string;

  constructor(private readonly file: string) {
    this.reload();
  }

  reload() {
    ({ all: this.all, name: this.name } = this.read());
  }

  /** Throws when it can't be kept. */
  set(kinds: WorkKind[], wanted?: Choice) {
    this.write((next) => {
      for (const kind of kinds) {
        if (wanted) next.all[kind] = wanted;
        else delete next.all[kind];
      }
    });
  }

  /** Throws when it can't be kept. */
  rename(name: string) {
    this.write((next) => (next.name = name));
  }

  /** Starts from what is on disk now, because another station may have written since. */
  private write(change: (next: { all: Choices; name?: string }) => void) {
    const next = this.read();
    change(next);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    // Written aside first, so a crash never leaves half a file.
    const draft = this.file + "." + process.pid;
    writeFileSync(draft, JSON.stringify({ ...next.all, name: next.name }, null, 2) + "\n", { mode: 0o600 });
    renameSync(draft, this.file);
    ({ all: this.all, name: this.name } = next);
  }

  private read(): { all: Choices; name?: string } {
    try {
      const values = saved.parse(JSON.parse(readFileSync(this.file, "utf8")));
      const named = typeof values.name === "string" ? voiceName(values.name) : undefined;
      const all: Choices = Object.fromEntries(
        workKinds.flatMap((kind) => {
          const found = choice.safeParse(values[kind]);
          return found.success ? [[kind, found.data]] : [];
        }),
      );
      return { all, name: named && "name" in named ? named.name : undefined };
    } catch {
      // Nothing chosen yet, or not readable. Either way the user can simply choose again.
      return { all: {} };
    }
  }
}
