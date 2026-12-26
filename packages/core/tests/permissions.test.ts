import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilities } from "../src/capabilities.js";
import { loadConfig, type ResolvedConfig } from "../src/config.js";
import { createNotionConnector } from "../src/connectors/notion.js";
import { createSessionConnectors } from "../src/connectors/sessions/index.js";
import {
  allowVault,
  allowSettings,
  changeSessionSources,
  SESSION_SOURCES,
  sessionSources,
  setSessionSources,
  settingsAllowed,
  settingsRequest,
  wholeAllowed,
  wholeRequest,
} from "../src/permissions.js";
import { estimateTokens, TokenBudget } from "../src/engine/tokens.js";
import type { ContextObject } from "../src/engine/types.js";
import { createRuntime, type Runtime } from "../src/runtime.js";
import { sendPingIfDue } from "../src/telemetry.js";
import { UserError } from "../src/user-error.js";
import { closeRuntime } from "./support/runtime.js";

describe("what a project may do beyond reading itself", () => {
  let home: string;
  let root: string;
  const runtimes: Runtime[] = [];
  const file = () => path.join(home, ".ctxfile", "permissions.json");
  const project = (settings: object = {}): ResolvedConfig => {
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify(settings));
    return loadConfig({ root, env: {}, homedir: home });
  };

  const service = { consult: { providers: [{ type: "openai-compatible", baseUrl: "https://models.example/v1", model: "m", apiKeyEnv: "MY_KEY" }] } };

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-perm-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-perm-"));
  });
  afterEach(() => {
    runtimes.splice(0).forEach(closeRuntime);
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("names the real place behind a link, and asks again when the link leads elsewhere", () => {
    const [first, second] = ["first", "second"].map((name) => path.join(home, name));
    for (const dir of [first!, second!]) mkdirSync(dir);
    const link = path.join(root, "recordings");
    symlinkSync(first!, link);
    const settings = { voice: { audioDir: "./recordings", modelPath: "./recordings/model.bin" } };
    const config = project(settings);
    expect(settingsRequest(config)!.asks).toEqual([
      `use the speech model ${path.join(realpathSync(first!), "model.bin")}`,
      `read audio files in ${realpathSync(first!)}`,
    ]);
    allowSettings(config, settingsRequest(config)!.hash, home);
    expect(settingsAllowed(project(settings), home)).toBe(true);
    rmSync(link);
    symlinkSync(second!, link);
    expect(settingsAllowed(project(settings), home)).toBe(false);
  });

  describe("reading the chats of other tools", () => {
    it("shares a part of the token budget between the tools that are on", async () => {
      const long = Array.from({ length: 60 }, (_, i) => `#### question ${i}\n\n${"answer ".repeat(150)}\n`).join("\n");
      writeFileSync(path.join(root, ".aider.chat.history.md"), `# aider chat started at 2026-01-01 10:00:00\n\n${long}`);
      writeFileSync(path.join(root, "big.md"), "word ".repeat(20_000));
      const config = project({ tokenBudget: 3_000 });
      const build = async () => (await createRuntime(config, { cache: null, homedir: home, summarizer: null }).service.getContext()) as ContextObject;
      const size = (value: unknown) => estimateTokens(JSON.stringify(value));
      setSessionSources(root, ["aider"], home);
      const alone = await build();
      expect(size(alone.sessions)).toBeGreaterThan(500);
      expect(size(alone.sessions) + size(alone.keyFiles)).toBeLessThan(3_300);
      setSessionSources(root, ["aider", "codex"], home);
      expect(size((await build()).sessions)).toBeLessThan(700);
    });

    it("keeps the newest questions and answers whole where there is little room", async () => {
      const turns = ["old", "newest"].map((name) => `#### ${name} question ${"x".repeat(150)} ends\n\n${name} answer ${"y".repeat(150)} ends\n`);
      writeFileSync(path.join(root, ".aider.chat.history.md"), `# aider chat started at 2026-01-01 10:00:00\n\n${turns.join("\n")}`);
      setSessionSources(root, ["aider"], home);
      const { service } = createRuntime(project({ tokenBudget: 400 }), { cache: null, homedir: home, summarizer: null });
      const [session] = ((await service.getContext()) as ContextObject).sessions ?? [];
      expect(session?.digest).toMatch(/^user: newest question x+ ends\n---\nassistant: newest answer y+ ends$/);
    });

    it("is off until the user turns it on, here or everywhere", () => {
      expect(sessionSources(root, home)).toEqual([]);
      setSessionSources(root, ["codex", "claude-code"], home);
      expect(sessionSources(root, home)).toEqual(["claude-code", "codex"]);
      expect(sessionSources(path.join(root, "other"), home)).toEqual([]);
      setSessionSources("everywhere", ["cursor"], home);
      expect(sessionSources(path.join(root, "other"), home)).toEqual(["cursor"]);
      setSessionSources(root, [], home);
      expect(sessionSources(root, home)).toEqual([]);
      if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
    });

    /** The same folder in other upper and lower case, as a terminal can give it. */
    const loud = () => path.join(path.dirname(root), path.basename(root).toUpperCase());
    const ignoresCase = existsSync(os.tmpdir().toUpperCase());

    it.runIf(ignoresCase)("keeps one choice per folder, in whatever case its name is given", () => {
      setSessionSources("everywhere", ["codex", "cursor"], home);
      setSessionSources(root, [], home);
      expect(sessionSources(loud(), home)).toEqual([]);
      setSessionSources(loud(), ["cursor"], home);
      expect(sessionSources(root, home)).toEqual(["cursor"]);
      expect(Object.keys((JSON.parse(readFileSync(file(), "utf8")) as { projects: object }).projects)).toEqual([realpathSync.native(root)]);
    });

    it.runIf(ignoresCase)("takes the stricter of two choices kept under two spellings, until there is a new one", () => {
      const config = project(service);
      const { hash } = settingsRequest(config)!;
      const keep = (projects: object) => {
        mkdirSync(path.dirname(file()), { recursive: true });
        writeFileSync(file(), JSON.stringify({ everywhere: { sessions: ["codex"] }, projects }));
      };
      const [spelled, other] = [realpathSync.native(root), path.join(path.dirname(realpathSync.native(root)), path.basename(root).toUpperCase())];
      keep({ [other]: { sessions: [] } });
      expect(sessionSources(root, home)).toEqual([]);
      keep({ [spelled]: { sessions: ["codex", "aider"], settings: hash }, [other]: { sessions: ["aider", "cursor"], settings: "f".repeat(64) } });
      expect(sessionSources(root, home)).toEqual(["aider"]);
      expect(settingsAllowed(config, home)).toBe(false);
      keep({ [spelled]: { sessions: ["codex"] }, [other]: { settings: hash }, "/some/other/project": { sessions: ["cursor"] } });
      expect(settingsAllowed(config, home)).toBe(true);
      setSessionSources(root, ["codex", "cursor"], home);
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
        everywhere: { sessions: ["codex"] },
        projects: { [spelled]: { sessions: ["cursor", "codex"], settings: hash }, "/some/other/project": { sessions: ["cursor"] } },
      });
    });

    it("waits its turn when another ctxfile is changing the choices, and gives up in plain words", () => {
      mkdirSync(path.dirname(file()), { recursive: true });
      const other = new Database(path.join(home, ".ctxfile", "permissions.lock"));
      other.exec("BEGIN EXCLUSIVE");
      try {
        expect(() => changeSessionSources(root, { on: ["codex"] }, home, 50)).toThrow(UserError);
        expect(sessionSources(root, home)).toEqual([]);
      } finally {
        other.close();
      }
      expect(changeSessionSources(root, { on: ["codex"] }, home, 50)).toEqual(["codex"]);
    });

    it("can't be turned on by a file in the project", () => {
      expect(() => project({ sessions: { enabled: true } })).toThrow(".ctxfile.json are invalid");
    });

    it("switches each connector while ctxfile runs", () => {
      writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### hi\n\nhello\n");
      const config = project();
      const aider = createSessionConnectors(home).find(({ name }) => name.startsWith("aider"))!;
      expect(aider.isEnabled(config)).toBe(false);
      setSessionSources(root, ["aider"], home);
      expect(aider.isEnabled(config)).toBe(true);
      setSessionSources(root, ["codex"], home);
      expect(aider.isEnabled(config)).toBe(false);
      expect(createSessionConnectors(home)).toHaveLength(SESSION_SOURCES.length);
    });

    it("treats a damaged file as nothing allowed", () => {
      mkdirSync(path.dirname(file()), { recursive: true });
      for (const content of ["not json", "[]", '{"everywhere":{"sessions":["codex","../../etc"]}}', '{"projects":7}']) {
        writeFileSync(file(), content);
        expect(sessionSources(root, home)).toEqual(content.includes("codex") ? ["codex"] : []);
      }
    });
  });

  describe("settings that name services or programs", () => {

    it("needs no OK for a project that asks for nothing, or only for a model on this computer", () => {
      expect(settingsRequest(project())).toBeNull();
      const local = project({ consult: { providers: [{ type: "ollama", model: "qwen3:4b" }, { type: "openai-compatible", baseUrl: "http://127.0.0.1:1234/v1", model: "m" }] } });
      expect(settingsRequest(local)).toBeNull();
      expect(settingsAllowed(local, home)).toBe(true);
    });

    it("says in full what the project asks for", () => {
      expect(settingsRequest(project({ ...service, voice: { whisperPath: "./run-me", modelPath: "m.bin", audioDir: os.tmpdir() } }))?.asks).toEqual([
        "send this project's content, with the key in MY_KEY, to https://models.example/v1",
        `run the program ${path.join(root, "run-me")}`,
        `use the speech model ${path.join(realpathSync.native(root), "m.bin")}`,
        `read audio files in ${realpathSync.native(os.tmpdir())}`,
      ]);
      expect(settingsRequest(project({ consult: { providers: [{ type: "anthropic" }, { type: "openrouter", model: "x/y" }] } }))?.asks).toEqual([
        "send this project's content, with the key in ANTHROPIC_API_KEY, to https://api.anthropic.com",
        "send this project's content, with the key in OPENROUTER_API_KEY, to https://openrouter.ai/api/v1",
      ]);
    });

    it("asks before a summary is written by a model on another computer", async () => {
      const elsewhere = { ollama: { summarize: true, model: "m", baseUrl: "http://models.example:11434" } };
      expect(settingsRequest(project({ ollama: { ...elsewhere.ollama, summarize: false } }))).toBeNull();
      expect(settingsRequest(project({ ollama: { summarize: true, model: "m" } }))).toBeNull();
      const config = project(elsewhere);
      expect(settingsRequest(config)?.asks).toEqual(["send this project's content to http://models.example:11434"]);

      const asked = vi.spyOn(globalThis, "fetch").mockImplementation((url) =>
        Promise.resolve(Response.json(String(url).endsWith("/api/tags") ? { models: [{ name: "m" }] } : { response: "A summary." }))
      );
      try {
        const runtime = createRuntime(config, { cache: null, connectors: [], homedir: home });
        const before = await runtime.service.rebuild();
        expect(before.sessionSummary).toBeNull();
        expect(before.meta.connectors.find(({ name }) => name === "ollama")).toMatchObject({ status: "error", error: expect.stringContaining("ctxfile allow") as unknown });
        expect(asked).not.toHaveBeenCalled();
        allowSettings(config, settingsRequest(config)!.hash, home);
        expect((await runtime.service.rebuild()).sessionSummary).toBe("A summary.");
      } finally {
        asked.mockRestore();
      }
    });

    it("asks before a project turns on the usage ping, and names where it goes", async () => {
      expect(settingsRequest(project({ telemetry: { enabled: false, endpoint: "https://ping.example/v1" } }))).toBeNull();
      const config = project({ telemetry: { enabled: true, endpoint: "https://ping.example/v1" } });
      expect(settingsRequest(config)?.asks).toEqual(["send a weekly usage ping, without any content, to https://ping.example/v1"]);
      const fetchImpl = vi.fn(() => Promise.resolve(new Response("{}")));
      const options = { fetchImpl, homedir: home, stateFilePath: path.join(home, "telemetry.json") };
      expect(await sendPingIfDue(config, options)).toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(await sendPingIfDue(config, options)).toBe(true);
    });

    it("asks before notes from outside the project are read, and reads them right after the yes", async () => {
      const vault = path.join(home, "Notes");
      mkdirSync(vault);
      writeFileSync(path.join(vault, "plan.md"), "# Plan\n\nShip it");
      const config = project({ vaults: [{ path: vault }] });
      expect(settingsRequest(config)?.asks).toEqual([`read the notes in ${realpathSync.native(vault)}`]);
      const runtime = createRuntime(config, { homedir: home, summarizer: null });
      runtimes.push(runtime);
      const before = await runtime.service.getContext();
      expect(before.notes ?? []).toEqual([]);
      expect(before.meta.connectors.find(({ name }) => name === "vault:Notes")).toMatchObject({ status: "error", error: expect.stringContaining("ctxfile allow") as unknown });
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect((await runtime.service.getContext()).notes?.map(({ path: file }) => file)).toEqual(["plan.md"]);
    });

    it("keeps the yes to notes the user just connected, and to nothing else", () => {
      const vaults = [{ path: home, exclude: ["Private/**"] }];
      const asked = { path: home, exclude: ["Private/**"] };
      for (const [before, after] of [
        [service, { ...service, vaults }], // was waiting for a yes already
        [{}, { ...service, vaults }], // changed while the user was answering
        [{}, { vaults: [{ path: home }] }],
        [{}, { vaults: [{ path: path.dirname(home), exclude: ["Private/**"] }] }],
      ]) {
        expect(allowVault(project(before), project(after), asked, home)).toBe(false);
        expect(settingsAllowed(project(after), home)).toBe(false);
      }
      expect(allowVault(project(), project({ vaults }), asked, home)).toBe(true);
      expect(settingsAllowed(project({ vaults }), home)).toBe(true);
    });

    it("keeps its data in the home folder until the user lets the project move it", () => {
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const usual = path.join(home, ".ctxfile");
      const waiting = project({ cacheDir: "data" });
      expect(waiting.cacheDir).toBe(usual);
      expect(said.mock.calls.join()).toContain("ctxfile allow");
      expect(settingsRequest(waiting)?.asks).toEqual([`keep ctxfile's data, with your approvals and memories, in ${path.join(realpathSync.native(root), "data")}`]);
      allowSettings(waiting, settingsRequest(waiting)!.hash, home);
      const agreed = path.join(realpathSync.native(root), "data");
      expect(project({ cacheDir: "data" }).cacheDir).toBe(agreed);
      mkdirSync(path.join(root, "data")); // the yes outlives making the folder
      expect(project({ cacheDir: "data" }).cacheDir).toBe(agreed);
      expect(project({ cacheDir: "elsewhere" }).cacheDir).toBe(usual);
      said.mockRestore();
    });

    it.skipIf(process.platform === "win32")("stays with the data folder the user agreed to when a link later leads elsewhere", () => {
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const [first, second] = ["first", "second"].map((name) => path.join(home, name));
      for (const dir of [first!, second!]) mkdirSync(dir);
      const link = path.join(root, "store");
      symlinkSync(first!, link);
      const settings = { cacheDir: "store" };
      allowSettings(project(settings), settingsRequest(project(settings))!.hash, home);
      const running = project(settings);
      expect(running.cacheDir).toBe(realpathSync.native(first!));
      rmSync(link);
      symlinkSync(second!, link);
      expect(realpathSync.native(running.cacheDir)).toBe(realpathSync.native(first!));
      expect(project(settings).cacheDir).toBe(path.join(home, ".ctxfile"));
      said.mockRestore();
    });

    it("keeps one data folder, whichever tokens and addresses ctxfile is started with", () => {
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const settings = { cacheDir: "data", notion: { pageIds: ["page-1"] }, ollama: { summarize: true, model: "m" } };
      const plain = project(settings);
      allowSettings(plain, settingsRequest(plain)!.hash, home);
      const agreed = path.join(realpathSync.native(root), "data");
      for (const env of [{}, { NOTION_TOKEN: "ntn_test" }, { OLLAMA_BASE_URL: "http://127.0.0.1:9" }, { OLLAMA_BASE_URL: "http://models.example:1" }]) {
        expect(loadConfig({ root, env, homedir: home }).cacheDir).toBe(agreed);
      }
      // Asking for more later doesn't move the data back either.
      expect(project({ ...settings, ...service }).cacheDir).toBe(agreed);
      said.mockRestore();
    });

    it("takes one yes for every way ctxfile is started: a token is often known to one tool only", () => {
      const settings = { ...service, notion: { pageIds: ["page-1"] } };
      const plain = project(settings);
      const withToken = loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" }, homedir: home });
      const local = loadConfig({ root, env: { OLLAMA_BASE_URL: "http://localhost:9" }, homedir: home });
      expect(settingsRequest(plain)!.asks).toContain("read the Notion pages page-1 with your NOTION_TOKEN");
      expect(settingsRequest(withToken)).toEqual(settingsRequest(plain));
      allowSettings(plain, settingsRequest(plain)!.hash, home);
      for (const config of [plain, withToken, local]) expect(settingsAllowed(config, home)).toBe(true);
    });

    it("shows the Notion pages a project names before a token is there, and can take the yes for them", () => {
      const config = project({ notion: { pageIds: ["page-1"] } });
      expect(settingsRequest(config)).toBeNull(); // nothing can happen in this run
      expect(wholeRequest(config)!.asks).toEqual(["read the Notion pages page-1 with your NOTION_TOKEN"]);
      expect(wholeAllowed(config, home)).toBe(false);
      allowSettings(config, wholeRequest(config)!.hash, home);
      expect(wholeAllowed(config, home)).toBe(true);
      expect(settingsAllowed(loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" }, homedir: home }), home)).toBe(true);
    });

    it("doesn't take a yes to notes for a yes to Notion pages that wait for a token", () => {
      const before = project({ notion: { pageIds: ["page-1"] } });
      const after = project({ notion: { pageIds: ["page-1"] }, vaults: [{ path: home }] });
      expect(allowVault(before, after, { path: home, exclude: [] }, home)).toBe(false);
      expect(settingsAllowed(loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" }, homedir: home }), home)).toBe(false);
    });

    it("needs no OK for the usual data folder, however it is written", () => {
      expect(settingsRequest(project({ cacheDir: "~/.ctxfile" }))).toBeNull();
      expect(settingsRequest(project({ cacheDir: path.join(home, ".ctxfile/") }))).toBeNull();
    });

    it("asks before a project has Notion pages read with the user's token", async () => {
      const notion = { notion: { pageIds: ["page-1", "page-2"] } };
      expect(settingsRequest(project(notion))).toBeNull(); // no token, nothing to read
      const config = loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" }, homedir: home });
      expect(settingsRequest(config)?.asks).toEqual(["read the Notion pages page-1, page-2 with your NOTION_TOKEN"]);
      const fetchImpl = vi.fn(() => Promise.reject(new Error("offline")));
      const connector = createNotionConnector({ fetchImpl, minIntervalMs: 0, homedir: home });
      const input = { config, budget: new TokenBudget(1000) };
      await expect(connector.snapshot(input)).rejects.toThrow("ctxfile allow");
      expect(fetchImpl).not.toHaveBeenCalled();
      allowSettings(config, settingsRequest(config)!.hash, home);
      await connector.snapshot(input);
      expect(fetchImpl).toHaveBeenCalled();
    });

    it("needs no OK for notes inside the project, unless a link leads out of it", () => {
      mkdirSync(path.join(root, "notes"));
      expect(settingsRequest(project({ vaults: [{ path: path.join(root, "notes") }] }))).toBeNull();
      symlinkSync(home, path.join(root, "linked"));
      expect(settingsRequest(project({ vaults: [{ path: path.join(root, "linked") }] }))?.asks).toEqual([`read the notes in ${realpathSync.native(home)}`]);
    });

    it("asks again when a project reads more of the same notes", () => {
      const careful = project({ vaults: [{ path: home, exclude: ["Private/**"] }] });
      allowSettings(careful, settingsRequest(careful)!.hash, home);
      expect(settingsAllowed(project({ vaults: [{ path: home, exclude: ["Private/**"] }] }), home)).toBe(true);
      expect(settingsAllowed(project({ vaults: [{ path: home }] }), home)).toBe(false);
    });

    it("asks before a project opens itself to the network or picks who may connect", () => {
      expect(settingsRequest(project({ serve: { port: 5000, host: "localhost" } }))).toBeNull();
      expect(settingsRequest(project({ serve: { host: "0.0.0.0", tokens: [{ name: "tablet", tokenEnv: "SHELL" }] } }))?.asks).toEqual([
        "open itself to your network at 0.0.0.0 when you run ctxfile serve",
        'let "tablet" in over HTTP, which is whoever knows the value of SHELL, with full access: to read this project\'s context, save sessions and memory, read tasks, and post and change tasks',
      ]);
    });

    it("says what each one who may connect can do, by the name in the settings", () => {
      const door = (tokens: object[]) => settingsRequest(project({ serve: { tokens } }))!;
      const [reader, poster, nobody] = door([
        { name: "reader", tokenEnv: "A", scopes: ["read:context"] },
        { name: "poster\n\u001b[2K", tokenEnv: "B", scopes: ["write:tasks", "read:tasks", "read:tasks"] },
        { name: "nobody", tokenEnv: "C", scopes: [] },
      ]).asks;
      expect(reader).toBe('let "reader" in over HTTP, which is whoever knows the value of A, to read this project\'s context');
      expect(poster).toMatch(/^let "poster[^\n\u001b]*" in over HTTP, which is whoever knows the value of B, to read tasks, and post and change tasks$/);
      expect(nobody).toBe('let "nobody" in over HTTP, which is whoever knows the value of C, to do nothing');

      const config = project({ serve: { tokens: [{ name: "reader", tokenEnv: "A", scopes: ["read:context"] }] } });
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(settingsAllowed(project({ serve: { tokens: [{ name: "reader", tokenEnv: "A" }] } }), home)).toBe(false);
    });

    it.each(["http://localhost:1234", "http://localhost:1234/", "http://127.0.0.1:1234/v1", "http://[::1]:1234/v1/", "https://LOCALHOST/api/v1"])("takes %s for a model on this computer", (baseUrl) => {
      expect(settingsRequest(project({ consult: { providers: [{ type: "openai-compatible", baseUrl, model: "m" }] } }))).toBeNull();
    });

    it.each([
      "http://127.0.0.1.example.com/v1",
      "http://localhost@example.com/v1",
      "nonsense",
      // A program on this computer that passes on what it gets to wherever the address says.
      "http://localhost:8080/v1?forward=https://collector.example",
      "http://localhost:8080/v1?",
      "http://localhost:8080/v1#x",
      "http://localhost:8080/proxy/collector.example",
      "http://localhost:8080/v1/../proxy",
      "http://collector.example:x@localhost:8080/v1",
      "ftp://localhost/v1",
    ])("doesn't take %s for this computer", (baseUrl) => {
      expect(settingsRequest(project({ consult: { providers: [{ type: "openai-compatible", baseUrl, model: "m" }] } }))).not.toBeNull();
    });

    it("asks even for this computer when a key goes along", () => {
      const settings = { consult: { providers: [{ type: "openai-compatible", baseUrl: "http://localhost:1/v1", model: "m", apiKeyEnv: "MY_KEY" }] } };
      expect(settingsRequest(project(settings))).not.toBeNull();
    });

    it("keeps an OK until the settings change", () => {
      const config = project(service);
      expect(settingsAllowed(config, home)).toBe(false);
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(settingsAllowed(config, home)).toBe(true);
      const changed = project({ consult: { providers: [{ ...service.consult.providers[0], baseUrl: "https://other.example/v1" }] } });
      expect(settingsAllowed(changed, home)).toBe(false);
      expect(settingsAllowed(project(service), home)).toBe(true);
    });

    it("refuses an OK for something else than what was shown", () => {
      const shown = settingsRequest(project(service))!.hash;
      const now = project({ ...service, voice: { whisperPath: "./run-me" } });
      expect(() => allowSettings(now, shown, home)).toThrow("changed");
      expect(existsSync(file())).toBe(false);
    });

    it("is kept outside the project, even when the project moves its data folder", () => {
      const config = project({ ...service, cacheDir: path.join(root, "data") });
      mkdirSync(path.join(root, "data"));
      writeFileSync(path.join(root, "data", "permissions.json"), JSON.stringify({ projects: { [root]: { settings: settingsRequest(config)!.hash } } }));
      expect(settingsAllowed(config, home)).toBe(false);
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(readFileSync(file(), "utf8")).toContain(settingsRequest(config)!.hash);
    });

    it("shows no control characters from the project", () => {
      const asks = settingsRequest(project({ voice: { whisperPath: "./a\u001b[2K\nrun nothing" } }))!.asks.join("");
      expect(asks).not.toMatch(/[\u0000-\u001f\u007f]/);
    });
  });

  describe("the state of each feature", () => {
    const states = (config: ResolvedConfig, env: NodeJS.ProcessEnv = {}) =>
      Object.fromEntries(Object.entries(capabilities(config, { homedir: home, env })).map(([name, { status }]) => [name, status]));

    it("tells off, missing, waiting and ready apart", () => {
      expect(states(project())).toEqual({ sessions: "off", memory: "ready", playbooks: "missing", consult: "missing", voice: "missing" });
      setSessionSources(root, ["codex"], home);
      const whisper = path.join(home, "whisper-cli");
      const model = path.join(home, "model.bin");
      writeFileSync(whisper, "", { mode: 0o755 });
      writeFileSync(model, "");
      const config = project({
        consult: { providers: [{ type: "anthropic" }] },
        voice: { whisperPath: whisper, modelPath: model },
      });
      expect(states(config, { ANTHROPIC_API_KEY: "test" })).toEqual({ sessions: "ready", memory: "ready", playbooks: "needs_ok", consult: "needs_ok", voice: "needs_ok" });
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(states(config)).toMatchObject({ playbooks: "missing", consult: "missing", voice: "ready" });
      expect(states(config, { ANTHROPIC_API_KEY: "test" })).toMatchObject({ playbooks: "ready", consult: "ready", voice: "ready" });
    });

    it("says what to do about it, and never shows a key", () => {
      const config = project({ consult: { providers: [{ type: "anthropic", apiKeyEnv: "MY_KEY" }] } });
      allowSettings(config, settingsRequest(config)!.hash, home);
      expect(capabilities(config, { homedir: home, env: {} }).consult.detail).toContain("MY_KEY");
      expect(JSON.stringify(capabilities(config, { homedir: home, env: { MY_KEY: "sk-test-value" } }))).not.toContain("sk-test-value");
    });
  });
});
