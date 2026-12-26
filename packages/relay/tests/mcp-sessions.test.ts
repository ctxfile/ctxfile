import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";
import { McpSessions, type McpSession } from "../src/mcp-sessions.js";

/** Every open MCP connection takes memory, so there is a limit for each token
    and one for all. Nobody may use up what the others need. */

const PER_TOKEN = 20;
let dir: string;
let ctx: RelayContext;
let relay: RunningRelay;
let owner: string;
let guest: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-sessions-"));
  ctx = createRelayContext(loadRelayConfig({ dataDir: dir, port: 0, registration: "open" }, {}));
  relay = await startRelay(ctx);
  const created = ctx.db.createVault({
    name: "sessions", mode: "standard", salt_b64: "c2FsdA==", kdf_ops: null, kdf_mem: null, wrapped_passphrase_b64: "x", wrapped_recovery_b64: "y",
  });
  ctx.db.setWrappedDataKey(created.vault.id, ctx.keyring.wrap(new Uint8Array(32)));
  owner = created.token;
  guest = ctx.db.createToken(created.vault.id, "grant:Work", [], { kind: "grant", grantThread: "Work", grantPermission: "read" });
});
afterEach(async () => {
  await relay.close();
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const headers = (token: string, session?: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  ...(session ? { "mcp-session-id": session, "mcp-protocol-version": "2025-11-25" } : {}),
});
const PING = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
const HELLO = JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "1" } },
});

async function open(token: string): Promise<{ status: number; id: string; said: string }> {
  const response = await fetch(`${relay.publicUrl}/mcp`, { method: "POST", headers: headers(token), body: HELLO });
  return { status: response.status, id: response.headers.get("mcp-session-id") ?? "", said: await response.text() };
}
async function openMany(token: string, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) ids.push((await open(token)).id);
  return ids;
}
async function ping(token: string, session: string): Promise<number> {
  const response = await fetch(`${relay.publicUrl}/mcp`, { method: "POST", headers: headers(token, session), body: PING });
  await response.text();
  return response.status;
}
const pingAll = async (token: string, ids: string[]) => {
  const statuses: number[] = [];
  for (const id of ids) statuses.push(await ping(token, id));
  return statuses;
};

/** Starts a request in a session and holds back the end of it. */
async function begin(token: string, session: string): Promise<{ finish: () => Promise<number> }> {
  const { hostname, port } = new URL(relay.publicUrl);
  const request = http.request({ hostname, port, path: "/mcp", method: "POST", headers: { ...headers(token, session), "content-length": PING.length } });
  const answered = new Promise<number>((resolve, reject) => {
    request.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on("error", reject);
  });
  await new Promise<void>((resolve) => request.write(PING.slice(0, 5), () => resolve()));
  // The relay has it once a later request on another connection was answered.
  await fetch(`${relay.publicUrl}/healthz`).then((r) => r.text());
  return {
    finish: () => {
      request.end(PING.slice(5));
      return answered;
    },
  };
}

describe("MCP sessions of one token", () => {
  it("end with the oldest when there are too many, and leave those of others alone", async () => {
    const [mine] = await openMany(owner, 1);
    const ids = await openMany(guest, PER_TOKEN + 5);
    expect(await pingAll(guest, ids)).toEqual([...Array<number>(5).fill(404), ...Array<number>(PER_TOKEN).fill(200)]);
    expect(await ping(owner, mine!)).toBe(200);
  });

  it("do not get more by opening many at the same moment", async () => {
    const opened = await Promise.all(Array.from({ length: PER_TOKEN * 3 }, () => open(guest)));
    const statuses = await pingAll(guest, opened.filter((o) => o.status === 200).map((o) => o.id));
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(PER_TOKEN);
    expect((await open(guest)).status).toBe(200);
    expect((await open(owner)).status).toBe(200);
  });

  it("stay open while they are used", async () => {
    const ids = await openMany(guest, PER_TOKEN);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await ping(guest, ids[0]!)).toBe(200);
    await openMany(guest, 1);
    expect(await pingAll(guest, ids.slice(0, 3))).toEqual([200, 404, 200]);
  });

  it("are not cut off in the middle of a request", async () => {
    const ids = await openMany(guest, PER_TOKEN);
    const request = await begin(guest, ids[0]!);
    await openMany(guest, PER_TOKEN - 1);
    expect(await request.finish()).toBe(200);
    expect(await ping(guest, ids[0]!)).toBe(200);
  });

  it("are refused with a plain text while all are busy, for that token only", async () => {
    const ids = await openMany(guest, PER_TOKEN);
    const requests = await Promise.all(ids.map((id) => begin(guest, id)));
    const refused = await open(guest);
    expect(refused.status).toBe(429);
    expect(JSON.parse(refused.said)).toEqual({ error: "too many requests are running with this token; try again when one is done" });
    expect((await open(owner)).status).toBe(200);
    expect(await Promise.all(requests.map((r) => r.finish()))).toEqual(Array<number>(PER_TOKEN).fill(200));
    expect((await open(guest)).status).toBe(200);
  });

  it("count as idle when they only listen for news", async () => {
    const ids = await openMany(guest, PER_TOKEN);
    const stream = await fetch(`${relay.publicUrl}/mcp`, { headers: { ...headers(guest, ids[0]!), accept: "text/event-stream" } });
    expect(stream.status).toBe(200);
    for (const id of ids.slice(1)) await ping(guest, id);
    expect((await open(guest)).status).toBe(200);
    expect(await stream.text()).toBe(""); // ends
    expect(await ping(guest, ids[0]!)).toBe(404);
  });

  it("take no place when a request opens none", async () => {
    const ids = await openMany(guest, PER_TOKEN - 1);
    for (let i = 0; i < 5; i += 1) {
      const response = await fetch(`${relay.publicUrl}/mcp`, { method: "POST", headers: headers(guest), body: PING });
      expect(response.status).toBe(400);
      await response.text();
    }
    expect(await pingAll(guest, ids)).toEqual(Array<number>(PER_TOKEN - 1).fill(200));
  });
});

describe("MCP sessions of all tokens together", () => {
  const NOW = 1_800_000_000_000;
  const HOUR = 3_600_000;
  const closed: string[] = [];
  const session = (id: string, tokenId: string, more: Partial<McpSession> = {}): McpSession =>
    ({ transport: { sessionId: id }, server: { close: async () => void closed.push(id) }, tokenId, lastSeen: NOW, running: 0, ...more }) as unknown as McpSession;

  it("have a limit too, and only what was idle for long makes room for others", () => {
    const sessions = new McpSessions();
    for (let i = 0; i < 1_000; i += 1) sessions.add(session(`s-${i}`, `token-${i % 50}`));
    expect(sessions.makeRoom("another", NOW)).toBe("relay-full");
    expect(closed).toEqual([]);

    sessions.drop(sessions.get("s-0")!);
    sessions.drop(sessions.get("s-1")!);
    sessions.add(session("old", "token-0", { lastSeen: NOW - HOUR }));
    sessions.add(session("old but at work", "token-1", { lastSeen: NOW - HOUR, running: 1 }));
    expect(sessions.makeRoom("another", NOW)).toBe("ok");
    expect(closed).toEqual(["old"]);
    expect(sessions.get("old")).toBeUndefined();
    expect(sessions.get("old but at work")).toBeDefined();
  });
});
