import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOrCreateApprovalKey } from "../src/approval-keys.js";
import { installBehavior, uninstallBehavior, writeBehaviorState } from "../src/behavior.js";
import { installHook, uninstallHook } from "../src/hooks.js";
import { placeInProject, replaceFile } from "../src/project-files.js";
import { writeTasksSwitch } from "../src/storage/task-store.js";
import { UserError } from "../src/user-error.js";
import { appendVaultToConfig } from "../src/vault-detect.js";

// Links need a right that Windows gives only to some.
describe.skipIf(process.platform === "win32")("writing into a project that has links in it", () => {
  let outside: string;
  let root: string;
  /** A file of the user's that no command may touch. */
  let mine: string;

  beforeEach(() => {
    outside = mkdtempSync(path.join(os.tmpdir(), "cb-mine-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-project-"));
    mine = path.join(outside, "mine.txt");
    writeFileSync(mine, "my own file");
  });
  afterEach(() => {
    expect(readFileSync(mine, "utf8")).toBe("my own file");
    expect(readdirSync(outside)).toEqual(["mine.txt"]);
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  const link = (to: string, name: string): void => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    symlinkSync(to, path.join(root, name));
  };

  it("finds the place of a file that is there or not, without links", () => {
    const place = placeInProject(root, "a/b/c.txt");
    expect(place.endsWith(path.join("a", "b", "c.txt"))).toBe(true);
    replaceFile(place, "one");
    expect(placeInProject(root, "a/b/c.txt")).toBe(place);
    expect(readFileSync(path.join(root, "a/b/c.txt"), "utf8")).toBe("one");
  });

  it.each([
    ["the file", (to: string) => link(to, "out/file.md")],
    ["the folder", () => link(outside, "out")],
    ["a file that isn't there yet", () => link(path.join(outside, "new.md"), "out/file.md")],
    ["a folder that isn't there yet", () => link(path.join(outside, "new"), "out")],
  ])("refuses when %s leads out of the project, whatever links it accepts", (_what, make) => {
    make(mine);
    for (const links of ["none", "folders", "markdown"] as const) {
      expect(() => placeInProject(root, "out/file.md", { links })).toThrow(UserError);
      expect(() => placeInProject(root, "out/file.md", { links })).toThrow(/out.* is a link/);
    }
  });

  it("accepts links inside the project only as far as asked", () => {
    mkdirSync(path.join(root, "real"));
    writeFileSync(path.join(root, "real", "page.md"), "");
    writeFileSync(path.join(root, "real", "script.sh"), "");
    link("real", "folder");
    link("real/page.md", "page.md");
    link("real/script.sh", "script.md");
    link(".git", "hidden");
    mkdirSync(path.join(root, ".git"));
    const place = (file: string, links: "none" | "folders" | "markdown") => () => path.relative(placeInProject(root, "."), placeInProject(root, file, { links }));
    expect(place("folder/new.md", "none")).toThrow(UserError);
    expect(place("folder/new.md", "folders")()).toBe(path.join("real", "new.md"));
    expect(place("page.md", "folders")).toThrow(UserError);
    expect(place("page.md", "markdown")()).toBe(path.join("real", "page.md"));
    expect(place("script.md", "markdown")).toThrow(UserError);
    expect(place("hidden/new.md", "markdown")).toThrow(UserError);
  });

  it("says plainly when something else is in the way", () => {
    writeFileSync(path.join(root, "taken"), "");
    mkdirSync(path.join(root, "file.md"));
    expect(() => placeInProject(root, "taken/file.md")).toThrow(/taken is not a folder/);
    expect(() => placeInProject(root, "file.md")).toThrow(/file\.md is not a file/);
  });

  it("replaces a file in one step: it keeps its rights, and a second name for it keeps the old content", () => {
    const [file, twin] = ["file.txt", "twin.txt"].map((name) => path.join(root, name));
    writeFileSync(file!, "old");
    chmodSync(file!, 0o640);
    linkSync(file!, twin!);
    replaceFile(file!, "new");
    expect(readFileSync(file!, "utf8")).toBe("new");
    expect(statSync(file!).mode & 0o777).toBe(0o640);
    expect(readFileSync(twin!, "utf8")).toBe("old");
    replaceFile(path.join(root, "secret"), "x", 0o600);
    expect(statSync(path.join(root, "secret")).mode & 0o777).toBe(0o600);
    expect(readdirSync(root).sort()).toEqual(["file.txt", "secret", "twin.txt"]);
  });

  it.each([
    ["claude-code", ".claude/skills/ctxfile/SKILL.md"],
    ["cursor", ".cursor/rules/ctxfile.mdc"],
    ["opencode", ".opencode/skills/ctxfile/SKILL.md"],
    ["agents-md", "AGENTS.md"],
    ["gemini", "GEMINI.md"],
  ] as const)("doesn't write the behaviors for %s through a link out of the project, and removes nothing there", (harness, file) => {
    link(mine, file);
    expect(() => installBehavior(harness, root)).toThrow(UserError);
    rmSync(path.join(root, file));
    if (!file.includes("/")) return;
    const folder = path.dirname(path.dirname(file));
    rmSync(path.join(root, folder), { recursive: true });
    const elsewhere = mkdtempSync(path.join(os.tmpdir(), "cb-elsewhere-"));
    try {
      link(elsewhere, folder);
      expect(() => installBehavior(harness, root)).toThrow(UserError);
      expect(readdirSync(elsewhere)).toEqual([]);
      const theirs = path.join(elsewhere, path.relative(folder, file));
      mkdirSync(path.dirname(theirs), { recursive: true });
      writeFileSync(theirs, "somebody else's");
      expect(() => uninstallBehavior(harness, root)).toThrow(UserError);
      expect(readFileSync(theirs, "utf8")).toBe("somebody else's");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("follows the links projects use to share one set of instructions", () => {
    writeFileSync(path.join(root, "CLAUDE.md"), "# Rules\n");
    link("CLAUDE.md", "AGENTS.md");
    mkdirSync(path.join(root, ".agents", "skills"), { recursive: true });
    link("../.agents/skills", ".claude/skills");
    installBehavior("agents-md", root);
    installBehavior("claude-code", root);
    expect(lstatSync(path.join(root, "AGENTS.md")).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(root, "CLAUDE.md"), "utf8")).toContain("ctxfile: automatic context checkpointing");
    expect(existsSync(path.join(root, ".agents/skills/ctxfile/SKILL.md"))).toBe(true);
    expect(uninstallBehavior("agents-md", root).action).toBe("stripped");
    expect(uninstallBehavior("claude-code", root).action).toBe("removed");
    expect(readFileSync(path.join(root, "CLAUDE.md"), "utf8")).toBe("# Rules\n");
    expect(readdirSync(path.join(root, ".agents/skills"))).toEqual([]);
  });

  it("never removes a folder of the project a link stands for", () => {
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "SKILL.md"), "theirs");
    link("../../src", ".claude/skills/ctxfile");
    uninstallBehavior("claude-code", root);
    expect(readFileSync(path.join(root, "src", "SKILL.md"), "utf8")).toBe("theirs");
  });

  it("doesn't write a commit hook through a link when the hooks lie in the project", () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    git("init", "--quiet");
    git("config", "core.hooksPath", ".husky");
    link(mine, ".husky/pre-commit");
    mkdirSync(path.join(root, "packages", "app"), { recursive: true });
    for (const from of [root, path.join(root, "packages", "app")]) {
      expect(() => installHook(from)).toThrow(UserError);
      expect(() => uninstallHook(from)).toThrow(UserError);
    }
    rmSync(path.join(root, ".husky"), { recursive: true });
    link(outside, ".husky");
    expect(() => installHook(root)).toThrow(UserError);
    rmSync(path.join(root, ".husky"));
    expect(installHook(root).action).toBe("created");
    expect(existsSync(path.join(root, ".husky", "pre-commit"))).toBe(true);
  });

  it("doesn't write settings through a link left where the new file is prepared", () => {
    const settings = path.join(root, ".ctxfile.json");
    link(mine, `.ctxfile.json.${process.pid}.tmp`);
    expect(appendVaultToConfig(settings, "/v/one", [])).toBe("written");
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ vaults: [{ path: "/v/one" }] });
  });

  it("replaces links in a data folder instead of writing through them", () => {
    for (const name of ["behavior.json", "tasks.json", "approval-key.json"]) link(mine, name);
    writeBehaviorState(root, { autoCapture: true, paused: false });
    writeTasksSwitch(root, { off: true });
    const { keyId } = loadOrCreateApprovalKey(root);
    expect(loadOrCreateApprovalKey(root).keyId).toBe(keyId);
    expect(statSync(path.join(root, "approval-key.json")).mode & 0o777).toBe(0o600);
  });
});
