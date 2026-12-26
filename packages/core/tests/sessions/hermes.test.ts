import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHermesConnector } from "../../src/connectors/sessions/hermes.js";

/** What another program does right after a file of its database was copied. */
const meanwhile = vi.hoisted(() => ({ act: (_copied: string): void => undefined }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    copyFileSync: (from: string, to: string, mode?: number) => {
      fs.copyFileSync(from, to, mode);
      meanwhile.act(path.basename(from));
    },
  };
});

describe("hermes session connector", () => {
  let projectRoot: string;
  let hermesHome: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-hermes-root-"));
    hermesHome = mkdtempSync(path.join(os.tmpdir(), "cb-hermes-home-"));
  });

  afterEach(() => {
    meanwhile.act = () => undefined;
    for (const dir of [projectRoot, hermesHome]) rmSync(dir, { recursive: true, force: true });
  });

  interface MessageSeed {
    role: string;
    content: string | null;
    timestamp: number;
    active?: number;
    compacted?: number;
  }

  function seedDb(
    sessions: {
      id: string;
      cwd?: string;
      gitRepoRoot?: string;
      startedAt: number;
      endedAt?: number;
      archived?: number;
      messages: MessageSeed[];
    }[]
  ): void {
    const db = new Database(path.join(hermesHome, "state.db"));
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL,
        cwd TEXT, git_repo_root TEXT, archived INTEGER DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT NOT NULL,
        content TEXT, timestamp REAL NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0
      );
    `);
    const insertSession = db.prepare(
      "INSERT INTO sessions (id, source, started_at, ended_at, cwd, git_repo_root, archived) VALUES (?, 'cli', ?, ?, ?, ?, ?)"
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp, active, compacted) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const s of sessions) {
      insertSession.run(s.id, s.startedAt, s.endedAt ?? null, s.cwd ?? null, s.gitRepoRoot ?? null, s.archived ?? 0);
      for (const m of s.messages) {
        insertMessage.run(s.id, m.role, m.content, m.timestamp, m.active ?? 1, m.compacted ?? 0);
      }
    }
    db.close();
  }

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createHermesConnector({ hermesHome, maxSessions }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
  }

  describe("while Hermes is running", () => {
    let live: Database.Database;
    beforeEach(() => {
      seedDb([{ id: "s", cwd: projectRoot, startedAt: 1, messages: [{ role: "user", content: "the velvet plan", timestamp: 1 }] }]);
      live = new Database(path.join(hermesHome, "state.db"));
      live.pragma("journal_mode = WAL");
      live.pragma("wal_autocheckpoint = 0");
    });
    afterEach(() => live.close());

    it("reads what is not in the main file yet", async () => {
      live.exec("UPDATE messages SET content = 'the plain plan'");
      expect((await snapshot()).sessions?.map((s) => s.digest)).toEqual(["user: the plain plan"]);
    });

    it("never brings back a chat that was archived when Hermes closes in the middle of copying", async () => {
      live.exec("UPDATE sessions SET archived = 1");
      meanwhile.act = () => live.close();
      expect((await snapshot()).sessions).toEqual([]);
    });

    it("reads nothing rather than a mix of old and new when Hermes never pauses", async () => {
      const copied: string[] = [];
      meanwhile.act = (file) => {
        copied.push(file);
        live.exec(`UPDATE sessions SET started_at = ${copied.length + 1}`);
        live.pragma("wal_checkpoint(TRUNCATE)");
      };
      expect((await snapshot()).sessions).toEqual([]);
      expect(copied.length).toBeGreaterThan(2);
      expect(copied.length).toBeLessThan(20);
    });
  });

  it("is enabled only when state.db exists", () => {
    const connector = createHermesConnector({ hermesHome });
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    seedDb([]);
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("digests this project's sessions, matched by git_repo_root or cwd", async () => {
    seedDb([
      {
        id: "s-repo",
        gitRepoRoot: projectRoot,
        startedAt: 1_700_000_000,
        messages: [
          { role: "user", content: "fix the login bug", timestamp: 1_700_000_001 },
          { role: "assistant", content: "On it: the session cookie expires early.", timestamp: 1_700_000_002 },
        ],
      },
      {
        id: "s-cwd-sub",
        cwd: path.join(projectRoot, "packages", "api"),
        startedAt: 1_700_000_100,
        messages: [{ role: "user", content: "run the tests", timestamp: 1_700_000_101 }],
      },
      {
        id: "s-other",
        gitRepoRoot: "/somewhere/else",
        startedAt: 1_700_000_200,
        messages: [{ role: "user", content: "unrelated project", timestamp: 1_700_000_201 }],
      },
    ]);
    const result = await snapshot();
    const ids = result.sessions?.map((s) => s.sessionId);
    expect(ids).toEqual(["s-cwd-sub", "s-repo"]);
    const repo = result.sessions?.find((s) => s.sessionId === "s-repo");
    expect(repo?.source).toBe("hermes");
    expect(repo?.turnCount).toBe(2);
    expect(repo?.digest).toContain("session cookie expires early");
    expect(repo?.startedAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
  });

  it("matches a subdirectory session whose cwd uses Windows backslashes", async () => {
    seedDb([
      {
        id: "s-win-sub",
        // A Windows-style cwd under the project root (backslash separators),
        // simulated here so the fix is exercised on every platform.
        cwd: `${projectRoot}\\packages\\api`,
        startedAt: 1_700_000_000,
        messages: [{ role: "user", content: "windows subdir session", timestamp: 1 }],
      },
    ]);
    const result = await snapshot();
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["s-win-sub"]);
  });

  it("skips archived sessions, inactive/compacted rows, and tool/system roles", async () => {
    seedDb([
      {
        id: "s-live",
        gitRepoRoot: projectRoot,
        startedAt: 1_700_000_000,
        messages: [
          { role: "system", content: "system prompt", timestamp: 1 },
          { role: "user", content: "hello", timestamp: 2 },
          { role: "tool", content: "tool output", timestamp: 3 },
          { role: "assistant", content: "hi there", timestamp: 4 },
          { role: "user", content: "rewound turn", timestamp: 5, active: 0 },
          { role: "assistant", content: "old compacted turn", timestamp: 6, compacted: 1 },
          { role: "assistant", content: null, timestamp: 7 },
        ],
      },
      {
        id: "s-archived",
        gitRepoRoot: projectRoot,
        startedAt: 1_700_000_500,
        archived: 1,
        messages: [{ role: "user", content: "archived content", timestamp: 8 }],
      },
    ]);
    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    const live = result.sessions?.[0];
    expect(live?.turnCount).toBe(2);
    expect(live?.digest).toContain("hello");
    expect(live?.digest).toContain("hi there");
    expect(live?.digest).not.toContain("tool output");
    expect(live?.digest).not.toContain("rewound turn");
    expect(live?.digest).not.toContain("compacted");
    expect(live?.digest).not.toContain("archived content");
  });

  it("caps at maxSessions, most recent first", async () => {
    seedDb(
      [1, 2, 3, 4].map((n) => ({
        id: `s${n}`,
        gitRepoRoot: projectRoot,
        startedAt: n,
        endedAt: n + 0.5,
        messages: [{ role: "user", content: `message ${n}`, timestamp: n }],
      }))
    );
    const result = await snapshot(2);
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["s4", "s3"]);
  });

  it("returns no sessions instead of crashing on schema drift", async () => {
    const db = new Database(path.join(hermesHome, "state.db"));
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY)"); // missing every expected column
    db.close();
    const result = await snapshot();
    expect(result.sessions).toEqual([]);
  });

  it("redacts secrets inside digests", async () => {
    seedDb([
      {
        id: "s-secret",
        gitRepoRoot: projectRoot,
        startedAt: 1,
        messages: [{ role: "user", content: "my key is sk-ABCDEFGHIJKLMNOP1234", timestamp: 1 }],
      },
    ]);
    const result = await snapshot();
    expect(result.sessions?.[0]?.digest).toContain("[REDACTED:api-key]");
    expect(result.sessions?.[0]?.digest).not.toContain("sk-ABCDEFGHIJKLMNOP1234");
  });

  it("takes no other project whose path only looks alike to a pattern", async () => {
    const parent = projectRoot;
    projectRoot = path.join(parent, "my_app");
    mkdirSync(projectRoot);
    const messages = [{ role: "user", content: "hello", timestamp: 1 }];
    seedDb([
      { id: "twin", cwd: path.join(parent, "myXapp", "src"), startedAt: 2, messages },
      { id: "mine", cwd: path.join(projectRoot, "src"), startedAt: 1, messages },
    ]);
    expect((await snapshot()).sessions?.map(({ sessionId }) => sessionId)).toEqual(["mine"]);
    projectRoot = parent;
  });
});
