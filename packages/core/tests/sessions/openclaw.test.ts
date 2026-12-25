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

  function header(id: string, cwd: string): string {
    return JSON.stringify({ type: "session", id, cwd, timestamp: "2026-07-10T08:00:00.000Z" });
  }

  function message(role: string, text: string, timestamp = "2026-07-10T08:01:00.000Z"): string {
    return JSON.stringify({
      type: "message",
      id: "e1",
      parentId: null,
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

  it("caps at maxSessions by file recency", async () => {
    for (const [i, when] of [1_000, 3_000, 2_000].entries()) {
      writeSession("main", `s${i}.jsonl`, [header(`s${i}`, projectRoot), message("user", `question ${i}`)], when);
    }
    const result = await snapshot(2);
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["s1", "s2"]);
  });
});
