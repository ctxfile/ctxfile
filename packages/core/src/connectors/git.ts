import { existsSync } from "node:fs";
import path from "node:path";
import { truncateToTokens } from "../engine/tokens.js";
import type { GitState } from "../engine/types.js";
import { realPath } from "../paths.js";
import { closedGit, gitIn, type RunGit } from "../project-git.js";
import { redactContent } from "../redact.js";
import type { Connector, SnapshotInput } from "./types.js";

const COMMIT_LIMIT = 15;
// Cap the diff summary so a huge working tree can't blow up the snapshot.
const DIFF_SUMMARY_MAX_TOKENS = 2_000;

function redact(text: string): string {
  return redactContent(text).text;
}

/** The changes inside a submodule are its own, and looking for them would start git there. */
const SUBMODULES = "--ignore-submodules=dirty";

async function readStatus(git: RunGit): Promise<Omit<GitState, "commits" | "diffSummary">> {
  const state = { branch: "(detached)", staged: [] as string[], modified: [] as string[], untracked: [] as string[], ahead: 0, behind: 0 };
  const entries = (await git(["status", "--porcelain=v2", "--branch", "-z", SUBMODULES])).split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? "";
    const [kind, about = "", ...rest] = entry.split(" ");
    if (kind === "#" && about === "branch.head") state.branch = rest.join(" ");
    if (kind === "#" && about === "branch.ab") [state.ahead, state.behind] = [Math.abs(Number(rest[0])), Math.abs(Number(rest[1]))];
    if (kind === "?") state.untracked.push(entry.slice(2));
    if (kind !== "1" && kind !== "2" && kind !== "u") continue;
    // Fields without a name come before the path: 6 more, or 7 for a rename and 8 for a conflict.
    const file = rest.slice({ 1: 6, 2: 7, u: 8 }[kind]).join(" ");
    if (kind === "2") i++; // the name it had before
    if (kind !== "u" && about[0] !== ".") state.staged.push(file);
    else state.modified.push(file);
  }
  return state;
}

async function readCommits(git: RunGit): Promise<GitState["commits"]> {
  const log = await git(["log", "-z", `--max-count=${COMMIT_LIMIT}`, "--no-show-signature", "--no-color", "--format=%H%n%aI%n%an%n%s"]);
  return log.split("\0").filter(Boolean).map((entry) => {
    const [hash = "", date = "", author = "", ...message] = entry.split("\n");
    // Commit messages and author names are ingested content — redact them.
    return { hash, date, message: redact(message.join(" ").trim()), author: redact(author) };
  });
}

export const gitConnector: Connector = {
  name: "git",

  isEnabled(config): boolean {
    return existsSync(path.join(config.root, ".git"));
  },

  async snapshot({ config }: SnapshotInput) {
    const git = await closedGit(gitIn(config.root));
    const top = (await git(["rev-parse", "--show-toplevel"])).trim();
    if (realPath(top) !== realPath(config.root)) throw new Error("This project's git settings point to another folder.");

    const reads = [readStatus(git), readCommits(git), git(["diff", "--stat", "--no-color", "--no-ext-diff", "--no-textconv", SUBMODULES])] as const;
    // One can fail early, as the log does before the first commit. Windows keeps the folder
    // locked for as long as another still runs in it, so all of them end first.
    await Promise.allSettled(reads);
    const [status, commits, diffSummary] = await Promise.all(reads);
    const gitState: GitState = { ...status, commits, diffSummary: truncateToTokens(redact(diffSummary.trim()), DIFF_SUMMARY_MAX_TOKENS).text };
    return { gitState };
  },
};
