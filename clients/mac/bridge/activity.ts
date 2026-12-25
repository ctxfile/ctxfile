import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeniedPath } from "ctxfile";
import { z } from "zod";
import { execute, githubOrigin, type Runner } from "./github.js";

const repository = z.string().max(200).regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/);
export const activityRequests = [
  z.strictObject({ action: z.literal("activity"), root: z.string().startsWith("/") }),
  z.strictObject({ action: z.literal("merged"), root: z.string().startsWith("/"), repository }),
] as const;

type Read = (...args: string[]) => Promise<string>;
function reader(root: string, run: Runner): Read {
  return (...args) => run({
    command: "git", root,
    args: ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false", ...args],
  });
}

async function selectedRoot(root: string, read: Read) {
  const entry = lstatSync(join(root, ".git"), { throwIfNoEntry: false });
  return !!entry && (entry.isDirectory() || entry.isFile()) && await read("rev-parse", "--show-toplevel") === root;
}

function line(value: string, length = 180) {
  return value.replace(/\p{Cc}/gu, " ").slice(0, length);
}

async function defaultRef(read: Read) {
  const prefix = "refs/remotes/origin/";
  const names = await read("for-each-ref", "--format=%(refname)", prefix);
  const refs = new Set(names.split("\n"));
  if (refs.has(prefix + "HEAD")) {
    const target = await read("symbolic-ref", prefix + "HEAD");
    if (target.startsWith(prefix) && refs.has(target)) return target;
  }
  return [prefix + "main", prefix + "master"].find((name) => refs.has(name));
}

async function changes(read: Read) {
  const status = await read("status", "--porcelain=v1", "-z", "--no-renames", "--ignore-submodules=all");
  const files = status.split("\0").filter(Boolean);
  if (!files.length) return "Working tree clean";
  const visible = files.filter((row) => !row.slice(3).split("/").some((part) =>
    part.startsWith(".") || isDeniedPath(part) || /^(keys|node_modules|secrets?)$/i.test(part)));
  const rows = visible.slice(0, 20).map((row) => {
    const state = row.startsWith("??") ? "untracked" : [
      row[0] !== " " ? "staged " + row[0] : "",
      row[1] !== " " ? "unstaged " + row[1] : "",
    ].filter(Boolean).join(", ");
    return state + " · " + line(row.slice(3), 120);
  });
  return ["Working tree changes (paths only)", ...rows, rows.length < files.length ? "Some paths omitted" : ""]
    .filter(Boolean).join("\n");
}

async function history(read: Read, ref: string, merges = false) {
  const rows = await read("log", "--first-parent", ...(merges ? ["--merges", "-5"] : ["-8"]),
    "--format=%h %cs %an · %s", ref, "--");
  return rows ? rows.split("\n").map((row) => line(row)).join("\n") : "None in available history";
}

export async function activity(root: string, run: Runner = execute) {
  const read = reader(root, run);
  const name = line(basename(root));
  if (!await selectedRoot(root, read)) return { text: "Selected folder · " + name + "\nNo Git repository at this folder root." };
  const [branch, base, repo, status, current] = await Promise.all([
    read("symbolic-ref", "--short", "HEAD").catch(() => "detached HEAD"),
    defaultRef(read).catch(() => undefined),
    githubOrigin(root, run).catch(() => undefined),
    changes(read).catch(() => "Working tree status unavailable"),
    history(read, "HEAD").catch(() => "No readable commits"),
  ]);
  const sections = ["Selected project · " + name + " · Local Git · " + line(branch),
    "Local snapshot only. Remote-tracking references may be stale."];
  const target = base ?? "HEAD";
  if (base) {
    const [log, delta] = await Promise.all([
      history(read, base).catch(() => "Unavailable"),
      read("rev-list", "--left-right", "--count", "HEAD..." + base).catch(() => ""),
    ]);
    const counts = /^(\d+)\s+(\d+)$/.exec(delta);
    const label = base.slice("refs/remotes/".length);
    if (counts) sections.push("Current branch vs " + label + " · " + counts[1] + " ahead, " + counts[2] + " behind");
    sections.push("Recent commits on cached " + label + " (includes squash commits)\n" + log);
  }
  const includeCheckout = !base || !sections.some((s) => s.endsWith("\n" + current));
  if (includeCheckout) sections.push("Current checkout commits\n" + current);
  sections.push("Merge commits on " + target.replace(/^refs\/remotes\//, "") + " (excludes squash merges)\n" +
    await history(read, target, true).catch(() => "Unavailable"));
  if (base && includeCheckout) {
    sections.push("Merge commits on current checkout (excludes squash merges)\n" +
      await history(read, "HEAD", true).catch(() => "Unavailable"));
  }
  sections.push(status);
  return { text: sections.join("\n\n"), repository: repository.safeParse(repo).data };
}

const pull = z.object({
  number: z.number().int().positive(), title: z.string(), author: z.string().nullable(),
  merged: z.string().datetime(), sha: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
});

export async function merged(root: string, expected: string, run: Runner = execute) {
  if (!await selectedRoot(root, reader(root, run)) || await githubOrigin(root, run) !== expected)
    throw new Error("Repository changed");
  const get = (path: string, filter: string) => run({
    command: "gh", root,
    args: ["api", "--hostname", "github.com", "--method", "GET", "repos/" + expected + path, "--jq", filter],
  });
  const base = await get("", ".default_branch");
  if (!base || base.length > 255 || /\s/.test(base)) throw new Error("Unknown default branch");
  const result = await get("/pulls?state=closed&sort=updated&direction=desc&per_page=100&base=" + encodeURIComponent(base),
    "[.[] | select(.merged_at != null) | {number, title, author: .user.login, merged: .merged_at, sha: .merge_commit_sha}]");
  const rows = pull.array().parse(JSON.parse(result)).sort((a,b) => b.merged.localeCompare(a.merged)).slice(0, 8);
  return ["GitHub · " + expected + " · Merged PRs into " + base + " · checked " + new Date().toISOString(),
    "From the 100 most recently updated closed pull requests, newest merge first.",
    ...rows.map((pr) => "#" + pr.number + " · " + pr.merged + " · " + (pr.author ?? "unknown") +
      " · " + (pr.sha?.slice(0, 8) ?? "") + " · " + line(pr.title)),
    ...(rows.length ? [] : ["No merged pull requests in this window."])].join("\n");
}
