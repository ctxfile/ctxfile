import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenClawConnector } from "../../src/connectors/sessions/openclaw.js";

describe("openclaw session connector", () => {
  let projectRoot: string;
  let stateDir: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-claw-root-"));
    stateDir = mkdtempSync(path.join(os.tmpdir(), "cb-claw-state-"));
  });

  afterEach(() => {
    for (const dir of [projectRoot, stateDir]) rmSync(dir, { recursive: true, force: true });
  });

  function header(id: unknown, cwd: string): string {
    last = null;
    return JSON.stringify({ type: "session", id, cwd, timestamp: "2026-07-10T08:00:00.000Z" });
  }

  let last: string | null = null;
  let count = 0;
  /** Follows the entry before it, unless told otherwise. */
  function message(role: string, text: string, { id = `e${(count += 1)}`, parentId = last, timestamp = "2026-07-10T08:01:00.000Z" }: { id?: string; parentId?: string | null; timestamp?: string } = {}): string {
    last = id;
    return JSON.stringify({
      type: "message",
      id,
      parentId,
      timestamp,
      message: { role, content: [{ type: "text", text }] },
    });
  }

  function writeSession(agent: string, fileName: string, lines: string[], mtimeSec = 1_000): void {
    const dir = path.join(stateDir, "agents", agent, "sessions");
    mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, fileName);
    writeFileSync(filePath, lines.join("\n"));
    utimesSync(filePath, mtimeSec, mtimeSec);
  }

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createOpenClawConnector({ stateDir, maxSessions }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
  }

  it("is enabled only when the agents dir exists", () => {
    const connector = createOpenClawConnector({ stateDir });
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    mkdirSync(path.join(stateDir, "agents"), { recursive: true });
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("digests sessions whose header cwd matches the project", async () => {
    writeSession("main", "abc.jsonl", [
      header("abc", projectRoot),
      JSON.stringify({ type: "custom", data: "extension state" }),
      message("user", "deploy the worker"),
      JSON.stringify({ type: "message", id: "e2", message: { role: "toolResult", content: [{ type: "text", text: "tool noise" }] } }),
      message("assistant", "Worker deployed to staging."),
      JSON.stringify({ type: "compaction", firstKeptEntryId: "e1", tokensBefore: 999 }),
      JSON.stringify({ type: "branch_summary", text: "branch stuff" }),
    ]);
    writeSession("main", "other.jsonl", [header("other", "/not/this/project"), message("user", "different project")]);

    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions?.[0];
    expect(session?.source).toBe("openclaw");
    expect(session?.sessionId).toBe("abc");
    expect(session?.turnCount).toBe(2);
    expect(session?.digest).toContain("Worker deployed");
    expect(session?.digest).not.toContain("tool noise");
    expect(session?.digest).not.toContain("extension state");
    expect(session?.startedAt).toBe("2026-07-10T08:01:00.000Z");
  });

  it("skips backup/reset/deleted variants and headerless files, across agents", async () => {
    writeSession("main", "live.jsonl", [header("live", projectRoot), message("user", "live session")], 2_000);
    writeSession("main", "old.jsonl.bak", [header("bak", projectRoot), message("user", "backup")]);
    writeSession("main", "gone.jsonl.deleted.123", [header("del", projectRoot), message("user", "deleted")]);
    writeSession("main", "broken.jsonl", ["{not json"]);
    writeSession("second-agent", "xyz.jsonl", [header("xyz", projectRoot), message("user", "second agent session")], 3_000);

    const result = await snapshot();
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["xyz", "live"]);
  });

  describe("a conversation that went back and took another way", () => {
    const digest = async () => (await snapshot()).sessions?.[0]?.digest;

    it("is read along the way it is on now", async () => {
      writeSession("main", "s.jsonl", [
        header("s", projectRoot),
        message("user", "start", { id: "a", parentId: null }),
        message("assistant", "the velvet plan", { id: "b", parentId: "a" }),
        message("assistant", "the plain plan", { id: "c", parentId: "a" }),
        message("user", "go on", { id: "d", parentId: "c" }),
      ]);
      expect(await digest()).toBe("user: start\n---\nassistant: the plain plan\n---\nuser: go on");
    });

    it("ends where a leaf entry points", async () => {
      writeSession("main", "s.jsonl", [
        header("s", projectRoot),
        message("user", "start", { id: "a", parentId: null }),
        message("assistant", "the velvet plan", { id: "b", parentId: "a" }),
        JSON.stringify({ type: "leaf", id: "l", parentId: "b", targetId: "a" }),
      ]);
      expect(await digest()).toBe("user: start");
    });

    it("is read in file order where entries don't say what they follow", async () => {
      const plain = (role: string, text: string) => JSON.stringify({ type: "message", message: { role, content: text } });
      writeSession("main", "s.jsonl", [header("s", projectRoot), plain("user", "one"), plain("assistant", "two")]);
      expect(await digest()).toBe("user: one\n---\nassistant: two");
    });
  });

  it("goes by the file's name when the chat's id is no text", async () => {
    writeSession("main", "number.jsonl", [header(42, projectRoot), message("user", "hello")]);
    writeSession("main", "empty.jsonl", [header("", projectRoot), message("user", "hello")]);
    expect((await snapshot()).sessions?.map((s) => s.sessionId).sort()).toEqual(["empty", "number"]);
  });

  it("reads a chat with a long first line", async () => {
    const long = JSON.stringify({ type: "session", id: "s", cwd: projectRoot, notes: "x".repeat(60_000) });
    writeSession("main", "s.jsonl", [long, message("user", "hello", { parentId: null })]);
    expect((await snapshot()).sessions?.map((s) => s.digest)).toEqual(["user: hello"]);
  });

  it("caps at maxSessions by file recency", async () => {
    for (const [i, when] of [1_000, 3_000, 2_000].entries()) {
      writeSession("main", `s${i}.jsonl`, [header(`s${i}`, projectRoot), message("user", `question ${i}`)], when);
    }
    const result = await snapshot(2);
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["s1", "s2"]);
  });
});
