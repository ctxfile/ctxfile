import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createVault, IngestStore, ingestInputSchema, openVaultSync, type SyncClient, type VaultConfig } from "ctxfile";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";

type ToolResult = { isError?: boolean; content: { text: string }[] };

// A thread that becomes private is over for everybody who reads the vault
// through the relay, and nothing is added to it there.
describe("a thread that became private at the desk", () => {
  const root = "/desk/project";
  const at = Date.now() - 60_000;
  let dirs: string[];
  let hub: { ctx: RelayContext; running: RunningRelay };
  let vault: VaultConfig;
  let desk: IngestStore;
  let sync: SyncClient;
  let chat: Client;
  let taskId = "";

  const save = (thread: string, id: string, summary: string) =>
    desk.ingest(
      root,
      ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { session_id: id, summary, thread, transcript: `${summary} In full.` } }),
      at,
      "save_session"
    );
  const mark = (isPrivate: boolean) => desk.setThreadPrivate(root, desk.listThreads(root).find(({ title }) => title === "Surprise party")?.id ?? 0, isPrivate);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await chat.callTool({ name, arguments: args })) as ToolResult;
    return { refused: result.isError === true, text: result.content.map(({ text }) => text).join("\n") };
  };
  const blobs = () => hub.ctx.db.listBlobs(hub.ctx.db.listVaults()[0]!.id).map(({ id, version }) => `${id}:${version}`);

  beforeAll(async () => {
    dirs = [mkdtempSync(path.join(os.tmpdir(), "cb-relay-private-")), mkdtempSync(path.join(os.tmpdir(), "cb-relay-private-desk-"))];
    const ctx = createRelayContext(loadRelayConfig({ dataDir: dirs[0], port: 0, orgId: "org-private", registration: "open" }, {}));
    hub = { ctx, running: await startRelay(ctx) };
    desk = new IngestStore(path.join(dirs[1] as string, "ingest.db"));
    const passphrase = "a-long-test-passphrase";
    vault = (
      await createVault({
        relayUrl: hub.running.publicUrl,
        name: "desk",
        mode: "standard",
        passphrase,
        kdf: { opsLimit: 1, memLimit: 8192 },
        configPath: path.join(dirs[1] as string, "vault.json"),
      })
    ).config;
    sync = await openVaultSync(vault, passphrase, desk, root);
    save("Surprise party", "cake", "Ordered the cake.");
    save("Work", "report", "Wrote the report.");
    const posted = desk.tasks.post(
      root,
      { thread: "Surprise party", title: "Hide the presents", instructions: "Quietly.", input_artifacts: [], assignee: "any", capabilities: ["read:thread"] },
      { kind: "agent", harness: "claude", door: "stdio", client: null, token: null }
    );
    if (!posted.ok) throw new Error(posted.error);
    taskId = posted.task.task_id;
    await sync.sync();
    chat = new Client({ name: "chatgpt", version: "1.0.0" });
    await chat.connect(
      new StreamableHTTPClientTransport(new URL(`${hub.running.publicUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${vault.token}` } } })
    );
  });

  afterAll(async () => {
    await chat.close();
    await hub.running.close();
    hub.ctx.db.close();
    desk.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const readings: [string, Record<string, unknown>][] = [
    ["get_context", {}],
    ["list_threads", {}],
    ["continue_thread", { thread: "Surprise party" }],
    ["continue_thread", {}],
    ["search", { query: "" }],
    ["search", { query: "cake" }],
    ["fetch", { id: "thread:Surprise party" }],
    ["fetch", { id: "session:cake" }],
    ["fetch", { id: "transcript:cake" }],
    ["list_tasks", { assignee: "all" }],
  ];
  const secret = /Ordered the cake|Hide the presents|Quietly/;

  it("could be read before", async () => {
    const texts = await Promise.all(readings.map(([name, args]) => call(name, args)));
    expect(texts.map(({ text }) => text).join("\n")).toMatch(secret);
  });

  it("can't be read any more, by any door", async () => {
    mark(true);
    await sync.sync();
    for (const [name, args] of readings) {
      const { text } = await call(name, args);
      expect(text, name).not.toMatch(secret);
      // Only where the caller named it itself does the name come back.
      if (!JSON.stringify(args).includes("Surprise")) expect(text, name).not.toContain("Surprise");
    }
    expect((await call("get_context")).text).toContain("Wrote the report.");
  });

  it("takes nothing new, however it is named", async () => {
    const before = blobs();
    const session = { summary: "Invited everybody.", key_decisions: [], files_touched: [], open_items: [] };
    const attempts: [string, Record<string, unknown>][] = [
      ["save_session", { ...session, thread: " surprise party " }],
      ["save_session", { ...session, harness: "claude", session_id: "cake" }],
      ["save_session", { ...session, continues_from: "cake" }],
      ["ingest_context", { ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { ...session, thread: "Surprise party" } }],
      ["ingest_context", { ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: { ...session, session_id: "cake" } }],
      ["post_task", { thread: "Surprise party", title: "Buy candles", instructions: "Many.", assignee: "any" }],
      ["update_task", { task_id: taskId, action: "claim" }],
    ];
    for (const [name, args] of attempts) expect((await call(name, args)).refused, `${name} ${JSON.stringify(args)}`).toBe(true);
    expect(blobs()).toEqual(before);
    expect((await call("save_session", { ...session, thread: "Work" })).refused).toBe(false);
  });

  it("is closed for a handoff grant that was given out for it", async () => {
    const response = await fetch(`${hub.running.publicUrl}/v1/grants`, {
      method: "POST",
      headers: { authorization: `Bearer ${vault.token}`, "content-type": "application/json" },
      body: JSON.stringify({ thread: "Surprise party", permission: "read+ingest" }),
    });
    const { grant_token } = (await response.json()) as { grant_token: string };
    const guest = new Client({ name: "claude", version: "1.0.0" });
    await guest.connect(
      new StreamableHTTPClientTransport(new URL(`${hub.running.publicUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${grant_token}` } } })
    );
    const seen = (await guest.callTool({ name: "continue_thread", arguments: { thread: "Surprise party" } })) as ToolResult;
    expect(seen.content[0]?.text).not.toMatch(secret);
    const saved = (await guest.callTool({ name: "save_session", arguments: { summary: "Invited everybody.", key_decisions: [], files_touched: [], open_items: [] } })) as ToolResult;
    expect(saved.isError).toBe(true);
    await guest.close();
  });

  it("skips automatic saves without an error, by both doors", async () => {
    const before = blobs();
    const session = { summary: "Noticed in passing.", key_decisions: [], files_touched: [], open_items: [], thread: "surprise party", trigger: "auto" };
    for (const [name, args] of [
      ["save_session", session],
      ["ingest_context", { ctxfile_ingest_schema: "2", source: { harness: "claude" }, session }],
    ] as const) {
      const { refused, text } = await call(name, args);
      expect(refused, name).toBe(false);
      expect(text, name).toMatch(/private[^]*Nothing was saved/);
    }
    expect(blobs()).toEqual(before);
  });

  it("isn't given away to a guest of another thread who guesses the id of a session in it", async () => {
    const response = await fetch(`${hub.running.publicUrl}/v1/grants`, {
      method: "POST",
      headers: { authorization: `Bearer ${vault.token}`, "content-type": "application/json" },
      body: JSON.stringify({ thread: "Work", permission: "read+ingest" }),
    });
    const { grant_token } = (await response.json()) as { grant_token: string };
    const guest = new Client({ name: "claude", version: "1.0.0" });
    await guest.connect(
      new StreamableHTTPClientTransport(new URL(`${hub.running.publicUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${grant_token}` } } })
    );
    const session = (id: string) => ({ harness: "claude", session_id: id, summary: "Guessed.", key_decisions: [], files_touched: [], open_items: [] });
    const answers = await Promise.all(
      ["cake", "bake"].flatMap((id) => [
        guest.callTool({ name: "save_session", arguments: session(id) }),
        guest.callTool({ name: "save_session", arguments: { ...session(`from-${id}`), continues_from: id } }),
        guest.callTool({ name: "ingest_context", arguments: { ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: session(id) } }),
      ])
    );
    const texts = (answers as ToolResult[]).map(({ isError, content }) => `${isError === true} ${content[0]?.text}`.replaceAll(/[cb]ake~[0-9a-f]{12}|[cb]ake/g, "<id>").replaceAll(/~[0-9a-f]{12}/g, "~"));
    expect(texts.slice(0, 3)).toEqual(texts.slice(3));
    expect(texts.join()).not.toMatch(/private/);
    await guest.close();
    mark(false);
    await sync.sync();
    expect((await call("fetch", { id: "session:cake" })).text).toContain("Ordered the cake.");
    mark(true);
    await sync.sync();
  });

  it("isn't named to someone who may only write", async () => {
    const token = hub.ctx.db.createToken(hub.ctx.db.listVaults()[0]!.id, "logger", ["write:sessions"]);
    const logger = new Client({ name: "claude", version: "1.0.0" });
    await logger.connect(
      new StreamableHTTPClientTransport(new URL(`${hub.running.publicUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } })
    );
    const saved = (await logger.callTool({ name: "save_session", arguments: { harness: "claude", session_id: "cake", summary: "More.", key_decisions: [], files_touched: [], open_items: [] } })) as ToolResult;
    expect(saved.isError).toBe(true);
    expect(saved.content[0]?.text).not.toMatch(/Surprise/i);
    await logger.close();
  });

  it("is back once it is no longer private", async () => {
    mark(false);
    await sync.sync();
    expect((await call("continue_thread", { thread: "Surprise party" })).text).toContain("Ordered the cake.");
    expect((await call("list_tasks", { assignee: "all" })).text).toContain("Hide the presents");
  });
});
