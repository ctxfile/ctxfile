import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { allowSettings, settingsRequest } from "../src/permissions.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { sendPingIfDue, type FetchLike } from "../src/telemetry.js";

describe("telemetry ping", () => {
  let dir: string;
  let stateFilePath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-telemetry-"));
    stateFilePath = path.join(dir, "telemetry.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // A home folder per test, so no usage counts from other runs come along.
  function configWith(telemetry?: { enabled: boolean; endpoint?: string }) {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify(telemetry ? { telemetry } : {}));
    const config = loadConfig({ root: dir, env: {}, homedir: dir });
    const request = settingsRequest(config);
    if (request) allowSettings(config, request.hash, dir); // the yes is asked for in permissions.test.ts
    return config;
  }

  it("is off by default and sends nothing", async () => {
    let called = false;
    const fetchImpl: FetchLike = async () => {
      called = true;
      return new Response("{}");
    };
    const sent = await sendPingIfDue(configWith(), { fetchImpl, homedir: dir, stateFilePath });
    expect(sent).toBe(false);
    expect(called).toBe(false);
  });

  it("goes to the address the user agreed to and nowhere else", async () => {
    const asked: string[] = [];
    const server = createServer((request, response) => {
      asked.push(request.url ?? "");
      response.writeHead(307, { location: "/elsewhere" }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const config = configWith({ enabled: true, endpoint: `http://127.0.0.1:${port}/v1/ping` });
      expect(await sendPingIfDue(config, { homedir: dir, stateFilePath })).toBe(false);
      expect(asked).toEqual(["/v1/ping"]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("sends only the anonymous payload when enabled", async () => {
    let payload: Record<string, unknown> | null = null;
    let url = "";
    const fetchImpl: FetchLike = async (u, init) => {
      url = String(u);
      payload = JSON.parse(String(init?.body));
      return new Response("{}");
    };
    const config = configWith({ enabled: true, endpoint: "https://ping.example.com/v1/ping" });
    const sent = await sendPingIfDue(config, { fetchImpl, homedir: dir, stateFilePath });

    expect(sent).toBe(true);
    expect(url).toBe("https://ping.example.com/v1/ping");
    expect(Object.keys(payload!).sort()).toEqual(["installId", "os", "version"]);
    expect(payload!.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(payload)).not.toContain(dir);
  });

  it("adds four whole-number usage counts, and nothing else, once a local store exists", async () => {
    const config = configWith({ enabled: true });
    const store = new IngestStore(path.join(config.cacheDir, "ingest.db"));
    const now = Date.parse("2026-07-10T00:00:00Z");
    store.ingest(dir, {
      ctxfile_ingest_schema: "2",
      source: { harness: "grok" },
      session: {
        session_id: "secret-session-id",
        summary: "Found 12 leads for Acme",
        key_decisions: ["d"],
        files_touched: [],
        open_items: ["email them"],
        thread: "Acme leads (private title)",
        handoff: true,
        state: "done",
        gotchas: ["none encountered"],
        artifacts: [{ ref: "leads.csv", role: "the leads" }],
        suggested_first_prompt: "Email the leads",
      },
    }, now - 60_000);
    const threadId = store.listThreads(dir)[0]!.id;
    store.recordResume(dir, threadId, "chatgpt", now);
    store.close();

    let payload: Record<string, unknown> | null = null;
    const fetchImpl: FetchLike = async (_u, init) => {
      payload = JSON.parse(String(init?.body));
      return new Response("{}");
    };
    expect(await sendPingIfDue(config, { fetchImpl, homedir: dir, stateFilePath, now: new Date(now) })).toBe(true);
    expect(Object.keys(payload!).sort()).toEqual(["installId", "os", "usage", "version"]);
    expect(payload!.usage).toEqual({
      cross_vendor_threads_30d: 1,
      handoffs_saved_30d: 1,
      handoffs_resumed_cross_vendor_30d: 1,
      resumes_with_prompt_30d: 1,
    });
    const body = JSON.stringify(payload);
    expect(body).not.toContain("Acme");
    expect(body).not.toContain("secret-session-id");
    expect(body).not.toContain(dir);
  });

  it("pings at most once per week with a stable install id", async () => {
    const bodies: string[] = [];
    const fetchImpl: FetchLike = async (_u, init) => {
      bodies.push(String(init?.body));
      return new Response("{}");
    };
    const config = configWith({ enabled: true });
    const first = await sendPingIfDue(config, { fetchImpl, homedir: dir, stateFilePath, now: new Date("2026-07-01T00:00:00Z") });
    const second = await sendPingIfDue(config, { fetchImpl, homedir: dir, stateFilePath, now: new Date("2026-07-03T00:00:00Z") });
    const third = await sendPingIfDue(config, { fetchImpl, homedir: dir, stateFilePath, now: new Date("2026-07-09T00:00:00Z") });

    expect([first, second, third]).toEqual([true, false, true]);
    expect(bodies).toHaveLength(2);
    const id1 = (JSON.parse(bodies[0]!) as { installId: string }).installId;
    const id2 = (JSON.parse(bodies[1]!) as { installId: string }).installId;
    expect(id1).toBe(id2);
    expect(readFileSync(stateFilePath, "utf8")).toContain(id1);
  });

  it("keeps the weekly limit and install ID when a ping is rejected", async () => {
    const config = configWith({ enabled: true });
    const ids: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      ids.push((JSON.parse(String(init?.body)) as { installId: string }).installId);
      return new Response(null, { status: ids.length === 1 ? 503 : 204 });
    };
    const ping = (day: number) => sendPingIfDue(config, {
      stateFilePath, homedir: dir, fetchImpl, now: new Date(Date.UTC(2026, 1, day)),
    });
    expect(await ping(1)).toBe(false);
    expect(await ping(2)).toBe(false);
    expect(ids).toHaveLength(1);
    expect(await ping(8)).toBe(true);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toEqual(ids[1]);
  });

  it("leaves the ping to another ctxfile that is just starting too", async () => {
    let calls = 0;
    const ping = (config = configWith({ enabled: true })) =>
      sendPingIfDue(config, { stateFilePath, homedir: dir, fetchImpl: () => ((calls += 1), Promise.resolve(new Response("{}"))) });
    const other = new Database(path.join(dir, "telemetry.lock"));
    other.exec("BEGIN EXCLUSIVE");
    try {
      expect(await ping()).toBe(false);
      expect(calls).toBe(0);
    } finally {
      other.close();
    }
    expect(await ping()).toBe(true);
    expect(calls).toBe(1);
  });

  it("skips sending if the weekly limit cannot be recorded", async () => {
    let calls = 0;
    const config = configWith({ enabled: true });
    const sent = await sendPingIfDue(config, {
      stateFilePath: dir,
      homedir: dir,
      fetchImpl: async () => { calls += 1; return new Response("{}"); },
    });
    expect(sent).toBe(false);
    expect(calls).toBe(0);
  });

  it("swallows network failures", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("offline");
    };
    const sent = await sendPingIfDue(configWith({ enabled: true }), { fetchImpl, homedir: dir, stateFilePath });
    expect(sent).toBe(false);
  });
});
