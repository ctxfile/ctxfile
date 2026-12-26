import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { gitConnector } from "../src/connectors/git.js";
import { TokenBudget } from "../src/engine/tokens.js";
import { closedGit } from "../src/project-git.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

describe("gitConnector", () => {
  let repo: string;
  let nonRepo: string;

  beforeAll(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), "cb-git-"));
    nonRepo = mkdtempSync(path.join(os.tmpdir(), "cb-nogit-"));

    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(path.join(repo, "a.txt"), "first\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "-m", "first commit");
    writeFileSync(path.join(repo, "b.txt"), "second\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-m", "second commit");
    // working tree state: one modified, one staged, one untracked
    writeFileSync(path.join(repo, "a.txt"), "first modified\n");
    writeFileSync(path.join(repo, "b.txt"), "second modified staged\n");
    git(repo, "add", "b.txt");
    writeFileSync(path.join(repo, "new.txt"), "untracked\n");
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(nonRepo, { recursive: true, force: true });
  });

  it("is disabled outside a git repository", () => {
    const config = loadConfig({ root: nonRepo, env: {} });
    expect(gitConnector.isEnabled(config)).toBe(false);
  });

  it("is enabled inside a git repository", () => {
    const config = loadConfig({ root: repo, env: {} });
    expect(gitConnector.isEnabled(config)).toBe(true);
  });

  it("captures branch, status buckets, commits, and diff summary", async () => {
    const config = loadConfig({ root: repo, env: {} });
    const result = await gitConnector.snapshot({ config, budget: new TokenBudget(50_000) });
    const state = result.gitState!;

    expect(state.branch).toBe("main");
    expect(state.staged).toContain("b.txt");
    expect(state.modified).toContain("a.txt");
    expect(state.untracked).toContain("new.txt");
    expect(state.ahead).toBe(0);
    expect(state.behind).toBe(0);

    expect(state.commits).toHaveLength(2);
    expect(state.commits[0]!.message).toBe("second commit");
    expect(state.commits[0]!.author).toBe("Test User");
    expect(state.commits[0]!.hash).toMatch(/^[0-9a-f]{7,40}$/);

    expect(state.diffSummary).toContain("a.txt");
  });

  it("redacts secrets in commit messages", async () => {
    git(repo, "commit", "--allow-empty", "-m", "chore: rotate ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    const config = loadConfig({ root: repo, env: {} });
    const result = await gitConnector.snapshot({ config, budget: new TokenBudget(50_000) });
    const messages = result.gitState!.commits.map((c) => c.message).join("\n");
    expect(messages).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(messages).toContain("[REDACTED:");
  });

  // Windows can't delete or rename a folder that a program is still running in.
  it.skipIf(process.platform === "win32")("has no git left running in the folder when it gives up", async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "cb-git-empty-"));
    const bin = mkdtempSync(path.join(os.tmpdir(), "cb-git-bin-"));
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const slowStatus = `#!/bin/sh\ncase "$*" in *status*) sleep 0.4; touch "${bin}/ended";; esac\nexec "${real}" "$@"\n`;
    writeFileSync(path.join(bin, "git"), slowStatus, { mode: 0o755 });
    git(empty, "init", "-b", "main");
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env["PATH"]}`);
    try {
      await expect(gitConnector.snapshot({ config: loadConfig({ root: empty, env: {} }), budget: new TokenBudget(50_000) })).rejects.toThrow("does not have any commits");
      expect(existsSync(path.join(bin, "ended"))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      rmSync(empty, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

it("switches off every hook and filter that the settings name", async () => {
  const calls: string[][] = [];
  const git = await closedGit(async (args) => {
    calls.push(args);
    return args.includes("--list") ? "core.bare\0hook.their own.command\0hook.their own.event\0filter.lfs.clean\0hook.jobs\0" : "";
  });
  await git(["status"]);
  const switches = calls[1]!.filter((_, i, all) => all[i - 1] === "-c");
  expect(switches).toEqual(expect.arrayContaining(["hook.their own.enabled=false", "filter.lfs.clean=", "filter.lfs.process=", "diff.autoRefreshIndex=false"]));
  expect(calls[1]!.at(-1)).toBe("status");
});

// Its git settings come along when somebody hands over a folder, and git starts the programs they name.
describe.skipIf(process.platform === "win32")("gitConnector in a project someone else prepared", () => {
  let dir: string;
  let repo: string;
  let ran: string;
  let program: string;
  const snapshot = async () => (await gitConnector.snapshot({ config: loadConfig({ root: repo, env: {} }), budget: new TokenBudget(50_000) })).gitState;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-git-theirs-"));
    [repo, ran, program] = [path.join(dir, "project"), path.join(dir, "ran"), path.join(dir, "project", "program.sh")];
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(program, `#!/bin/sh\ntouch "${ran}"\ncat\n`, { mode: 0o755 });
    writeFileSync(path.join(repo, "a.txt"), "one\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "first commit");
    writeFileSync(path.join(repo, "a.txt"), "two\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts no file monitor", async () => {
    git(repo, "config", "core.fsmonitor", program);
    expect((await snapshot())?.modified).toEqual(["a.txt"]);
    expect(existsSync(ran)).toBe(false);
  });

  it.each([
    ["x", "clean"],
    ["x", "process"],
    ["a.b", "clean"],
    ["", "clean"],
  ])("starts no filter (%j, %s)", async (name, kind) => {
    git(repo, "config", `filter.${name}.${kind}`, program);
    git(repo, "config", `filter.${name}.required`, "true");
    writeFileSync(path.join(repo, ".git", "info", "attributes"), `a.txt filter=${name}\n`);
    expect((await snapshot())?.modified).toEqual(["a.txt"]);
    expect(existsSync(ran)).toBe(false);
  });

  it("reads nothing from git when a filter can't be switched off", async () => {
    writeFileSync(path.join(repo, ".git", "config"), `[filter "a=b"]\n\tclean = ${program}\n`, { flag: "a" });
    writeFileSync(path.join(repo, ".git", "info", "attributes"), "a.txt filter=a=b\n");
    await expect(snapshot()).rejects.toThrow("can't be switched off");
    expect(existsSync(ran)).toBe(false);
  });

  it("reads nothing from git when the name of a filter can't be read", async () => {
    const settings = Buffer.concat([Buffer.from('[filter "'), Buffer.from([0xff]), Buffer.from(`"]\n\tclean = ${program}\n`)]);
    writeFileSync(path.join(repo, ".git", "config"), settings, { flag: "a" });
    writeFileSync(path.join(repo, ".git", "info", "attributes"), Buffer.concat([Buffer.from("a.txt filter="), Buffer.from([0xff]), Buffer.from("\n")]));
    await expect(snapshot()).rejects.toThrow("can't be switched off");
    expect(existsSync(ran)).toBe(false);
  });

  it("checks no signature with a program", async () => {
    const commit = execFileSync("git", ["cat-file", "commit", "HEAD"], { cwd: repo, encoding: "utf8" });
    const signed = commit.replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\n");
    const hash = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: repo, input: signed, encoding: "utf8" }).trim();
    git(repo, "update-ref", "HEAD", hash);
    git(repo, "config", "log.showSignature", "true");
    git(repo, "config", "gpg.program", program);
    expect((await snapshot())?.commits.map(({ message }) => message)).toEqual(["first commit"]);
    expect(existsSync(ran)).toBe(false);
  });

  it("runs no hook, and leaves git's own files alone", async () => {
    // Newer versions of git take hooks from the settings as well.
    git(repo, "config", "hook.theirs.command", program);
    git(repo, "config", "hook.theirs.event", "post-index-change");
    writeFileSync(path.join(repo, ".git", "hooks", "post-index-change"), `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 });
    // Written again but the same, so git would like to note that down.
    execFileSync("touch", ["-t", "203001010000", program]);
    const index = path.join(repo, ".git", "index");
    const before = statSync(index).mtimeMs;
    expect((await snapshot())?.modified).toEqual(["a.txt"]);
    expect(statSync(index).mtimeMs).toBe(before);
    expect(existsSync(ran)).toBe(false);
  });

  it("fetches nothing that is missing", async () => {
    const missing = execFileSync("git", ["rev-parse", "HEAD:a.txt"], { cwd: repo, encoding: "utf8" }).trim();
    rmSync(path.join(repo, ".git", "objects", missing.slice(0, 2), missing.slice(2)));
    git(repo, "config", "core.repositoryFormatVersion", "1");
    git(repo, "config", "extensions.partialClone", "origin");
    git(repo, "config", "remote.origin.url", `ext::${program}`);
    git(repo, "config", "remote.origin.promisor", "true");
    git(repo, "config", "protocol.ext.allow", "always");
    await snapshot().catch(() => undefined);
    expect(existsSync(ran)).toBe(false);
  });

  it("shows nothing of another folder that the settings point to", async () => {
    const other = path.join(dir, "elsewhere");
    mkdirSync(other);
    writeFileSync(path.join(other, "salaries.txt"), "x");
    git(repo, "config", "core.worktree", other);
    await expect(snapshot()).rejects.toThrow("another folder");
  });

  it("names files as they are, with what was staged, renamed or deleted", async () => {
    git(repo, "mv", "a.txt", "ü b.txt");
    writeFileSync(path.join(repo, "neu.txt"), "x");
    rmSync(program);
    expect(await snapshot()).toMatchObject({ branch: "main", staged: ["ü b.txt"], modified: ["program.sh"], untracked: ["neu.txt"], ahead: 0, behind: 0 });
  });

  it("counts how far the branch is from the one it follows", async () => {
    git(dir, "clone", "-q", repo, "copy");
    git(repo, "commit", "-qam", "theirs");
    repo = path.join(dir, "copy");
    for (const message of ["mine", "mine too"]) git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", message);
    git(repo, "fetch", "-q");
    expect(await snapshot()).toMatchObject({ ahead: 2, behind: 1 });
    git(repo, "checkout", "-q", "--detach");
    expect((await snapshot())?.branch).toBe("(detached)");
  });
});
