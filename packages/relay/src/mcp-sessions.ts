import type { StreamableHTTPServerTransport, VaultMcpServer } from "./mcp.js";

/**
 * The open MCP sessions. Each takes memory until its client ends it, and many
 * never do, so their number has a limit for each token and one for all. One
 * token's sessions never cost another its place.
 */

const MAX_SESSIONS = 1000;
const MAX_SESSIONS_PER_TOKEN = 20;
const IDLE_MS = 30 * 60_000;

export interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: VaultMcpServer;
  tokenId: string;
  lastSeen: number;
  /** Requests that are being answered. A stream that only waits for news is none. */
  running: number;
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

  /** Makes sure there is a place for one more session of this token, if need
      be by closing the one of its own that was idle the longest. */
  makeRoom(tokenId: string, now = Date.now()): "ok" | "token-busy" | "relay-full" {
    const own = [...this.sessions].filter((s) => s.tokenId === tokenId);
    if (own.length >= MAX_SESSIONS_PER_TOKEN) {
      const [longestIdle] = own.filter((s) => s.running === 0).sort((a, b) => a.lastSeen - b.lastSeen);
      if (!longestIdle) return "token-busy";
      this.close(longestIdle);
    }
    if (this.sessions.size >= MAX_SESSIONS) this.closeIdle(now);
    return this.sessions.size >= MAX_SESSIONS ? "relay-full" : "ok";
  }

  closeIdle(now = Date.now()): void {
    for (const session of this.sessions) {
      if (session.running === 0 && session.lastSeen < now - IDLE_MS) this.close(session);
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
