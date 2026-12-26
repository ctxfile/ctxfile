import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { allowSettings, setSessionSources, settingsRequest } from "../src/permissions.js";
import { createRuntime, type Runtime } from "../src/runtime.js";
import { createServerForRuntime } from "../src/server.js";
import { closeRuntime } from "./support/runtime.js";

const PRIVATE = "Surprise party";
const SECRET = /Ordered the cake|Hide the presents/;

describe("a private thread", () => {
  let home: string;
  let root: string;
  let runtime: Runtime;
  let config: ReturnType<typeof loadConfig>;
  const clients: Client[] = [];
  const ask = vi.fn((_context: string, _question: string) => Promise.resolve("TITLE: Ship a release\nPROMPT: Run the checks, then tag the release and publish it."));

  async function connect(surface: "stdio" | "http") {
    const server = createServerForRuntime(config, runtime, { surface, local: { homedir: home, env: {}, providers: () => [{ name: "a", ask }] } });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    const client = new Client({ name: "agent", version: "0" });
    await client.connect(local);
    clients.push(client);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { text: JSON.stringify([result.content, result.structuredContent]), failed: result.isError === true };
    };
    return { client, call };
  }
  const store = () => runtime.ingest!;
  const mark = (isPrivate: boolean) => store().setThreadPrivate(root, store().listThreads(root).find(({ title }) => title === PRIVATE)!.id, isPrivate);

  beforeEach(async () => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-private-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-private-"));
    execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "pipe" });
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify({ consult: { providers: [{ type: "anthropic" }] } }));
    config = loadConfig({ root, env: {}, homedir: home });
    allowSettings(config, settingsRequest(config)!.hash, home);
    runtime = createRuntime(config, { homedir: home, summarizer: null });
    ask.mockClear();
    const { call } = await connect("stdio");
    await call("save_session", { thread: "Work", session_id: "report", summary: "Wrote the report." });
    await call("save_session", { thread: PRIVATE, session_id: "cake", summary: "Ordered the cake." });
    await call("post_task", { thread: PRIVATE, title: "Hide the presents", instructions: "Quietly.", assignee: "any" });
    // The snapshot from before is in the cache when it becomes private.
    expect((await call("get_context")).text).toMatch(SECRET);
    mark(true);
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    closeRuntime(runtime);
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it("is in no snapshot any more, wherever it goes", async () => {
    for (const surface of ["stdio", "http"] as const) {
      const { client, call } = await connect(surface);
      const texts = [
        (await call("get_context")).text,
        JSON.stringify(await client.readResource({ uri: "context://current" })),
        JSON.stringify(await client.getPrompt({ name: "load-context" })),
      ];
      for (const text of texts) {
        expect(text).toContain("Wrote the report.");
        expect(text).not.toMatch(SECRET);
        expect(text).not.toContain(PRIVATE);
      }
    }
    mark(false);
    expect((await (await connect("http")).call("get_context")).text).toContain("Ordered the cake.");
  });

  it("isn't in a snapshot either when the tool that held the chat is read directly", async () => {
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n");
    setSessionSources(root, ["aider"], home);
    const { call } = await connect("stdio");
    expect((await call("get_context")).text).toContain("velvet plan");
    const [chat] = (await runtime.service.getContext("full")).sessions!.filter(({ source }) => source === "aider");
    await call("save_session", { thread: PRIVATE, session_id: chat!.sessionId, harness: "aider", summary: "The plan." });
    expect((await call("get_context")).text).not.toContain("velvet plan");
  });

  it("leaves out every chat when ctxfile can't tell which are private", async () => {
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n");
    setSessionSources(root, ["aider"], home);
    mark(false);
    const { call } = await connect("stdio");
    expect((await call("get_context")).text).toContain("velvet plan"); // now in the cache as well
    const list = vi.spyOn(store(), "privateSessionIds").mockImplementation(() => {
      throw new Error("the store is damaged");
    });
    const without = await call("get_context");
    expect(without.failed).toBe(false);
    expect(without.text).not.toMatch(/velvet plan|Ordered the cake/);
    list.mockRestore();
    expect((await call("get_context")).text).toContain("velvet plan");
  });

  it("stays out when the saved sessions can't be read", async () => {
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n");
    setSessionSources(root, ["aider"], home);
    const { call } = await connect("stdio");
    const [chat] = (await runtime.service.getContext("full")).sessions!.filter(({ source }) => source === "aider");
    await call("save_session", { thread: PRIVATE, session_id: chat!.sessionId, harness: "aider", summary: "The plan." });
    vi.spyOn(store(), "listPublic").mockImplementation(() => {
      throw new Error("the store is damaged");
    });
    const { failed, text } = await call("get_context");
    expect(failed).toBe(false);
    expect(text).not.toContain("velvet plan");
  });

  it("keeps the rules that were stated there on this computer", async () => {
    const here = await connect("stdio");
    await here.call("save_session", { thread: PRIVATE, session_id: "rules", summary: "Rules.", user_directives: ["Never mention candles"] });
    await here.call("save_session", { thread: "Work", session_id: "work", summary: "Rules.", user_directives: ["Always run the tests"] });
    const remote = await connect("http");
    expect((await remote.call("get_context")).text).toMatch(/pending[\\"]+:1/);
    store().memory.approveAllPending(root);
    expect((await here.call("get_context")).text).toContain("Never mention candles");
    expect((await remote.call("get_context")).text).toContain("Always run the tests");
    expect((await remote.call("get_context")).text).not.toContain("candles");
  });

  it("isn't picked up on its own, only by its name", async () => {
    const { call } = await connect("stdio");
    const assumed = await call("continue_thread");
    expect(assumed.text).toContain("Wrote the report.");
    expect(assumed.text).not.toMatch(SECRET);
    // Something like its name isn't enough.
    expect((await call("continue_thread", { thread: "party" })).text).not.toMatch(SECRET);
    expect((await call("continue_thread", { thread: "surprise party" })).text).toContain("Ordered the cake.");
    expect((await call("list_threads")).text).toContain(PRIVATE);
  });

  it("asks for a name when every thread is private", async () => {
    const { call } = await connect("stdio");
    store().setThreadPrivate(root, store().listThreads(root).find(({ title }) => title === "Work")!.id, true);
    const answer = await call("continue_thread");
    expect(answer.failed).toBe(true);
    expect(answer.text).toContain("private");
    expect(answer.text).not.toMatch(SECRET);
  });

  it("goes to no model, not even when an agent knows its name", async () => {
    const { call } = await connect("stdio");
    await call("distill_playbook");
    expect(JSON.stringify(ask.mock.calls)).toContain("Wrote the report.");
    expect(JSON.stringify(ask.mock.calls)).not.toContain("Ordered the cake.");
    ask.mockClear();
    // A part of its name finds nothing, and doesn't bring up the rest of it.
    expect((await call("distill_playbook", { thread: "party" })).text).not.toMatch(new RegExp(`${PRIVATE}|private`));
    expect(await call("distill_playbook", { thread: PRIVATE })).toEqual({ text: expect.stringContaining("is private") as string, failed: true });
    expect(ask).not.toHaveBeenCalled();
  });

  it("doesn't exist for who is connected over HTTP", async () => {
    const [task] = store().tasks.list(root);
    const { call } = await connect("http");
    for (const [name, args] of [
      ["continue_thread", {}],
      ["continue_thread", { thread: "anything" }],
      ["list_threads", {}],
      ["list_tasks", { assignee: "all" }],
      ["get_context", {}],
    ] as const) {
      const { text } = await call(name, args);
      expect(text, name).not.toMatch(SECRET);
      expect(text, name).not.toContain(PRIVATE);
      expect(text, name).not.toContain("1 task waiting");
    }
    expect(await call("continue_thread", { thread: PRIVATE })).toMatchObject({ failed: true });
    expect(await call("list_tasks", { task_id: task!.task_id })).toMatchObject({ failed: true });
    expect(await call("update_task", { task_id: task!.task_id, action: "claim" })).toMatchObject({ failed: true });
    expect(store().tasks.get(root, task!.task_id)?.state).toBe("proposed");
    // Going on in a session without saying its thread doesn't give the name away.
    const saved = await call("save_session", { continues_from: "cake", summary: "More." });
    expect(saved.failed).toBe(false);
    expect(saved.text).not.toContain(PRIVATE);
    // On this computer it all works as before.
    const here = await connect("stdio");
    expect((await here.call("list_tasks", { assignee: "all" })).text).toContain("Hide the presents");
    expect((await here.call("update_task", { task_id: task!.task_id, action: "claim" })).failed).toBe(false);
  });
});
