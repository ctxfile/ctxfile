import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenCodeConnector } from "../../src/connectors/sessions/opencode.js";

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

describe("opencode session connector", () => {
  let projectRoot: string;
  let dataDir: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-oc-root-"));
    dataDir = mkdtempSync(path.join(os.tmpdir(), "cb-oc-data-"));
  });

  afterEach(() => {
    meanwhile.act = () => undefined;
    for (const dir of [projectRoot, dataDir]) rmSync(dir, { recursive: true, force: true });
  });

  interface Seed {
    id: string;
    directory?: string;
    projectWorktree?: string;
    parentId?: string | null;
    timeCreated: number;
    timeUpdated?: number;
    messages: { id: string; role: string; created: number; parts: { id: string; type: string; text?: string; synthetic?: boolean }[] }[];
  }

  function seedDb(seeds: Seed[]): void {
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(path.join(dataDir, "opencode.db"));
    db.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
      CREATE TABLE session (
        id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT,
        title TEXT, time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT, time_created INTEGER);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
    `);
    const insertProject = db.prepare("INSERT OR IGNORE INTO project (id, worktree) VALUES (?, ?)");
    const insertSession = db.prepare(
      "INSERT INTO session (id, project_id, parent_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    const insertMessage = db.prepare("INSERT INTO message (id, session_id, data, time_created) VALUES (?, ?, ?, ?)");
    const insertPart = db.prepare("INSERT INTO part (id, message_id, session_id, data) VALUES (?, ?, ?, ?)");

    for (const seed of seeds) {
      const projectId = seed.projectWorktree ? `prj-${seed.id}` : "global";
      if (seed.projectWorktree) insertProject.run(projectId, seed.projectWorktree);
      insertSession.run(
        seed.id,
        projectId,
        seed.parentId ?? null,
        seed.directory ?? null,
        `title ${seed.id}`,
        seed.timeCreated,
        seed.timeUpdated ?? seed.timeCreated
      );
      for (const message of seed.messages) {
        insertMessage.run(
          message.id,
          seed.id,
          JSON.stringify({ role: message.role, time: { created: message.created } }),
          message.created
        );
        for (const part of message.parts) {
          insertPart.run(
            part.id,
            message.id,
            seed.id,
            JSON.stringify({ type: part.type, text: part.text, synthetic: part.synthetic })
          );
        }
      }
    }
    db.close();
  }

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createOpenCodeConnector({ dataDir, maxSessions }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
  }

  it("is enabled only when an opencode*.db exists", () => {
    const connector = createOpenCodeConnector({ dataDir });
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    seedDb([]);
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("never brings back a chat that was removed when OpenCode closes in the middle of copying", async () => {
    const chat = (id: string, text: string): Seed => ({
      id,
      directory: projectRoot,
      timeCreated: 1_000,
      messages: [{ id: `msg_${id}`, role: "user", created: 1_001, parts: [{ id: `prt_${id}`, type: "text", text }] }],
    });
    seedDb([chat("kept", "the plain plan"), chat("removed", "the velvet plan")]);
    const live = new Database(path.join(dataDir, "opencode.db"));
    try {
      live.pragma("journal_mode = WAL");
      live.exec("DELETE FROM session WHERE id = 'removed'");
      meanwhile.act = () => live.close();
      expect((await snapshot()).sessions?.map((s) => s.sessionId)).toEqual(["kept"]);
    } finally {
      live.close();
    }
  });

  it("digests sessions scoped by directory or project worktree", async () => {
    seedDb([
      {
        id: "ses_match_dir",
        directory: projectRoot,
        timeCreated: 1_000,
        messages: [
          {
            id: "msg_1",
            role: "user",
            created: 1_001,
            parts: [{ id: "prt_1", type: "text", text: "refactor the cache" }],
          },
          {
            id: "msg_2",
            role: "assistant",
            created: 1_002,
            parts: [
              { id: "prt_2", type: "reasoning", text: "thinking..." },
              { id: "prt_3", type: "text", text: "Extracted the fingerprint check." },
              { id: "prt_4", type: "tool", text: undefined },
              { id: "prt_5", type: "text", text: "synthetic note", synthetic: true },
            ],
          },
        ],
      },
      {
        id: "ses_match_worktree",
        directory: "/tmp/worktree-checkout",
        projectWorktree: projectRoot,
        timeCreated: 2_000,
        messages: [
          {
            id: "msg_3",
            role: "user",
            created: 2_001,
            parts: [{ id: "prt_6", type: "text", text: "run the linter" }],
          },
        ],
      },
      {
        id: "ses_other",
        directory: "/elsewhere",
        timeCreated: 3_000,
        messages: [
          { id: "msg_4", role: "user", created: 3_001, parts: [{ id: "prt_7", type: "text", text: "nope" }] },
        ],
      },
      {
        id: "ses_child",
        directory: projectRoot,
        parentId: "ses_match_dir",
        timeCreated: 4_000,
        messages: [
          { id: "msg_5", role: "user", created: 4_001, parts: [{ id: "prt_8", type: "text", text: "subtask" }] },
        ],
      },
    ]);

    const result = await snapshot();
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["ses_match_worktree", "ses_match_dir"]);
    const main = result.sessions?.find((s) => s.sessionId === "ses_match_dir");
    expect(main?.source).toBe("opencode");
    expect(main?.turnCount).toBe(2);
    expect(main?.digest).toContain("fingerprint check");
    expect(main?.digest).not.toContain("thinking...");
    expect(main?.digest).not.toContain("synthetic note");
    expect(main?.startedAt).toBe(new Date(1_000).toISOString());
  });

  it("returns no sessions instead of crashing on schema drift", async () => {
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(path.join(dataDir, "opencode.db"));
    db.exec("CREATE TABLE session (id TEXT PRIMARY KEY)");
    db.close();
    const result = await snapshot();
    expect(result.sessions).toEqual([]);
  });

  it("redacts secrets inside digests", async () => {
    seedDb([
      {
        id: "ses_secret",
        directory: projectRoot,
        timeCreated: 1_000,
        messages: [
          {
            id: "msg_s",
            role: "user",
            created: 1_001,
            parts: [{ id: "prt_s", type: "text", text: "use sk-ABCDEFGHIJKLMNOP1234 for auth" }],
          },
        ],
      },
    ]);
    const result = await snapshot();
    expect(result.sessions?.[0]?.digest).toContain("[REDACTED:api-key]");
  });

  it("takes no other project whose path only looks alike to a pattern", async () => {
    const parent = projectRoot;
    projectRoot = path.join(parent, "my_app");
    mkdirSync(projectRoot);
    const messages = (id: string) => [{ id: `m-${id}`, role: "user", created: 1, parts: [{ id: `p-${id}`, type: "text", text: "hello" }] }];
    seedDb([
      { id: "twin", directory: path.join(parent, "myXapp", "src"), timeCreated: 2, messages: messages("twin") },
      { id: "mine", directory: path.join(projectRoot, "src"), timeCreated: 1, messages: messages("mine") },
      { id: "win", directory: `${projectRoot}\\lib`, timeCreated: 0, messages: messages("win") },
    ]);
    expect((await snapshot()).sessions?.map(({ sessionId }) => sessionId)).toEqual(["mine", "win"]);
    projectRoot = parent;
  });
});
