import type { Server } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type ResolvedConfig } from "../src/config.js";
import type { Provider } from "../src/consult/providers.js";
import { createSnapshotService } from "../src/engine/service.js";
import { KeyUnavailableError } from "../src/memory/keychain.js";
import { openEncryptedStores, type EncryptedStores } from "../src/memory/stores.js";
import { changeSessionSources, sessionSources, setSessionSources, settingsAllowed, settingsRequest } from "../src/permissions.js";
import { generateToken } from "../src/ui/security.js";
import { createUiServer, listenOnAvailablePort } from "../src/ui/server.js";

describe("the dashboard's local features", () => {
  let home: string;
  let root: string;
  let config: ResolvedConfig;
  let stores: EncryptedStores;
  let server: Server | null;
  let port: number;
  const token = generateToken();
  const getKey = vi.fn(() => Promise.resolve(Buffer.alloc(32, 3)));

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-uil-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-uil-"));
    server = null;
    getKey.mockReset().mockImplementation(() => Promise.resolve(Buffer.alloc(32, 3)));
  });
  afterEach(async () => {
    stores.close();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  async function start(settings: object = {}, providers?: Provider[], env: NodeJS.ProcessEnv = {}): Promise<void> {
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify(settings));
    config = loadConfig({ root, env, homedir: home });
    stores = openEncryptedStores(config.cacheDir, getKey);
    const service = createSnapshotService(config, { cache: null, connectors: [], summarizer: null });
    server = createUiServer({ config, service, token, homedir: home, stores, env, ...(providers ? { providers: () => providers } : {}) });
    port = await listenOnAvailablePort(server, 0);
  }
  const api = (route: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}/api/internal/${route}`, { ...init, headers: { Authorization: `Bearer ${token}` } });
  const post = (route: string, body: unknown, init: RequestInit = {}) => api(route, { ...init, method: "POST", body: JSON.stringify(body) });
  const json = async (response: Response): Promise<unknown> => response.json();

  const asking = { consult: { providers: [{ type: "anthropic" }] } };

  it("tells how every feature stands, and what the project asks for", async () => {
    await start(asking);
    const state = (await json(await api("state"))) as Record<string, unknown>;
    expect(state.capabilities).toMatchObject({ sessions: { status: "off" }, memory: { status: "ready" }, consult: { status: "needs_ok" } });
    expect(state.permissions).toEqual({
      sessions: { tools: expect.arrayContaining(["claude-code", "aider"]) as unknown, on: [] },
      settings: {
        hash: settingsRequest(config)!.hash,
        asks: ["send this project's content, with the key in ANTHROPIC_API_KEY, to https://api.anthropic.com"],
        allowed: false,
        restart: false,
      },
    });
    expect(getKey).not.toHaveBeenCalled();
  });

  it("turns the chats of other tools on and off", async () => {
    await start();
    expect(await json(await post("permissions/sessions", { on: ["codex", "cursor"] }))).toEqual({ on: ["cursor", "codex"] });
    expect(sessionSources(root, home)).toEqual(["cursor", "codex"]);
    expect(await json(await post("permissions/sessions", { on: [] }))).toEqual({ on: [] });
    for (const body of [{}, { on: "codex" }, { on: ["codex", "/etc"] }]) expect((await post("permissions/sessions", body)).status).toBe(400);
    expect(sessionSources(root, home)).toEqual([]);
  });

  it("changes only the tools it is told to, and leaves what was changed elsewhere", async () => {
    await start();
    setSessionSources(root, ["codex", "aider"], home);
    // The page still shows codex and aider; in the meantime aider was turned off and cursor on.
    changeSessionSources(root, { on: ["cursor"], off: ["aider"] }, home);
    expect(await json(await post("permissions/sessions", { on: ["gemini"], off: ["codex"] }))).toEqual({ on: ["cursor", "gemini"] });
    expect(sessionSources(root, home)).toEqual(["cursor", "gemini"]);
    expect(await json(await post("permissions/sessions", { on: [], off: [] }))).toEqual({ on: ["cursor", "gemini"] });
    for (const body of [{ on: [], off: "codex" }, { on: [], off: ["/etc"] }, { off: ["cursor"] }]) expect((await post("permissions/sessions", body)).status).toBe(400);
    expect(sessionSources(root, home)).toEqual(["cursor", "gemini"]);
  });

  it("shows the Notion pages a project names, also when the dashboard has no token", async () => {
    await start({ notion: { pageIds: ["page-1"] } });
    const settings = async () => ((await json(await api("state"))) as { permissions: { settings: { hash: string; asks: string[]; allowed: boolean } } }).permissions.settings;
    const before = await settings();
    expect(before).toMatchObject({ asks: ["read the Notion pages page-1 with your NOTION_TOKEN"], allowed: false });
    await post("permissions/settings", { hash: before.hash });
    expect(await settings()).toMatchObject({ allowed: true });
    expect(settingsAllowed(loadConfig({ root, env: { NOTION_TOKEN: "ntn_test" }, homedir: home }), home)).toBe(true);
  });

  it("takes the user's OK for the settings they saw, and only for those", async () => {
    await start(asking);
    const stale = await post("permissions/settings", { hash: "0".repeat(64) });
    expect(stale.status).toBe(409);
    expect((await json(stale)) as { error: string }).toEqual({ error: expect.stringContaining("changed") as unknown });
    expect(settingsAllowed(config, home)).toBe(false);
    expect((await post("permissions/settings", {})).status).toBe(400);
    expect(await json(await post("permissions/settings", { hash: settingsRequest(config)!.hash }))).toEqual({ allowed: true });
    expect(settingsAllowed(config, home)).toBe(true);
  });

  it("says that ctxfile has to start again before it uses another data folder", async () => {
    await start({ cacheDir: path.join(home, "elsewhere") });
    const settings = async () => ((await json(await api("state"))) as { permissions: { settings: object } }).permissions.settings;
    expect(await settings()).toMatchObject({ allowed: false, restart: false });
    await post("permissions/settings", { hash: settingsRequest(config)!.hash });
    expect(await settings()).toMatchObject({ allowed: true, restart: true });
  });

  it("tells which models are on this computer and which aren't", async () => {
    await start({
      ollama: { summarize: true },
      consult: { providers: [{ type: "ollama", model: "m" }, { type: "ollama", model: "n", baseUrl: "http://models.example" }, { type: "anthropic" }] },
    });
    const { config: shown } = (await json(await api("state"))) as { config: { ollama: { remote: boolean }; consult: { providers: { remote: boolean }[] } } };
    expect(shown.ollama.remote).toBe(false);
    expect(shown.consult.providers.map(({ remote }) => remote)).toEqual([false, true, true]);
  });

  /** How everything that can call out stands: Notion, the summary, each model, the ping. */
  const standing = async () => {
    const { config: shown } = (await json(await api("state"))) as {
      config: { notion: { status: string }; ollama: { status: string }; consult: { providers: { status: string }[] }; telemetry: { status: string } };
    };
    return [shown.notion.status, shown.ollama.status, shown.consult.providers.map(({ status }) => status), shown.telemetry.status];
  };

  it("tells what is really used apart from what is only set, or waits for the user's OK", async () => {
    const settings = {
      notion: { pageIds: ["page-1"] },
      ollama: { summarize: true, baseUrl: "http://models.example" },
      consult: { providers: [{ type: "anthropic" }, { type: "openrouter", model: "x" }, { type: "ollama", model: "m", baseUrl: "http://localhost:11434" }] },
      telemetry: { enabled: true },
    };
    await start(settings, undefined, { NOTION_TOKEN: "ntn_test", ANTHROPIC_API_KEY: "sk-test" });
    expect(await standing()).toEqual(["needs_ok", "needs_ok", ["needs_ok", "missing", "needs_ok"], "needs_ok"]);
    await post("permissions/settings", { hash: settingsRequest(config)!.hash });
    expect(await standing()).toEqual(["ready", "ready", ["ready", "missing", "ready"], "ready"]);
  });

  it("doesn't call Notion on while the token or the pages are missing", async () => {
    await start({}, undefined, { NOTION_TOKEN: "ntn_test" });
    expect(await standing()).toEqual(["missing", "off", [], "off"]);
    await new Promise((resolve) => server?.close(resolve));
    stores.close();
    await start({ notion: { pageIds: ["page-1"] }, ollama: { summarize: true } });
    expect(await standing()).toEqual(["missing", "ready", [], "off"]);
    await new Promise((resolve) => server?.close(resolve));
    stores.close();
    await start();
    expect(await standing()).toEqual(["off", "off", [], "off"]);
  });

  it("lists and forgets encrypted memories, and reads no key while there are none", async () => {
    await start();
    expect(await json(await api("memory"))).toEqual({ entries: [] });
    expect(await json(await api("playbooks"))).toEqual({ entries: [] });
    expect(getKey).not.toHaveBeenCalled();
    const kept = path.join(config.cacheDir, "memory.db");
    expect(existsSync(kept)).toBe(false);

    const memory = await stores.memory();
    memory.remember({ agentId: "claude", kind: "fact", content: "one", provenance: "test" });
    expect(existsSync(kept)).toBe(true);
    const { id } = memory.remember({ agentId: "codex", kind: "fact", content: "two", provenance: "test" });
    const { entries } = (await json(await api("memory"))) as { entries: { id: string; agentId: string; content: string }[] };
    expect(entries.map(({ agentId, content }) => [agentId, content]).sort()).toEqual([["claude", "one"], ["codex", "two"]]);
    expect(await json(await api(`memory/${id}`, { method: "DELETE" }))).toEqual({ forgotten: true });
    expect(await json(await api(`memory/${id}`, { method: "DELETE" }))).toEqual({ forgotten: false });
    for (const bad of ["%zz", "a%2Fb"]) expect((await api(`memory/${bad}`, { method: "DELETE" })).status).toBe(400);
  });

  it("lists every entry of an agent that remembered a lot", async () => {
    await start();
    const memory = await stores.memory();
    const oldest = memory.remember({ agentId: "claude", kind: "fact", content: "the very first", provenance: "test" });
    for (let i = 1; i < 520; i += 1) memory.remember({ agentId: "claude", kind: "fact", content: `entry ${i}`, provenance: "test" });
    const { entries } = (await json(await api("memory"))) as { entries: { id: string }[] };
    expect(entries).toHaveLength(520);
    expect(entries.map(({ id }) => id)).toContain(oldest.id);
  });

  it("lists and removes playbooks", async () => {
    await start();
    const { id } = (await stores.playbooks()).add({ title: "Release", prompt: "Check, tag, publish.", provenance: "test" });
    expect(await json(await api("playbooks"))).toMatchObject({ entries: [{ id, title: "Release", prompt: "Check, tag, publish." }] });
    expect(await json(await api(`playbooks/${id}`, { method: "DELETE" }))).toEqual({ removed: true });
    expect(await json(await api("playbooks"))).toEqual({ entries: [] });
    for (const bad of ["%zz", "a%2Fb"]) expect((await api(`playbooks/${bad}`, { method: "DELETE" })).status).toBe(400);
  });

  it("says that the keychain is locked, and nothing about any other error", async () => {
    await start();
    (await stores.memory()).remember({ agentId: "claude", kind: "fact", content: "one", provenance: "test" });
    stores.close();
    await new Promise((resolve) => server!.close(resolve));
    getKey.mockRejectedValueOnce(new KeyUnavailableError("Unlock your keychain and try again.")).mockRejectedValueOnce(new Error("EACCES /secret/place"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await start();
    const locked = await api("memory");
    expect([locked.status, await json(locked)]).toEqual([409, { error: "Unlock your keychain and try again." }]);
    const broken = await api("memory");
    expect([broken.status, await json(broken)]).toEqual([500, { error: "internal error" }]);
    log.mockRestore();
  });

  describe("asking other models", () => {
    const events = (text: string) =>
      [...text.matchAll(/^event: (.+)\ndata: (.+)$/gm)].map(([, name, data]) => [name, JSON.parse(data ?? "null") as unknown]);

    it("asks nobody before the user's OK", async () => {
      const ask = vi.fn(() => Promise.resolve("yes"));
      await start(asking, [{ name: "a", ask }]);
      const refused = await post("consult", { question: "Which database?" });
      expect(events(await refused.text())).toEqual([["error", { message: expect.stringContaining("OK") as unknown }]]);
      expect(ask).not.toHaveBeenCalled();
      expect((await post("consult", { question: "" })).status).toBe(400);
    });

    it("streams each answer as it comes", async () => {
      await start(asking, [
        { name: "a", ask: () => Promise.resolve("Use SQLite.") },
        { name: "b", ask: () => Promise.reject(new Error("ECONNREFUSED 10.0.0.7")) },
      ]);
      await post("permissions/settings", { hash: settingsRequest(config)!.hash });
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const text = await (await post("consult", { question: "Which database?" })).text();
      log.mockRestore();
      expect(events(text).map(([name]) => name)).toEqual(["provider:start", "provider:start", "provider:answer", "provider:answer", "diff", "done"]);
      expect(events(text)).toContainEqual(["provider:answer", { provider: "a", answer: "Use SQLite.", error: null }]);
      expect(text).not.toContain("10.0.0.7");
    });

    it("stops asking when the person closes the page", async () => {
      let stopped: () => void = () => {};
      const aborted = new Promise<void>((resolve) => (stopped = resolve));
      let asked: () => void = () => {};
      const started = new Promise<void>((resolve) => (asked = resolve));
      await start(asking, [
        {
          name: "slow",
          ask: (_context, _question, signal) => {
            signal?.addEventListener("abort", () => stopped());
            asked();
            return new Promise(() => {});
          },
        },
      ]);
      await post("permissions/settings", { hash: settingsRequest(config)!.hash });
      const page = new AbortController();
      const response = await post("consult", { question: "q" }, { signal: page.signal });
      await started;
      page.abort();
      await aborted;
      await response.text().catch(() => null);
    });
  });

  it("answers that the features are off when the stores are", async () => {
    await start();
    await new Promise((resolve) => server!.close(resolve));
    server = createUiServer({ config, service: createSnapshotService(config, { cache: null, connectors: [], summarizer: null }), token, homedir: home });
    port = await listenOnAvailablePort(server, 0);
    expect((await api("memory")).status).toBe(503);
    expect((await api("playbooks")).status).toBe(503);
    expect((await post("consult", { question: "q" })).status).toBe(503);
  });
});
