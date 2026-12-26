import type { IncomingMessage, ServerResponse } from "node:http";
import type { StreamableHTTPServerTransport, VaultMcpServer } from "./mcp.js";

/**
 * The open MCP sessions. Each takes memory until its client ends it, and many
 * never do, so their number has a limit for each token, for each vault (which
 * can have any number of tokens) and for all. Nobody loses a place to another
 * vault, and no request is cut off for one.
 */

const MAX_SESSIONS = 1000;
const MAX_SESSIONS_PER_VAULT = 100;
const MAX_SESSIONS_PER_TOKEN = 20;
const IDLE_MS = 30 * 60_000;

export interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: VaultMcpServer;
  tokenId: string;
  vaultId: string;
  lastSeen: number;
  /** Requests that are being answered. A stream that only waits for news is none. */
  running: number;
}

/** Tells once that a request is over: its answer was sent, or the connection is
    gone. In some versions of Node an answer that still waits behind another one
    on the same connection is not told of that. */
function whenOver(req: IncomingMessage, res: ServerResponse, tell: () => void): void {
  const { socket } = req;
  const over = (): void => {
    res.off("close", over);
    socket.off("close", over);
    tell();
  };
  if (socket.closed) return over();
  res.once("close", over);
  socket.once("close", over);
}

export class McpSessions {
  /** Also those that are just being opened and have no id yet. */
  private readonly sessions = new Set<McpSession>();

  get(id: string): McpSession | undefined {
    for (const session of this.sessions) if (session.transport.sessionId === id) return session;
    return undefined;
  }

  add(session: McpSession): void {
    this.sessions.add(session);
  }

  drop(session: McpSession): void {
    this.sessions.delete(session);
  }

  /** Lets a session answer a request. While it does, the session is not idle. */
  async answer(session: McpSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
    session.lastSeen = Date.now();
    if (req.method !== "GET") {
      session.running += 1;
      whenOver(req, res, () => {
        session.running -= 1;
        session.lastSeen = Date.now();
        // What came was no request to open a session.
        if (session.transport.sessionId === undefined) this.drop(session);
      });
    }
    await session.transport.handleRequest(req, res);
  }

  /** Makes sure there is a place for one more session of this token, if need be
      by closing the one that was idle the longest: of the token when that has
      too many, or else of its vault. */
  makeRoom({ tokenId, vaultId }: Pick<McpSession, "tokenId" | "vaultId">, now = Date.now()): "ok" | "token-busy" | "vault-busy" | "relay-full" {
    if (!this.closeOneOf((s) => s.tokenId === tokenId, MAX_SESSIONS_PER_TOKEN)) return "token-busy";
    if (!this.closeOneOf((s) => s.vaultId === vaultId, MAX_SESSIONS_PER_VAULT)) return "vault-busy";
    if (this.sessions.size >= MAX_SESSIONS) this.closeIdle(now);
    return this.sessions.size >= MAX_SESSIONS ? "relay-full" : "ok";
  }

  /** Closes the longest idle one of these sessions when they are as many as
      there may be. False when all of them are at work. */
  private closeOneOf(isOne: (session: McpSession) => boolean, most: number): boolean {
    const these = [...this.sessions].filter(isOne);
    if (these.length < most) return true;
    const [longestIdle] = these.filter((s) => s.running === 0).sort((a, b) => a.lastSeen - b.lastSeen);
    if (!longestIdle) return false;
    void this.close(longestIdle);
    return true;
  }

  closeIdle(now = Date.now()): void {
    for (const session of this.sessions) {
      if (session.running === 0 && session.lastSeen < now - IDLE_MS) void this.close(session);
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions].map((session) => this.close(session)));
  }

  private close(session: McpSession): Promise<void> {
    this.sessions.delete(session);
    return session.server.close().catch(() => undefined);
  }
}
