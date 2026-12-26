import { EventEmitter } from "node:events";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { McpSessions, type McpSession } from "../src/mcp-sessions.js";

/** Which session has to go when there are too many, and which is at work. */

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const closed: string[] = [];
const session = (id: string, tokenId: string, vaultId: string, more: Partial<McpSession> = {}): McpSession =>
  ({
    transport: { sessionId: id, handleRequest: async () => undefined },
    server: { close: async () => void closed.push(id) },
    tokenId, vaultId, lastSeen: NOW, running: 0, ...more,
  }) as unknown as McpSession;

describe("the sessions of one vault", () => {
  /** A vault with a guest for each of so many threads, each with 20 sessions. The first are the oldest. */
  function vaultWith(guests: number): { sessions: McpSessions; all: McpSession[] } {
    const sessions = new McpSessions();
    const all = Array.from({ length: guests * 20 }, (_, i) => session(`s-${i}`, `guest-${Math.floor(i / 20)}`, "v", { lastSeen: NOW - HOUR / 2 + i }));
    for (const one of all) sessions.add(one);
    closed.length = 0;
    return { sessions, all };
  }

  it("make room by the one that was idle the longest, whoever's it is, and not by one of another vault", () => {
    const { sessions, all } = vaultWith(5);
    sessions.add(session("elsewhere", "t", "another", { lastSeen: NOW - HOUR }));
    all[0]!.running = 1;
    expect(sessions.makeRoom({ tokenId: "guest-9", vaultId: "v" }, NOW)).toBe("ok");
    expect(closed).toEqual(["s-1"]);
  });

  it("close only one when the token has too many as well", () => {
    const { sessions } = vaultWith(5);
    expect(sessions.makeRoom({ tokenId: "guest-3", vaultId: "v" }, NOW)).toBe("ok");
    expect(closed).toEqual(["s-60"]);
  });

  it("are refused while all are at work, for that vault only", () => {
    const { sessions, all } = vaultWith(5);
    for (const one of all) one.running = 1;
    expect(sessions.makeRoom({ tokenId: "guest-9", vaultId: "v" }, NOW)).toBe("vault-busy");
    expect(sessions.makeRoom({ tokenId: "t", vaultId: "another" }, NOW)).toBe("ok");
    expect(closed).toEqual([]);
  });
});

describe("the sessions of all vaults together", () => {
  it("have a limit too, and only what was idle for long makes room for others", () => {
    const sessions = new McpSessions();
    closed.length = 0;
    for (let i = 0; i < 1_000; i += 1) sessions.add(session(`s-${i}`, `token-${i % 50}`, `vault-${i % 10}`));
    const newcomer = { tokenId: "another", vaultId: "another" };
    expect(sessions.makeRoom(newcomer, NOW)).toBe("relay-full");
    expect(closed).toEqual([]);

    sessions.drop(sessions.get("s-0")!);
    sessions.drop(sessions.get("s-1")!);
    sessions.add(session("old", "token-0", "vault-0", { lastSeen: NOW - HOUR }));
    sessions.add(session("old but at work", "token-1", "vault-1", { lastSeen: NOW - HOUR, running: 1 }));
    expect(sessions.makeRoom(newcomer, NOW)).toBe("ok");
    expect(closed).toEqual(["old"]);
    expect(sessions.get("old")).toBeUndefined();
    expect(sessions.get("old but at work")).toBeDefined();
  });
});

describe("a session that answers a request", () => {
  /** A request and its answer, of which only the ends are of interest. */
  function request(method = "POST") {
    const socket = Object.assign(new EventEmitter(), { closed: false });
    const res = new EventEmitter();
    return { socket, res, args: [{ method, socket }, res] as unknown as [http.IncomingMessage, http.ServerResponse] };
  }

  it.each([["the answer is sent", ["res"]], ["the connection is gone", ["socket"]], ["both are told", ["res", "socket"]], ["both are told, the other way round", ["socket", "res"]]] as const)(
    "is at work until %s, and counts that once",
    async (_when, ends) => {
      const sessions = new McpSessions();
      const one = session("s", "t", "v");
      sessions.add(one);
      const long = request();
      const ending = request();
      await sessions.answer(one, ...long.args);
      await sessions.answer(one, ...ending.args);
      expect(one.running).toBe(2);
      for (const end of ends) ending[end].emit("close");
      expect(one.running).toBe(1);
      expect([ending.res.listenerCount("close"), ending.socket.listenerCount("close")]).toEqual([0, 0]);
    }
  );

  it("is not at work for a connection that was gone before the request had its turn", async () => {
    const sessions = new McpSessions();
    const one = session("s", "t", "v");
    sessions.add(one);
    const late = request();
    late.socket.closed = true;
    await sessions.answer(one, ...late.args);
    expect(one.running).toBe(0);
  });

  it("is idle again after its answer waited behind a stream and the connection broke", async () => {
    const sessions = new McpSessions();
    const one = session("s", "t", "v");
    sessions.add(one);
    const arrived: string[] = [];
    const server = http.createServer((req, res) => {
      void sessions.answer(one, req, res);
      arrived.push(req.method ?? "");
      if (req.method === "GET") res.writeHead(200, { "content-type": "text/event-stream" }).write(": open\n\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    socket.write("GET / HTTP/1.1\r\nhost: x\r\n\r\nPOST / HTTP/1.1\r\nhost: x\r\ncontent-length: 2\r\n\r\n{}");
    await expect.poll(() => arrived).toEqual(["GET", "POST"]);
    expect(one.running).toBe(1);
    socket.destroy();
    await expect.poll(() => one.running).toBe(0);
    await new Promise((resolve) => server.close(resolve));
  });
});
