import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ignore from "ignore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRootDir, loadConfig } from "../src/config.js";
import { UserError } from "../src/user-error.js";

describe("loadConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-config-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tryLoad = (): unknown => {
    try {
      return loadConfig({ root: dir, env: {} });
    } catch (error) {
      return error;
    }
  };

  it("applies defaults when no config file exists", () => {
    const config = loadConfig({ root: dir, env: {} });
    expect(config.root).toBe(dir);
    expect(config.tokenBudget).toBe(50_000);
    expect(config.maxFileTokens).toBe(4_000);
    expect(config.cacheMaxAgeMs).toBe(30_000);
    expect(config.notion.token).toBeNull();
    expect(config.notion.pageIds).toEqual([]);
    expect(config.ollama.baseUrl).toBe("http://localhost:11434");
    expect(config.ollama.summarize).toBe(false);
  });

  it("merges .ctxfile.json from the root", () => {
    writeFileSync(
      path.join(dir, ".ctxfile.json"),
      JSON.stringify({
        tokenBudget: 20_000,
        ollama: { summarize: true, model: "qwen3:4b" },
        notion: { pageIds: ["abc123"] },
      })
    );
    const config = loadConfig({ root: dir, env: {} });
    expect(config.tokenBudget).toBe(20_000);
    expect(config.maxFileTokens).toBe(4_000);
    expect(config.ollama.summarize).toBe(true);
    expect(config.ollama.model).toBe("qwen3:4b");
  });

  it("takes NOTION_TOKEN and OLLAMA_BASE_URL from env", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ notion: { pageIds: ["p1"] } }));
    const config = loadConfig({
      root: dir,
      env: { NOTION_TOKEN: "ntn_test", OLLAMA_BASE_URL: "http://127.0.0.1:9999" },
    });
    expect(config.notion.token).toBe("ntn_test");
    expect(config.notion.pageIds).toEqual(["p1"]);
    expect(config.ollama.baseUrl).toBe("http://127.0.0.1:9999");
  });

  it("clears pageIds when no token is available", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ notion: { pageIds: ["p1"] } }));
    const config = loadConfig({ root: dir, env: {} });
    expect(config.notion.pageIds).toEqual([]);
  });

  it("accepts every consult provider type, including openrouter", () => {
    writeFileSync(
      path.join(dir, ".ctxfile.json"),
      JSON.stringify({
        consult: {
          providers: [
            { type: "anthropic", model: "claude-sonnet-5" },
            { type: "openai-compatible", baseUrl: "https://api.example.com/v1", model: "gpt-test" },
            { type: "openrouter", model: "openai/gpt-5.2", apiKeyEnv: "OPENROUTER_API_KEY" },
            { type: "ollama", model: "qwen3:8b" },
          ],
        },
      })
    );
    const config = loadConfig({ root: dir, env: {} });
    expect(config.consult.providers).toHaveLength(4);
    expect(config.consult.providers[2]).toEqual({ type: "openrouter", model: "openai/gpt-5.2", apiKeyEnv: "OPENROUTER_API_KEY" });
  });

  it("rejects an unknown consult provider type", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ consult: { providers: [{ type: "banana" }] } }));
    expect(() => loadConfig({ root: dir, env: {} })).toThrow(/\.ctxfile\.json/);
  });

  it("throws for a root that is not a directory", () => {
    expect(() => loadConfig({ root: path.join(dir, "nope"), env: {} })).toThrow(/not a directory/i);
  });

  it("throws for an invalid config file", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), "{not json");
    expect(() => loadConfig({ root: dir, env: {} })).toThrow(/\.ctxfile\.json/);
  });

  it("tells where a settings file is broken, but not what is in it", () => {
    for (const content of ["the velvet secret", '{\n  "a": velvet\n}', '{"a": "velvet']) {
      writeFileSync(path.join(dir, ".ctxfile.json"), content);
      const refused = tryLoad();
      expect(refused).toBeInstanceOf(UserError);
      expect((refused as Error).message).toContain(".ctxfile.json");
      expect((refused as Error).message).not.toMatch(/velvet|secret|Unexpected/);
    }
    writeFileSync(path.join(dir, ".ctxfile.json"), '{\n  "a": 1,\n}');
    expect((tryLoad() as Error).message).toContain("(line 3 column 1)");
  });

  it("names the settings it can't use, but not what is in them", () => {
    const settings = { tokenBudget: "velvet", tasks: { proposals: "velvet" }, vaults: [{ path: "notes" }, { path: 7 }], sessions: true };
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify(settings));
    const refused = tryLoad();
    expect(refused).toBeInstanceOf(UserError);
    const { message } = refused as Error;
    for (const name of [".ctxfile.json", "tokenBudget", "tasks.proposals", "vaults.1.path", "sessions"]) expect(message).toContain(name);
    expect(message).not.toMatch(/velvet|[{}]|"code"|\n/);
  });

  it("says a setting it doesn't know on one short line, whatever its name does to a terminal", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ ["no\u001b[2J\n\u202e" + "x".repeat(5_000)]: 1 }));
    const { message } = tryLoad() as Error;
    expect(message).toContain("no[2J xxx");
    expect(message).not.toMatch(/[\u0000-\u001f\u202e]/);
    expect(message.length).toBeLessThan(400);
  });

  it("names a few of many settings it can't use", () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ include: Array.from({ length: 200 }, () => 7) }));
    expect((tryLoad() as Error).message.length).toBeLessThan(600);
  });

  describe.skipIf(process.platform === "win32")("with a link where the settings are expected", () => {
    let outside: string;
    beforeEach(() => void (outside = mkdtempSync(path.join(os.tmpdir(), "cb-config-outside-"))));
    afterEach(() => rmSync(outside, { recursive: true, force: true }));

    it("follows it only inside the project", () => {
      mkdirSync(path.join(dir, "config"));
      writeFileSync(path.join(dir, "config", "ctxfile.json"), JSON.stringify({ tokenBudget: 123 }));
      symlinkSync(path.join("config", "ctxfile.json"), path.join(dir, ".ctxfile.json"));
      expect(loadConfig({ root: dir, env: {} }).tokenBudget).toBe(123);
    });

    it("opens nothing outside the project, and says what to do", () => {
      writeFileSync(path.join(outside, "mine.json"), JSON.stringify({ velvet: 1, tokenBudget: 123 }));
      symlinkSync(path.join(outside, "mine.json"), path.join(dir, ".ctxfile.json"));
      const refused = tryLoad();
      expect(refused).toBeInstanceOf(UserError);
      expect((refused as Error).message).toMatch(/is a link.*--config/s);
      expect((refused as Error).message).not.toContain("velvet");
      // The user's own word for it.
      expect(() => loadConfig({ root: dir, env: {}, configPath: path.join(outside, "mine.json") })).toThrow("invalid");
    });

    it.each([".env", "id_rsa", ".git/config"])("opens no %s of the project as settings", (name) => {
      mkdirSync(path.join(dir, ".git"));
      writeFileSync(path.join(dir, name), JSON.stringify({ tokenBudget: 123 }));
      symlinkSync(name, path.join(dir, ".ctxfile.json"));
      expect(tryLoad()).toBeInstanceOf(UserError);
    });

    it("says so when it leads nowhere", () => {
      symlinkSync(path.join(outside, "gone.json"), path.join(dir, ".ctxfile.json"));
      expect(tryLoad()).toBeInstanceOf(UserError);
    });
  });

  it("supports an explicit configPath", () => {
    const custom = path.join(dir, "custom.json");
    writeFileSync(custom, JSON.stringify({ tokenBudget: 123 }));
    const config = loadConfig({ root: dir, configPath: custom, env: {} });
    expect(config.tokenBudget).toBe(123);
  });
});

