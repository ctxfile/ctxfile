import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { merged } from "../activity.js";
import { execute } from "../github.js";
import { perform, type DesktopServices } from "../service.js";

const secret = "sk-" + "Z".repeat(32);
let root: string;
const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", ...args], {
  cwd: root, env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8",
}).trim();
const services: DesktopServices = { request: async () => { throw new Error("Unexpected network"); } };
const activity = () => perform({ action: "activity", root }, services);
const repo = "example/badges";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mac-git-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup() {
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test Fixture");
  git("config", "user.email", "private@example.org");
  git("remote", "add", "origin", "https://github.com/" + repo + ".git");
  git("commit", "-q", "--allow-empty", "-m", "Initial");
  git("branch", "feature");
  git("commit", "-q", "--allow-empty", "-m", "Fix " + secret + " (#51)");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("checkout", "-q", "feature");
}

it("keeps the current branch distinct from cached main and refreshes changed paths on every review", async () => {
  setup();
  writeFileSync(join(root, ".env.local"), secret);
  writeFileSync(join(root, "new.ts"), "private source");
  const result = await activity();
  expect(result.repository).toBe(repo);
  for (const term of ["feature", "origin/main", "(#51)", "new.ts", "Test Fixture", "1 behind", "REDACTED"])
    expect(result.text).toContain(term);
  for (const term of [secret, "private@example.org", "private source", ".env", root])
    expect(result.text).not.toContain(term);
  git("add", "new.ts");
  expect((await activity()).text).toContain("staged");
});

it("reports real merge commits independently of squash-style subjects", async () => {
  setup();
  git("merge", "--no-ff", "main", "-m", "Integrate the pilot");
  expect((await activity()).text).toMatch(/Merge commits[\s\S]*Integrate the pilot/);
});

it("starts no program that the project's own settings name", async () => {
  setup();
  const [program, ran] = [join(root, "program.sh"), join(root, "..", basename(root) + "-ran")];
  writeFileSync(program, '#!/bin/sh\ntouch "' + ran + '"\ncat\n', { mode: 0o755 });
  writeFileSync(join(root, "note.txt"), "one\n");
  git("add", "note.txt");
  git("commit", "-q", "-m", "Add a note");
  writeFileSync(join(root, ".git/info/attributes"), "note.txt filter=theirs\n");
  for (const key of ["filter.theirs.clean", "core.fsmonitor", "gpg.program"]) git("config", key, program);
  git("config", "filter.theirs.required", "true");
  writeFileSync(join(root, "note.txt"), "two\n");
  try {
    expect((await activity()).text).toContain("unstaged M · note.txt");
    expect(existsSync(ran)).toBe(false);
  } finally {
    rmSync(ran, { force: true });
  }
});

it("does not walk up into another repository or follow a linked .git folder", async () => {
  setup();
  const child = join(root, "child");
  mkdirSync(child);
  const inspect = () => perform({ action: "activity", root: child }, services);
  expect((await inspect()).text).toContain("No Git");
  symlinkSync(join(root, ".git"), join(child, ".git"));
  expect((await inspect()).text).not.toContain("Initial");
});

it("refuses credential-bearing or changed origins before contacting GitHub", async () => {
  setup();
  const check = () => perform({ action: "merged", root, repository: repo }, services);
  git("remote", "set-url", "origin", "https://token@github.com/example/badges.git");
  expect((await activity()).repository).toBeUndefined();
  expect((await check()).error).toBe("github");
  git("remote", "set-url", "origin", "git@github.com:another/owner.git");
  expect((await check()).error).toBe("github");
});

it("checks the reviewed repository with GET only and sorts by merge time, including squash merges", async () => {
  setup();
  const calls: string[] = [];
  const result = await merged(root, repo, async ({ command, args }) => {
    if (command === "git") return execute({ command, args, root });
    expect(args.slice(0, 5)).toEqual(["api", "--hostname", "github.com", "--method", "GET"]);
    calls.push(args[5]!);
    if (args[5] === "repos/" + repo) return "release/main";
    return JSON.stringify([1, 3, 2].map(number => ({
      number, title: "Update\n" + number, author: null, sha: null, merged: "2026-10-0" + number + "T11:00:00Z",
    })));
  });
  expect(calls).toEqual(["repos/" + repo, "repos/" + repo + "/pulls?state=closed&sort=updated&direction=desc&per_page=100&base=release%2Fmain"]);
  expect(result).toMatch(/#3 .*Update 3\n#2 .*Update 2\n#1 .*Update 1/);
});

it("works without a remote or commits and excludes private filenames", async () => {
  git("init", "-q", "-b", "empty");
  writeFileSync(join(root, "private.pem"), "sensitive");
  const result = await activity();
  expect(result.repository).toBeUndefined();
  expect(result.text).toContain("No readable commits");
  expect(result.text).not.toContain("private.pem");
});
