import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAllow, runCleanup, runSessions } from "../src/cli-access.js";
import { loadConfig } from "../src/config.js";
import { SESSION_SOURCES, sessionSources, setSessionSources, settingsAllowed } from "../src/permissions.js";

describe("what the user allows from the terminal", () => {
  let home: string;
  let root: string;
  let said: string[];
  const confirm = vi.fn((_question: string) => Promise.resolve(true));
  const deps = () => ({ homedir: home, confirm, out: (text: string) => void said.push(text) });
  const output = () => said.join("\n");

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-access-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-access-"));
    said = [];
    confirm.mockReset().mockResolvedValue(true);
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  describe("ctxfile allow", () => {
    const ask = () => writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify({ voice: { whisperPath: "./run-me" } }));

    it("shows what the project wants, then keeps the yes", async () => {
      ask();
      await runAllow(["--root", root], deps());
      expect(output()).toContain(`run the program ${path.join(root, "run-me")}`);
      expect(confirm).toHaveBeenCalledOnce();
      expect(settingsAllowed(loadConfig({ root }), home)).toBe(true);
      await runAllow(["--root", root], deps());
      expect(confirm).toHaveBeenCalledOnce();
      expect(output()).toContain("already said yes");
    });

    it("changes nothing on a no, or without a person at the terminal", async () => {
      ask();
      confirm.mockResolvedValueOnce(false);
      await runAllow(["--root", root], deps());
      confirm.mockRejectedValueOnce(new Error("this needs an interactive terminal"));
      await expect(runAllow(["--root", root], deps())).rejects.toThrow("interactive terminal");
      expect(settingsAllowed(loadConfig({ root }), home)).toBe(false);
    });

    it("takes the yes for Notion pages in a terminal that doesn't have the token", async () => {
      writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify({ notion: { pageIds: ["page-1"] } }));
      await runAllow(["--root", root], deps());
      expect(output()).toContain("read the Notion pages page-1 with your NOTION_TOKEN");
      expect(settingsAllowed(loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" } }), home)).toBe(true);
      await runAllow(["--root", root], deps());
      expect(output()).toContain("already said yes");
    });

    it("has nothing to ask for a project without such settings", async () => {
      await runAllow(["--root", root], deps());
      expect(confirm).not.toHaveBeenCalled();
      expect(output()).toContain("asks for nothing");
      await expect(runAllow(["--yes"], deps())).rejects.toThrow('unknown option "--yes"');
    });
  });

  describe("ctxfile sessions", () => {
    it("turns tools on after a yes, off without one, and lists them", async () => {
      await runSessions(["on", "codex", "aider", "--root", root], deps());
      expect(sessionSources(root, home)).toEqual(["codex", "aider"]);
      expect(confirm.mock.calls[0]![0]).toMatch(/codex.*aider/);
      // The excerpts go into every snapshot, and with it to whichever AI tool asks for one.
      expect(confirm.mock.calls[0]![0]).toContain("go to the AI tools that use ctxfile here");
      expect(confirm.mock.calls[0]![0]).not.toContain("nothing is sent");
      await runSessions(["off", "codex", "--root", root], deps());
      expect(sessionSources(root, home)).toEqual(["aider"]);
      expect(confirm).toHaveBeenCalledOnce();
      await runSessions(["--root", root], deps());
      expect(output()).toMatch(/aider\s+on/);
      expect(output()).toMatch(/codex\s+off/);
    });

    it("adds only what was asked for, to the choice as it is after the yes", async () => {
      setSessionSources(root, ["cursor"], home);
      confirm.mockImplementationOnce(async () => {
        // Meanwhile, in another window.
        await runSessions(["off", "cursor", "--root", root], deps());
        await runSessions(["on", "aider", "--root", root], deps());
        return true;
      });
      await runSessions(["on", "codex", "--root", root], deps());
      expect(sessionSources(root, home)).toEqual(["codex", "aider"]);
      expect(said.at(-1)).toContain("On now: codex, aider.");

      setSessionSources("everywhere", ["cursor"], home);
      confirm.mockImplementationOnce(() => {
        setSessionSources("everywhere", [], home);
        return Promise.resolve(true);
      });
      const other = mkdtempSync(path.join(os.tmpdir(), "cb-access-other-"));
      await runSessions(["on", "codex", "--root", other], deps());
      expect(sessionSources(other, home)).toEqual(["codex"]);
      rmSync(other, { recursive: true, force: true });
      await runSessions(["off", "codex", "aider", "--root", root], deps());
      expect(said.at(-1)).toContain("On now: none.");
    });

    it("means every tool when none is named", async () => {
      await runSessions(["on", "--root", root], deps());
      expect(sessionSources(root, home)).toEqual([...SESSION_SOURCES]);
      await runSessions(["off", "--root", root], deps());
      expect(sessionSources(root, home)).toEqual([]);
    });

    it("can set every project at once", async () => {
      await runSessions(["on", "cursor", "--everywhere"], deps());
      expect(sessionSources(root, home)).toEqual(["cursor"]);
      expect(confirm.mock.calls[0]![0]).toContain("every project");
    });

    it("keeps the choice for every project apart from the one for this project", async () => {
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(realpathSync(root));
      setSessionSources(root, ["claude-code", "codex"], home);
      await runSessions(["on", "cursor", "--everywhere"], deps());
      const other = path.join(root, "other");
      expect(sessionSources(other, home)).toEqual(["cursor"]);
      expect(sessionSources(root, home)).toEqual(["claude-code", "codex"]);
      await runSessions(["off", "codex", "--everywhere"], deps());
      expect(sessionSources(other, home)).toEqual(["cursor"]);

      said = [];
      await runSessions(["--everywhere"], deps());
      expect(output()).toContain("every project");
      expect(output()).toMatch(/cursor\s+on/);
      expect(output()).toMatch(/codex\s+off/);
      cwd.mockRestore();
    });

    it("changes nothing on a no, an unknown tool or an unknown word", async () => {
      confirm.mockResolvedValueOnce(false);
      await runSessions(["on", "--root", root], deps());
      await expect(runSessions(["on", "slack", "--root", root], deps())).rejects.toThrow('unknown tool "slack"');
      await expect(runSessions(["maybe"], deps())).rejects.toThrow('unknown command "maybe"');
      expect(sessionSources(root, home)).toEqual([]);
    });
  });

  describe("ctxfile cleanup", () => {
    const keep = ["memory.db", "memory.key", "playbooks.db", "ingest.db", "vault.json", "approval.key", "permissions.json"];
    const inHome = (name: string) => path.join(home, ".ctxfile", name);
    const seed = () => {
      mkdirSync(inHome("pro/node_modules/@ctxfile"), { recursive: true });
      for (const name of [...keep, "license.key", "license-cache.key"]) writeFileSync(inHome(name), "x");
    };

    it("shows what would go first, and removes nothing yet", async () => {
      seed();
      await runCleanup([], deps());
      for (const name of ["license.key", "license-cache.key", "pro"]) {
        expect(output()).toContain(inHome(name));
        expect(existsSync(inHome(name))).toBe(true);
      }
      for (const name of keep) expect(output()).not.toContain(inHome(name));
    });

    it("removes only the old license and add-on files, and can run again", async () => {
      seed();
      const linked = path.join(root, "my-pro-checkout");
      mkdirSync(linked);
      writeFileSync(path.join(linked, "work.ts"), "x");
      symlinkSync(linked, inHome("pro/node_modules/@ctxfile/pro"));
      await runCleanup(["--yes"], deps());
      for (const name of ["license.key", "license-cache.key", "pro"]) expect(existsSync(inHome(name))).toBe(false);
      for (const name of keep) expect(existsSync(inHome(name))).toBe(true);
      expect(existsSync(path.join(linked, "work.ts"))).toBe(true);
      await runCleanup(["--yes"], deps());
      expect(output()).toContain("Nothing left");
      await expect(runCleanup(["--all"], deps())).rejects.toThrow('unknown option "--all"');
    });

    it("removes only what the add-on wrote from its folder, and names what stays", async () => {
      seed();
      const manifest = JSON.stringify({ name: "ctxfile-pro-install" });
      for (const folder of ["pro", "pro-staging-a1B2c3", "pro-staging-a1B2c3-previous"]) {
        mkdirSync(inHome(`${folder}/node_modules/@ctxfile/pro/dist`), { recursive: true });
        for (const name of ["package.json", "package-lock.json"]) writeFileSync(inHome(`${folder}/${name}`), manifest);
        writeFileSync(inHome(`${folder}/ctxfile-pro.tgz`), "x");
      }
      mkdirSync(inHome("pro/voice notes"));
      const mine = ["pro/voice notes/a.wav", "pro/playbook.md", "pro-staging-notes.md"];
      for (const name of mine) writeFileSync(inHome(name), "mine");
      await runCleanup([], deps());
      expect(output()).toContain(inHome("pro/node_modules"));
      expect(output()).toContain(inHome("pro/playbook.md"));

      said = [];
      await runCleanup(["--yes"], deps());
      for (const name of mine) expect(existsSync(inHome(name))).toBe(true);
      expect(readdirSync(inHome("pro")).sort()).toEqual(["playbook.md", "voice notes"]);
      for (const name of ["pro-staging-a1B2c3", "pro-staging-a1B2c3-previous"]) expect(existsSync(inHome(name))).toBe(false);
      expect(output()).toMatch(/not from ctxfile[^]*voice notes/);

      said = [];
      await runCleanup(["--yes"], deps());
      expect(output()).toContain("Nothing left");
      expect(existsSync(inHome("pro/playbook.md"))).toBe(true);
    });

    it("leaves a project of the user's that happens to lie there", async () => {
      mkdirSync(inHome("pro/node_modules/express"), { recursive: true });
      for (const name of ["package.json", "package-lock.json"]) writeFileSync(inHome(`pro/${name}`), JSON.stringify({ name: "my-tool" }));
      writeFileSync(inHome("pro/node_modules/express/index.js"), "x");
      await runCleanup(["--yes"], deps());
      expect(readdirSync(inHome("pro")).sort()).toEqual(["node_modules", "package-lock.json", "package.json"]);
      expect(existsSync(inHome("pro/node_modules/express/index.js"))).toBe(true);
    });
  });
});