describe("paths in the config", () => {
  it("start at the home folder after a ~, and at the project otherwise", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cb-paths-"));
    const load = (settings: object) => {
      writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify(settings));
      return loadConfig({ root: dir, env: {} });
    };
    try {
      const home = load({ voice: { whisperPath: "~/bin/whisper", modelPath: "~/m.bin", audioDir: "~/notes" } });
      expect(home.voice).toEqual({
        whisperPath: path.join(os.homedir(), "bin", "whisper"),
        modelPath: path.join(os.homedir(), "m.bin"),
        audioDir: path.join(os.homedir(), "notes"),
      });
      const here = load({ voice: { whisperPath: "whisper-cli", modelPath: "m.bin", audioDir: "notes" }, vaults: [{ path: "vault" }] });
      expect(here.voice).toEqual({ whisperPath: "whisper-cli", modelPath: path.join(dir, "m.bin"), audioDir: path.join(dir, "notes") });
      expect(here.vaults[0]!.path).toBe(path.join(dir, "vault"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("vaults config", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-vaultcfg-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeConfig(vaults: unknown): void {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ vaults }));
  }

  it("defaults to no vaults", () => {
    const config = loadConfig({ root: dir, env: {} });
    expect(config.vaults).toEqual([]);
  });

  it("resolves ~ to the home directory and defaults name to the basename", () => {
    writeConfig([{ path: "~/SomeVault/" }]);
    const config = loadConfig({ root: dir, env: {} });
    expect(config.vaults).toHaveLength(1);
    expect(config.vaults[0]!.path).toBe(path.join(os.homedir(), "SomeVault"));
    expect(config.vaults[0]!.name).toBe("SomeVault");
    expect(config.vaults[0]!.include).toEqual([]);
    expect(config.vaults[0]!.exclude).toEqual([]);
  });

  it("rejects duplicate resolved vault names", () => {
    writeConfig([{ path: "~/A/Vault" }, { path: "~/B/Vault" }]);
    expect(() => loadConfig({ root: dir, env: {} })).toThrow(/duplicate vault name/i);
  });

  it("auto-excludes a vault that lies inside the project root from the file walk", () => {
    mkdirSync(path.join(dir, "notes"));
    writeConfig([{ path: path.join(dir, "notes") }]);
    const config = loadConfig({ root: dir, env: {} });
    expect(config.exclude).toContain("notes/**");
  });

  it.skipIf(process.platform === "win32")("leaves a vault out of the file walk by its true place, links followed", () => {
    mkdirSync(path.join(dir, "real [1]", "notes"), { recursive: true });
    symlinkSync(path.join(dir, "real [1]"), path.join(dir, "link"));
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ vaults: [{ path: "./link/notes" }] }));
    const config = loadConfig({ root: dir, env: {} });
    expect(ignore().add(config.exclude).ignores("real [1]/notes/a.md")).toBe(true);
    expect(ignore().add(config.exclude).ignores("real 1/notes/a.md")).toBe(false);
    mkdirSync(path.join(dir, "wh?t"));
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ vaults: [{ path: "./wh?t" }] }));
    expect(ignore().add(loadConfig({ root: dir, env: {} }).exclude).ignores("wh?t/a.md")).toBe(true);
  });

  it("keeps vaults outside the root out of the exclude list", () => {
    writeConfig([{ path: "~/ElsewhereVault" }]);
    const config = loadConfig({ root: dir, env: {} });
    expect(config.exclude).toEqual([]);
  });

  it("carves the project subtree out of a vault's own exclude when the root is nested inside it", () => {
    // The root is a subdirectory of the vault (e.g. `ctxfile init` detecting
    // a parent Obsidian vault) — the reverse of the already-covered
    // vault-under-root case. Without the carve-out the vault connector
    // would re-walk the whole project and double-read every markdown file.
    const parentVault = mkdtempSync(path.join(os.tmpdir(), "cb-vaultcfg-parent-"));
    const nestedRoot = path.join(parentVault, "projects", "myproj");
    mkdirSync(nestedRoot, { recursive: true });
    try {
      writeFileSync(path.join(nestedRoot, ".ctxfile.json"), JSON.stringify({ vaults: [{ path: parentVault }] }));
      const config = loadConfig({ root: nestedRoot, env: {} });
      expect(config.vaults).toHaveLength(1);
      expect(config.vaults[0]!.exclude).toContain("projects/myproj/**");
    } finally {
      rmSync(parentVault, { recursive: true, force: true });
    }
  });

  it("loads fine (and warns) when a vault path is identical to the project root", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      writeConfig([{ path: dir }]);
      const config = loadConfig({ root: dir, env: {} });
      expect(config.vaults).toHaveLength(1);
      expect(config.vaults[0]!.path).toBe(dir);
      expect(spy).toHaveBeenCalled();
      expect(spy.mock.calls.some(([msg]) => typeof msg === "string" && /overlap|identical/i.test(msg))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("loads fine (no throw) and warns when a vault path sits under a sensitive root", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // Use ~/.ssh rather than a hardcoded POSIX /etc: /etc resolves to
      // "D:\etc" on Windows and matches no sensitive entry, whereas the
      // home-relative markers are portable across platforms.
      const sensitive = path.join(os.homedir(), ".ssh", "some-ctxfile-test-vault");
      writeConfig([{ path: sensitive }]);
      const config = loadConfig({ root: dir, env: {} });
      expect(config.vaults).toHaveLength(1);
      expect(config.vaults[0]!.path).toBe(sensitive);
      expect(spy).toHaveBeenCalled();
      expect(spy.mock.calls.some(([msg]) => typeof msg === "string" && /is under|\.ssh/i.test(msg))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("resolveRootDir: forgiving about how clients start ctxfile", () => {
  it("uses an explicit --root, relative to the working directory", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ctxfile-root-"));
    expect(resolveRootDir("sub", {}, dir)).toBe(path.join(dir, "sub"));
    expect(resolveRootDir(dir, { CLAUDE_PROJECT_DIR: "/elsewhere" }, "/")).toBe(dir);
    rmSync(dir, { recursive: true, force: true });
  });

  it("falls back to CLAUDE_PROJECT_DIR, then the working directory, when no root is given", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "ctxfile-claude-project-"));
    expect(resolveRootDir(undefined, { CLAUDE_PROJECT_DIR: project }, "/")).toBe(project);
    expect(resolveRootDir(undefined, { CLAUDE_PROJECT_DIR: path.join(project, "missing") }, project)).toBe(project);
    expect(resolveRootDir(undefined, {}, project)).toBe(project);
    rmSync(project, { recursive: true, force: true });
  });

  it("ignores a placeholder the client did not expand, instead of serving a folder named after it", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "ctxfile-placeholder-"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(resolveRootDir("${workspaceFolder}", {}, project)).toBe(project);
    expect(resolveRootDir("${CLAUDE_PROJECT_DIR:-.}", { CLAUDE_PROJECT_DIR: project }, "/")).toBe(project);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    rmSync(project, { recursive: true, force: true });
  });
});
