import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCursorConnector, encodeCursorProjectPath, type CursorConnectorOptions } from "../../src/connectors/sessions/cursor.js";
import { UserError } from "../../src/user-error.js";

function transcriptLine(role: string, text: string): string {
  return JSON.stringify({ role, message: { content: [{ type: "text", text }] } }) + "\n";
}

describe("cursor session connector", () => {
  let projectRoot: string;
  let cursorHomeDir: string;
  let cursorUserDir: string;

  beforeEach(() => {
    // On Windows the usual name may be a short one (RUNNER~1), which no folder lists.
    projectRoot = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), "cb-cur-root-"));
    cursorHomeDir = mkdtempSync(path.join(os.tmpdir(), "cb-cur-home-"));
    cursorUserDir = mkdtempSync(path.join(os.tmpdir(), "cb-cur-user-"));
    openedInCursor(projectRoot);
  });

  afterEach(() => {
    for (const dir of [projectRoot, cursorHomeDir, cursorUserDir]) rmSync(dir, { recursive: true, force: true });
  });

  function connector(extra: Partial<CursorConnectorOptions> = {}) {
    return createCursorConnector({ cursorHomeDir, cursorUserDir, maxTokensPerSession: 2_000, ...extra });
  }

  async function snapshot(extra: Partial<CursorConnectorOptions> = {}) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return connector(extra).snapshot({ config, budget: new TokenBudget(50_000) });
  }

  /** Cursor keeps a record of every folder that was opened in it. */
  function openedInCursor(folder: string, record: object = { folder: pathToFileURL(folder).href }): string {
    const dir = path.join(cursorUserDir, "workspaceStorage", encodeURIComponent(folder).slice(-100));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "workspace.json"), JSON.stringify(record));
    return dir;
  }

  function writeTranscript(id: string, lines: string) {
    const dir = path.join(cursorHomeDir, "projects", encodeCursorProjectPath(projectRoot), "agent-transcripts", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${id}.jsonl`), lines);
  }

  function writeComposerDb(composers: { id: string; createdAt: number; bubbles: { id: string; type: number; text: string }[] }[]) {
    const dir = path.join(cursorUserDir, "globalStorage");
    mkdirSync(dir, { recursive: true });
    const db = new Database(path.join(dir, "state.vscdb"));
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const insert = db.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)");
    for (const composer of composers) {
      insert.run(
        `composerData:${composer.id}`,
        JSON.stringify({
          composerId: composer.id,
          createdAt: composer.createdAt,
          fullConversationHeadersOnly: composer.bubbles.map((b) => ({ bubbleId: b.id, type: b.type })),
        })
      );
      for (const bubble of composer.bubbles) {
        insert.run(`bubbleId:${composer.id}:${bubble.id}`, JSON.stringify({ text: bubble.text, type: bubble.type }));
      }
    }
    db.close();
  }

  it("encodes cursor project slugs without a leading dash", () => {
    expect(encodeCursorProjectPath("/Users/me/projects/demoApp")).toBe("Users-me-projects-demoApp");
  });

  it("encodes a Windows drive path the way Cursor does (colon dropped, drive lower-cased)", () => {
    const encoded = encodeCursorProjectPath("C:\\Users\\me\\proj");
    expect(encoded).not.toContain(":");
    expect(encoded).not.toContain("\\");
    expect(encoded).toBe("c-Users-me-proj");
  });

  it("is disabled when cursor is not installed", () => {
    const config = loadConfig({ root: projectRoot, env: {} });
    const c = createCursorConnector({
      cursorHomeDir: path.join(cursorHomeDir, "nope"),
      cursorUserDir: path.join(cursorUserDir, "nope"),
    });
    expect(c.isEnabled(config)).toBe(false);
    expect(connector().isEnabled(config)).toBe(true);
  });

  it("parses workspace agent transcripts", async () => {
    writeTranscript(
      "session-a",
      transcriptLine("user", "Fix the login bug") +
        "garbage line\n" +
        transcriptLine("assistant", "Patched auth.ts ghp_abcdefghijklmnopqrstuvwxyz0123456789")
    );
    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions![0]!;
    expect(session.source).toBe("cursor");
    expect(session.sessionId).toBe("session-a");
    expect(session.turnCount).toBe(2);
    expect(session.digest).toContain("user: Fix the login bug");
    expect(session.digest).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("does NOT read the global composer DB by default (privacy: no unrelated chats)", async () => {
    writeComposerDb([
      { id: "comp-1", createdAt: Date.parse("2026-07-01T00:00:00Z"), bubbles: [{ id: "b1", type: 1, text: "unrelated chat" }] },
    ]);
    // No workspace transcripts + no opt-in: the project ingests nothing.
    const result = await snapshot();
    expect(result.sessions).toEqual([]);
  });

  it("falls back to the composer DB only when includeGlobalComposer is opted in, flagged unverified", async () => {
    writeComposerDb([
      {
        id: "comp-1",
        createdAt: Date.parse("2026-07-01T00:00:00Z"),
        bubbles: [
          { id: "b1", type: 1, text: "refactor the payment flow" },
          { id: "b2", type: 2, text: "done, see payment.ts" },
        ],
      },
    ]);
    const result = await snapshot({ includeGlobalComposer: true });
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions![0]!;
    expect(session.sessionId).toBe("comp-1");
    expect(session.digest).toContain("(workspace unverified)");
    expect(session.digest).toContain("user: refactor the payment flow");
    expect(session.digest).toContain("assistant: done, see payment.ts");
  });

  it("prefers transcripts over the composer DB", async () => {
    writeTranscript("session-a", transcriptLine("user", "from transcript"));
    writeComposerDb([
      { id: "comp-1", createdAt: 1, bubbles: [{ id: "b1", type: 1, text: "from composer db" }] },
    ]);
    const result = await snapshot();
    expect(result.sessions!.map((s) => s.sessionId)).toEqual(["session-a"]);
  });

  it("tolerates a malformed composer DB", async () => {
    const dir = path.join(cursorUserDir, "globalStorage");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "state.vscdb"), "this is not sqlite");
    const result = await snapshot({ includeGlobalComposer: true });
    expect(result.sessions).toEqual([]);
  });

  it("reads nothing when two project folders get the same name, because it can't tell whose chats they are", async () => {
    // Cursor turns both x/my-app and x/my/app into x-my-app, and its transcripts don't say where they ran.
    const parent = projectRoot;
    projectRoot = path.join(parent, "my-app");
    mkdirSync(projectRoot);
    openedInCursor(projectRoot);
    writeTranscript("t1", transcriptLine("user", "the velvet plan"));
    expect((await snapshot()).sessions).toHaveLength(1);
    mkdirSync(path.join(parent, "my", "app"), { recursive: true });
    await expect(snapshot()).rejects.toThrow(UserError);
    projectRoot = parent;
  });

  describe("chats that may be from a project that is gone", () => {
    let parent: string;
    beforeEach(() => {
      parent = projectRoot;
      projectRoot = path.join(parent, "my-app");
      mkdirSync(projectRoot);
      writeTranscript("theirs", transcriptLine("user", "the velvet plan"));
    });
    afterEach(() => rmSync(parent, { recursive: true, force: true }));

    it("are left out, with a reason, while Cursor has no record of this folder", async () => {
      await expect(snapshot()).rejects.toThrow("Open this folder in the Cursor app");
      await expect(snapshot()).rejects.toThrow(UserError);
    });

    it.each([
      ["another folder", () => ({ folder: pathToFileURL(path.join(parent, "my", "app")).href })],
      ["one that differs only in punctuation or case", () => ({ folder: pathToFileURL(path.join(parent, "My.App")).href })],
      ["one on another computer", () => ({ folder: `vscode-remote://ssh-remote%2Bserver${pathToFileURL(projectRoot).pathname}` })],
    ])("are left out when Cursor also knew %s by that name", async (_what, record) => {
      openedInCursor(projectRoot);
      openedInCursor(path.join(parent, "other"), record());
      await expect(snapshot()).rejects.toThrow("another folder");
    });

    it("are left out when they are older than Cursor's record of this folder", async () => {
      const old = path.join(cursorHomeDir, "projects", encodeCursorProjectPath(projectRoot), "agent-transcripts", "theirs", "theirs.jsonl");
      utimesSync(old, 1_000, 1_000);
      openedInCursor(projectRoot);
      await expect(snapshot()).rejects.toThrow("Open this folder in the Cursor app");
      writeTranscript("mine", transcriptLine("user", "the plain plan"));
      const { sessions } = await snapshot();
      expect(sessions?.map(({ sessionId }) => sessionId)).toEqual(["mine"]);
    });

    it("don't stand in the way of folders with other names, damaged records, or this folder under a second name", async () => {
      openedInCursor(projectRoot);
      openedInCursor(path.join(parent, "elsewhere"));
      openedInCursor(path.join(parent, "odd"), { folder: "not an address" });
      openedInCursor(path.join(parent, "several"), { workspace: "file:///x/several.code-workspace" });
      writeFileSync(path.join(openedInCursor(path.join(parent, "broken")), "workspace.json"), "{");
      mkdirSync(path.join(cursorUserDir, "workspaceStorage", "empty"));
      const link = path.join(parent, "link");
      symlinkSync(parent, link, "junction");
      openedInCursor(path.join(link, "my-app"));
      writeTranscript("theirs", transcriptLine("user", "in fact ours"));
      expect((await snapshot()).sessions).toHaveLength(1);
    });
  });

  it("goes on without a chat that disappears while the folder is read", async () => {
    writeTranscript("kept", transcriptLine("user", "hello"));
    const dir = path.join(cursorHomeDir, "projects", encodeCursorProjectPath(projectRoot), "agent-transcripts", "gone");
    mkdirSync(dir);
    symlinkSync(path.join(dir, "nowhere"), path.join(dir, "gone.jsonl"));
    expect((await snapshot()).sessions?.map(({ sessionId }) => sessionId)).toEqual(["kept"]);
  });
});
