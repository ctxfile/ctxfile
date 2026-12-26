import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PromptListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type ServeScope } from "../src/config.js";
import type { Provider } from "../src/consult/providers.js";
import { localTools } from "../src/local-tools.js";
import { KeyUnavailableError } from "../src/memory/keychain.js";
import { openEncryptedStores } from "../src/memory/stores.js";
import { allowSettings, settingsRequest, setSessionSources } from "../src/permissions.js";
import { createRuntime, type Runtime } from "../src/runtime.js";
import { createServer, createServerForRuntime } from "../src/server.js";
import { closeRuntime } from "./support/runtime.js";

const LOCAL_TOOLS = [
  "consult",
  "distill_playbook",
  "forget",
  "get_playbook",
  "list_playbooks",
  "recall",
  "remember",
  "rm_playbook",
  "transcribe_voice",
];

describe("the tools for this computer only", () => {
  let home: string;
  let root: string;
  let clients: Client[];
  const runtimes: Runtime[] = [];
  const getKey = vi.fn(() => Promise.resolve(Buffer.alloc(32, 9)));

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-local-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-local-"));
    clients = [];
    getKey.mockClear();
    execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "pipe" });
  });
  afterEach(async () => {
    await Promise.all(clients.map((client) => client.close()));
    runtimes.splice(0).forEach(closeRuntime);
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  interface Setup {
    settings?: object;
    ok?: boolean;
    surface?: "stdio" | "http";
    providers?: Provider[];
    env?: NodeJS.ProcessEnv;
    key?: () => Promise<Buffer>;
    sessions?: boolean;
  }
  async function connect({ settings = {}, ok = false, surface = "stdio", providers, env = {}, key = getKey, sessions }: Setup = {}) {
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify(settings));
    const config = loadConfig({ root, env: {}, homedir: home });
    if (ok) allowSettings(config, settingsRequest(config)!.hash, home);
    const runtime = createRuntime(config, {
      homedir: home,
      stores: openEncryptedStores(config.cacheDir, key),
      summarizer: null,
      ...(sessions === undefined ? {} : { sessions }),
    });
    runtimes.push(runtime);
    const server = createServerForRuntime(config, runtime, {
      surface,
      local: { homedir: home, env, ...(providers ? { providers: () => providers } : {}) },
    });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    const client = new Client({ name: "local-tools", version: "0" });
    await client.connect(local);
    clients.push(client);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { text: (result.content as { text: string }[])[0]?.text ?? "", failed: result.isError === true };
    };
    return { client, call, config, runtime };
  }

  it("offers all of them without a key, an account or an activation", async () => {
    const { client, config } = await connect();
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(LOCAL_TOOLS));
    expect(new Set(names).size).toBe(names.length);
    expect(getKey).not.toHaveBeenCalled();
    expect(existsSync(path.join(config.cacheDir, "memory.db"))).toBe(false);
  });

  it("offers none of them over HTTP, and no chats of other tools either", async () => {
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n");
    setSessionSources(root, ["aider"], home);
    const here = await connect();
    expect((await here.call("get_context")).text).toContain("velvet plan");
    // Same data folder, so the snapshot with the chat in it is in the cache by now.
    const remote = await connect({ surface: "http", sessions: false });
    const names = (await remote.client.listTools()).tools.map(({ name }) => name);
    expect(names.filter((name) => LOCAL_TOOLS.includes(name))).toEqual([]);
    expect((await remote.call("get_context")).text).not.toContain("velvet plan");
  });

  it("offers none of them to a connection with limited scopes", async () => {
    const config = loadConfig({ root, env: {}, homedir: home });
    const connectTo = async (scopes?: ServeScope[]) => {
      const server = createServer(config, { homedir: home, cache: null, ...(scopes ? { scopes } : {}) });
      const [local, remote] = InMemoryTransport.createLinkedPair();
      await server.connect(remote);
      const client = new Client({ name: "scoped", version: "0" });
      await client.connect(local);
      clients.push(client);
      return (await client.listTools()).tools.map(({ name }) => name).filter((name) => LOCAL_TOOLS.includes(name));
    };
    expect(await connectTo(["read:context"])).toEqual([]);
    expect(await connectTo()).toHaveLength(LOCAL_TOOLS.length);
  });

  it("asks for the user's OK, and keeps the key, where the caller's home folder is", async () => {
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify({ consult: { providers: [{ type: "ollama", model: "m", baseUrl: "http://127.0.0.1:9" }] }, voice: { audioDir: home } }));
    const config = loadConfig({ root, env: {}, homedir: home });
    allowSettings(config, settingsRequest(config)!.hash, home);
    const server = createServer(config, { homedir: home, cache: null });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    const client = new Client({ name: "elsewhere", version: "0" });
    await client.connect(local);
    clients.push(client);
    const result = await client.callTool({ name: "transcribe_voice", arguments: { audioPath: path.join(home, "none.wav") } });
    expect(JSON.stringify(result.content)).toContain("audio file not found");
  });

  it("learns from every session of a named thread, however old", async () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const ask = vi.fn((_context: string, _question: string) => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it."));
    const { call, runtime } = await connect({ settings, ok: true, providers: [{ name: "a", ask }] });
    await call("save_session", { thread: "Release", summary: "The very old release notes." });
    const { ingest } = runtime;
    for (let i = 0; i < 60; i += 1) {
      const session = { summary: `later ${i}`, thread: "Other", key_decisions: [], files_touched: [], open_items: [] };
      ingest!.ingest(root, { ctxfile_ingest_schema: "2", source: { harness: "codex" }, session }, Date.now() + 1_000 + i, "ingest_context");
    }
    expect((await call("distill_playbook", { thread: "Release" })).text).toContain("Ship a release");
    expect(ask.mock.calls[0]!.join("\n")).toContain("The very old release notes.");
  });

  it("never learns from another thread than the one that was named, and says which one it was", async () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const ask = vi.fn((_context: string, _question: string) => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it."));
    const { call } = await connect({ settings, ok: true, providers: [{ name: "a", ask }] });
    await call("save_session", { thread: "出張", summary: "Booked the hotel in Osaka." });
    await call("save_session", { thread: "Release train", summary: "Tagged and published 1.0." });
    expect((await call("distill_playbook", { thread: "Travel" })).text).toContain('no thread matches "Travel"');
    expect(ask).not.toHaveBeenCalled();
    await call("distill_playbook", { thread: "release" });
    expect(ask.mock.calls.flat().join("\n")).not.toContain("Osaka");
    expect((await call("list_playbooks")).text).toContain('in thread "Release train"');
  });

  it("offers a new playbook as a prompt at once, and no longer once it is removed", async () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const distiller: Provider = { name: "a", ask: () => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it.") };
    const { client, call } = await connect({ settings, ok: true, providers: [distiller] });
    const changed = vi.fn();
    client.setNotificationHandler(PromptListChangedNotificationSchema, changed);
    const titles = async () => (await client.listPrompts()).prompts.map(({ title }) => title);
    await call("save_session", { thread: "Release", summary: "Tagged and published 1.0." });
    expect(await titles()).not.toContain("Ship a release");
    const { text } = await call("distill_playbook");
    expect(await titles()).toContain("Ship a release");
    expect(changed).toHaveBeenCalled();
    await call("rm_playbook", { id: /\[([^\]]+)\]/.exec(text)![1]! });
    expect(await titles()).not.toContain("Ship a release");
  });

  it("gives nothing of a private thread to a model, even when the thread is named", async () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const ask = vi.fn((_context: string, _question: string) => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it."));
    const { call, config, runtime } = await connect({ settings, ok: true, providers: [{ name: "a", ask }] });
    await call("save_session", { thread: "Diary", summary: "The doctor called about the result." });
    const { ingest } = runtime;
    ingest!.setThreadPrivate(config.root, ingest!.listThreads(config.root)[0]!.id, true);
    expect(await call("distill_playbook", { thread: "diary" })).toEqual({ text: expect.stringContaining('"Diary" is private') as string, failed: true });
    expect((await call("distill_playbook")).text).toContain("no saved sessions");
    expect(ask).not.toHaveBeenCalled();
  });

  it("lists the playbooks as they are now, whatever another program did with them", async () => {
    const { client, config } = await connect();
    const titles = async () => (await client.listPrompts()).prompts.map(({ title }) => title);
    const before = await titles();
    const other = openEncryptedStores(config.cacheDir, getKey);
    try {
      const { id } = (await other.playbooks()).add({ title: "Ship a release", prompt: "Run the checks", provenance: "test" });
      expect(await titles()).toEqual([...before, "Ship a release"]);
      const prompt = (await client.listPrompts()).prompts.at(-1);
      expect(JSON.stringify(await client.getPrompt({ name: prompt?.name ?? "" }))).toContain("Run the checks");
      (await other.playbooks()).remove(id);
      expect(await titles()).toEqual(before);
    } finally {
      other.close();
    }
  });

  it("says in plain words that a playbook picked from the menu can't be opened", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, config } = await connect({ key: () => Promise.reject(new Error("dbus: no such file /run/user/1000/bus")) });
    const other = openEncryptedStores(config.cacheDir, getKey);
    (await other.playbooks()).add({ title: "Ship a release", prompt: "Run the checks", provenance: "test" });
    other.close();
    const prompt = (await client.listPrompts()).prompts.at(-1);
    const picked = client.getPrompt({ name: prompt?.name ?? "" });
    await expect(picked).rejects.toThrow("Encrypted memory can't be opened right now.");
    await expect(picked).rejects.not.toThrow("dbus");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("dbus"));
    log.mockRestore();
  });

  it("shows the chats of another tool from the moment the user allows it, and no longer once they don't", async () => {
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n");
    const { call } = await connect();
    expect((await call("get_context")).text).not.toContain("velvet plan");
    setSessionSources(root, ["aider"], home);
    expect((await call("get_context")).text).toContain("velvet plan");
    setSessionSources(root, [], home);
    expect((await call("get_context")).text).not.toContain("velvet plan");
  });

  it("remembers for one agent, finds it after a restart and forgets it", async () => {
    const first = await connect();
    const saved = await first.call("remember", { content: "We use Postgres", agentId: "claude", kind: "decision" });
    const id = /remembered (\S+)/.exec(saved.text)?.[1];
    first.runtime.stores.close();
    const { call } = await connect();
    expect((await call("recall", { query: "postgres", agentId: "claude" })).text).toContain("We use Postgres");
    expect(JSON.parse((await call("recall", { query: "postgres", agentId: "codex" })).text)).toEqual([]);
    expect((await call("forget", { id })).text).toBe(`forgot ${id}`);
    expect(JSON.parse((await call("recall", { query: "", agentId: "claude" })).text)).toEqual([]);
  });

  it("asks for no key while nothing is stored", async () => {
    const { call, config } = await connect();
    const kept = () => ["memory.db", "playbooks.db"].map((name) => existsSync(path.join(config.cacheDir, name)));
    expect((await call("recall", { query: "" })).text).toBe("[]");
    expect((await call("forget", { id: "x" })).text).toBe("no memory with id x");
    expect((await call("list_playbooks")).text).toContain("No playbooks yet");
    expect((await call("get_playbook", { id: "x" })).failed).toBe(true);
    expect((await call("rm_playbook", { id: "x" })).text).toBe("no playbook with id x");
    expect(getKey).not.toHaveBeenCalled();
    expect(kept()).toEqual([false, false]);
    expect((await call("remember", { content: "We use Postgres" })).failed).toBe(false);
    expect(getKey).toHaveBeenCalled();
    expect(kept()).toEqual([true, false]);
  });

  it("says that the keychain is locked, and works once it isn't", async () => {
    const key = vi.fn(getKey).mockRejectedValueOnce(new KeyUnavailableError("Unlock your keychain and try again."));
    const { call } = await connect({ key });
    expect(await call("remember", { content: "x" })).toEqual({ text: "Unlock your keychain and try again.", failed: true });
    expect((await call("remember", { content: "x" })).failed).toBe(false);
  });

  it("keeps what went wrong inside out of the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { call } = await connect({ key: () => Promise.reject(new Error("EACCES /secret/place")) });
    const { text, failed } = await call("remember", { content: "x" });
    expect(failed).toBe(true);
    expect(text).toBe("Encrypted memory can't be opened right now.");
    expect(log.mock.calls.flat().join()).toContain("EACCES");
    log.mockRestore();
  });

  describe("asking other models", () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const ask = vi.fn((_context: string, _question: string) => Promise.resolve("Use SQLite."));
    const providers: Provider[] = [{ name: "a", ask }];
    beforeEach(() => ask.mockClear());

    it("sends nothing before the user said yes to this project's settings", async () => {
      const { call } = await connect({ settings, providers });
      const { text, failed } = await call("consult", { question: "Which database?" });
      expect(failed).toBe(true);
      expect(text).toContain("ctxfile allow");
      expect((await call("distill_playbook")).text).toContain("ctxfile allow");
      expect(ask).not.toHaveBeenCalled();
    });

    it("sends the project without its secrets after that", async () => {
      writeFileSync(path.join(root, "README.md"), "# Demo\ntoken ghp_abcdefghijklmnopqrstuvwxyz0123456789\n");
      const { call } = await connect({ settings, providers, ok: true });
      expect((await call("consult", { question: "Which database? AWS key AKIAIOSFODNN7EXAMPLE" })).text).toContain("Use SQLite.");
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]![1]).toContain("Which database?");
      expect(ask.mock.calls[0]![1]).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(ask.mock.calls[0]![0]).toContain("# Demo");
      expect(ask.mock.calls[0]![0]).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    });

    it("says what is missing when no model is set up, or its key isn't there", async () => {
      expect((await (await connect()).call("consult", { question: "q" })).text).toContain("consult.providers");
      expect((await (await connect({ settings, ok: true })).call("consult", { question: "q" })).text).toContain("ANTHROPIC_API_KEY");
    });
  });

  it("makes playbooks from saved sessions, keeps them and offers them as prompts without the key", async () => {
    const settings = { consult: { providers: [{ type: "anthropic" }] } };
    const distiller: Provider = { name: "a", ask: () => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it.") };
    const first = await connect({ settings, ok: true, providers: [distiller] });
    expect((await first.call("distill_playbook")).text).toContain("no saved sessions");
    expect((await first.call("save_session", { thread: "Release", summary: "Tagged and published 1.0." })).failed).toBe(false);
    expect((await first.call("distill_playbook")).text).toContain("Ship a release");
    first.runtime.stores.close();

    getKey.mockClear();
    const { client, call } = await connect();
    const prompt = (await client.listPrompts()).prompts.find(({ title }) => title === "Ship a release");
    expect(prompt).toBeDefined();
    expect(getKey).not.toHaveBeenCalled();
    const { messages } = await client.getPrompt({ name: prompt!.name });
    expect(messages[0]?.content).toMatchObject({ text: "Run the checks, then tag the release and publish it." });
    const id = /\[([^\]]+)\]/.exec((await call("list_playbooks")).text)?.[1];
    expect((await call("get_playbook", { id })).text).toContain("Run the checks");
    expect((await call("rm_playbook", { id })).text).toBe(`removed ${id}`);
    expect((await call("get_playbook", { id })).failed).toBe(true);
  });

  it("runs no program for a voice note before the user said yes, and says what is missing after", async () => {
    writeFileSync(path.join(root, "note.wav"), "");
    const ran = path.join(home, "ran");
    const program = path.join(home, "whisper.sh");
    writeFileSync(program, `#!/bin/sh\ntouch "${ran}"\necho "hello there"\n`, { mode: 0o755 });
    const model = path.join(home, "model.bin");
    writeFileSync(model, "");
    const settings = { voice: { whisperPath: program, modelPath: model } };
    const note = { audioPath: path.join(root, "note.wav") };
    expect((await (await connect({ settings })).call("transcribe_voice", note)).text).toContain("ctxfile allow");
    expect(existsSync(ran)).toBe(false);
    if (process.platform !== "win32") expect((await (await connect({ settings, ok: true })).call("transcribe_voice", note)).text).toBe("hello there");
    const outside = path.join(home, "outside.wav");
    writeFileSync(outside, "");
    expect(await (await connect({ settings, ok: true })).call("transcribe_voice", { audioPath: outside })).toMatchObject({ failed: true });
  });

  it.skipIf(process.platform === "win32").each(["model", "audio"])("uses only the %s the user said yes to, also when a link changes while the project is read", async (swapped) => {
    const ran = path.join(home, "ran");
    const program = path.join(home, "whisper.sh");
    // whisper-cli -m <model> -f <audio>: keeps what it was really given.
    writeFileSync(program, `#!/bin/sh\ncat "$2" "$4" >> "${ran}"\necho "hello there"\n`, { mode: 0o755 });
    for (const folder of ["agreed", "other"]) {
      mkdirSync(path.join(home, folder));
      for (const file of ["model.bin", "note.wav"]) writeFileSync(path.join(home, folder, file), `the ${folder} ${file}`);
    }
    for (const name of ["model", "audio"]) symlinkSync(path.join(home, "agreed"), path.join(root, name));
    const settings = { voice: { whisperPath: program, modelPath: "model/model.bin", audioDir: "audio" } };
    const { config, runtime } = await connect({ settings, ok: true });
    const tool = localTools(config, { homedir: home, env: {}, stores: runtime.stores, ingest: runtime.ingest }).find(({ name }) => name === "transcribe_voice")!;
    const run = async (audio: string, meanwhile = () => {}) => {
      const answer = tool.run({ audioPath: audio });
      meanwhile(); // the tool is reading the project now
      return JSON.stringify(await answer);
    };

    const theirs = path.join(home, "other", swapped === "model" ? "model.bin" : "note.wav");
    const note = swapped === "model" ? path.join(home, "agreed", "note.wav") : theirs;
    const answer = await run(note, () => {
      rmSync(path.join(root, swapped));
      symlinkSync(path.join(home, "other"), path.join(root, swapped));
    });
    expect(existsSync(ran) ? readFileSync(ran, "utf8") : "").not.toContain("the other");
    if (swapped === "audio") expect(answer).toContain("must be inside");
    // From now on the settings lead somewhere else, so they need a new yes.
    expect(await run(path.join(home, "agreed", "note.wav"))).toContain("ctxfile allow");
  });
});
