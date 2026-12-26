import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { loadOrCreateApprovalKey } from "../src/approval-keys.js";
import { loadConfig } from "../src/config.js";
import { fileConnector } from "../src/connectors/file.js";
import { createVaultConnectors } from "../src/connectors/vault.js";
import { TokenBudget } from "../src/engine/tokens.js";
import { allowSettings, settingsRequest } from "../src/permissions.js";

describe("fileConnector", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-files-"));
    writeFileSync(path.join(dir, ".gitignore"), "ignored.log\nbuild/\n");
    writeFileSync(path.join(dir, "ignored.log"), "should not appear");
    mkdirSync(path.join(dir, "build"));
    writeFileSync(path.join(dir, "build", "artifact.js"), "generated");
    writeFileSync(path.join(dir, ".env"), "SECRET=supersecret");
    writeFileSync(path.join(dir, "PLAN.md"), "# The Plan\nShip ctxfile.");
    writeFileSync(path.join(dir, "README.md"), "# Readme\nHello.");
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture" }));
    mkdirSync(path.join(dir, "src"));
    writeFileSync(
      path.join(dir, "src", "index.ts"),
      'const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\nexport const x = 1;\n'
    );
    writeFileSync(path.join(dir, "binary.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function snapshot(budgetTokens = 50_000) {
    const config = loadConfig({ root: dir, env: {} });
    return fileConnector.snapshot({ config, budget: new TokenBudget(budgetTokens) });
  }

  it("is always enabled", () => {
    const config = loadConfig({ root: dir, env: {} });
    expect(fileConnector.isEnabled(config)).toBe(true);
  });

  it("collects files but respects .gitignore", async () => {
    const result = await snapshot();
    const paths = result.keyFiles!.map((f) => f.path);
    expect(paths).toContain("README.md");
    expect(paths).toContain("src/index.ts");
    expect(paths).not.toContain("ignored.log");
    expect(paths).not.toContain("build/artifact.js");
  });

  it("never reads denied paths like .env", async () => {
    const result = await snapshot();
    const paths = result.keyFiles!.map((f) => f.path);
    expect(paths).not.toContain(".env");
    expect(JSON.stringify(result)).not.toContain("supersecret");
  });

  it("leaves out what Aider keeps in the project: chats are read only after the user allows it", async () => {
    for (const name of [".aider.chat.history.md", ".aider.input.history", ".aider.conf.yml"]) writeFileSync(path.join(dir, name), "the velvet plan");
    expect(JSON.stringify(await snapshot())).not.toContain("velvet plan");
  });

  it.each(["data", "my data [1]", "deep/er/store", ...(process.platform === "win32" ? [] : ["wh?t", "a*b", "!a\\\\b"])])("leaves out ctxfile's own data when it is kept in the project, in %s", async (cacheDir) => {
    const home = mkdtempSync(path.join(os.tmpdir(), "cb-files-home-"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const data = path.join(dir, cacheDir);
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, "notes.txt"), "kept by ctxfile");
    // The project can't put it back in: neither here nor in its .gitignore.
    writeFileSync(path.join(dir, ".gitignore"), `!${cacheDir}/**\n`);
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ cacheDir, include: ["**"], exclude: ["!**"], vaults: [{ path: ".", exclude: ["!**"] }] }));
    const load = () => loadConfig({ root: dir, env: {}, homedir: home });
    const read = async () => {
      const config = load();
      const input = { config, budget: new TokenBudget(50_000) };
      const notes = await Promise.all(createVaultConnectors(config, home).map((vault) => vault.snapshot(input)));
      return JSON.stringify([await fileConnector.snapshot(input), notes]);
    };
    try {
      loadOrCreateApprovalKey(data);
      writeFileSync(path.join(data, "chat.md"), "kept by ctxfile");
      // Before the yes the folder may hold what an older version kept there; after it, it is in use.
      for (const agreed of [false, true]) {
        if (agreed) allowSettings(load(), settingsRequest(load())!.hash, home);
        expect(load().cacheDir === path.join(home, ".ctxfile")).toBe(!agreed);
        const text = await read();
        expect(text).toContain("Ship ctxfile");
        expect(text).not.toMatch(/kept by ctxfile|private_key|approval-key/);
      }
    } finally {
      said.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });

  describe("with a home folder that is read as a project or as notes", () => {
    let said: MockInstance;
    beforeEach(() => void (said = vi.spyOn(console, "error").mockImplementation(() => {})));
    afterEach(() => said.mockRestore());

    /** What files and notes give when `root` is the project and `notes` a vault, with `dir` as the home folder. */
    async function read(root: string, notes: string): Promise<string> {
      const config = { ...loadConfig({ root, env: {}, homedir: dir }), vaults: [{ path: notes, name: "notes", include: [], exclude: [] }] };
      const request = settingsRequest(config);
      if (request !== null) allowSettings(config, request.hash, dir);
      const input = { config, budget: new TokenBudget(50_000) };
      const [vault] = createVaultConnectors(config, dir);
      return JSON.stringify([await fileConnector.snapshot(input), await vault!.snapshot(input)]);
    }
    const keep = (folder: string) => {
      mkdirSync(folder, { recursive: true });
      for (const name of ["chat.md", "chat.txt"]) writeFileSync(path.join(folder, name), "kept by ctxfile");
    };

    it("leaves out ~/.ctxfile, also when another data folder is in use", async () => {
      keep(path.join(dir, ".ctxfile"));
      expect(await read(dir, dir)).not.toContain("kept by ctxfile");
      writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ cacheDir: "data" }));
      keep(path.join(dir, "data"));
      const text = await read(dir, dir);
      expect(text).toContain("Ship ctxfile");
      expect(text).not.toContain("kept by ctxfile");
    });

    it.skipIf(process.platform === "win32")("leaves it out by its true place when ~/.ctxfile is a link", async () => {
      keep(path.join(dir, "dotfiles", "store"));
      symlinkSync(path.join(dir, "dotfiles", "store"), path.join(dir, ".ctxfile"));
      expect(await read(dir, dir)).not.toContain("kept by ctxfile");
    });

    it("reads nothing where the project or the notes are the data folder itself, and says so", async () => {
      const own = path.join(dir, ".ctxfile");
      keep(own);
      expect(await read(own, own)).toBe(JSON.stringify([{ keyFiles: [], plan: null }, { notes: [] }]));
      expect(said.mock.calls.join()).toMatch(/this project is the folder where ctxfile keeps its own data/);
      const project = path.join(dir, "src");
      writeFileSync(path.join(project, ".ctxfile.json"), JSON.stringify({ cacheDir: "." }));
      keep(project);
      expect(await read(project, project)).not.toContain("kept by ctxfile");
    });

    it("still reads a project that lies inside the data folder", async () => {
      const project = path.join(dir, ".ctxfile", "Workspace");
      mkdirSync(project, { recursive: true });
      writeFileSync(path.join(project, "notes.md"), "my own page");
      expect(await read(project, project)).toContain("my own page");
    });

    it.runIf(process.platform === "darwin" || process.platform === "win32")("knows the folder in upper and lower case", async () => {
      keep(path.join(dir, "Store"));
      writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ cacheDir: "sTORE" }));
      expect(await read(dir, dir)).not.toContain("kept by ctxfile");
    });
  });

  it("never reads ctxfile's own keys and tokens, wherever they lie", async () => {
    for (const folder of [dir, path.join(dir, "src")]) {
      loadOrCreateApprovalKey(folder);
      writeFileSync(path.join(folder, "vault.json"), JSON.stringify({ token: "the velvet token" }));
      writeFileSync(path.join(folder, "memory.key"), "the velvet key");
    }
    expect(JSON.stringify(await snapshot())).not.toMatch(/private_key|approval-key|velvet/);
  });

  it.each([".ctxfile", "packages/app/.ctxfile", ".CTXFILE"])("doesn't read its own exports back in from %s", async (folder) => {
    mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(path.join(dir, folder, "context.json"), '{"sessions":["the velvet plan"]}');
    writeFileSync(path.join(dir, folder, "context.md"), "the velvet plan");
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ vaults: [{ path: "." }] }));
    const config = loadConfig({ root: dir, env: {} });
    const input = { config, budget: new TokenBudget(50_000) };
    const [vault] = createVaultConnectors(config);
    expect(JSON.stringify([await fileConnector.snapshot(input), await vault!.snapshot(input)])).not.toContain("velvet plan");
  });

  it("redacts secrets in collected file content", async () => {
    const result = await snapshot();
    const indexFile = result.keyFiles!.find((f) => f.path === "src/index.ts");
    expect(indexFile).toBeDefined();
    expect(indexFile!.content).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(indexFile!.redactions).toBeGreaterThanOrEqual(1);
  });

  it("extracts the plan from PLAN.md and ranks it first", async () => {
    const result = await snapshot();
    expect(result.plan).toContain("Ship ctxfile");
    expect(result.keyFiles![0]!.path).toBe("PLAN.md");
  });

  it("never follows symlinks out of the root", async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "cb-files-outside-"));
    writeFileSync(path.join(outside, "secret.txt"), "SECRETLEAK");
    symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
    symlinkSync(outside, path.join(dir, "linkdir"));
    const result = await snapshot();
    const paths = result.keyFiles!.map((f) => f.path);
    expect(paths).not.toContain("link.txt");
    expect(paths.some((p) => p.startsWith("linkdir"))).toBe(false);
    expect(JSON.stringify(result)).not.toContain("SECRETLEAK");
    rmSync(outside, { recursive: true, force: true });
  });

  it("skips binary files", async () => {
    const result = await snapshot();
    const paths = result.keyFiles!.map((f) => f.path);
    expect(paths).not.toContain("binary.png");
  });

  it("honors include as an allowlist when set", async () => {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ notion: {}, include: ["src/**"] }));
    const config = loadConfig({ root: dir, env: {} });
    const result = await fileConnector.snapshot({ config, budget: new TokenBudget(50_000) });
    const paths = result.keyFiles!.map((f) => f.path);
    expect(paths).toContain("src/index.ts");
    expect(paths).not.toContain("README.md");
    expect(paths).not.toContain("package.json");
  });

  it("respects the token budget", async () => {
    const budget = new TokenBudget(20);
    const config = loadConfig({ root: dir, env: {} });
    const result = await fileConnector.snapshot({ config, budget });
    const total = result.keyFiles!.reduce((sum, f) => sum + f.tokens, 0);
    expect(total).toBeLessThanOrEqual(20);
  });

  it("truncates files larger than maxFileTokens", async () => {
    writeFileSync(path.join(dir, "big.txt"), "x".repeat(100_000));
    const result = await snapshot();
    const big = result.keyFiles!.find((f) => f.path === "big.txt");
    expect(big).toBeDefined();
    expect(big!.truncated).toBe(true);
    expect(big!.tokens).toBeLessThanOrEqual(4_000);
  });
});
