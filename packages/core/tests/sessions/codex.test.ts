import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCodexConnector, parseCodexTurns } from "../../src/connectors/sessions/codex.js";

function meta(cwd: string): string {
  return JSON.stringify({
    timestamp: "2026-07-10T09-00-00",
    type: "session_meta",
    payload: { session_id: "u-1", id: "u-1", timestamp: "2026-07-10T09-00-00", cwd, source: "cli" },
  });
}

function responseMessage(role: string, text: string, kind = "output_text"): string {
  return JSON.stringify({
    timestamp: "2026-07-10T09:01:00Z",
    type: "response_item",
    payload: { type: "message", role, content: [{ type: kind, text }] },
  });
}

describe("parseCodexTurns", () => {
  it("prefers response_item messages and skips tool/reasoning/system records", () => {
    const raw = [
      meta("/proj"),
      JSON.stringify({
        timestamp: "t",
        type: "response_item",
        payload: { type: "reasoning", summary: [] },
      }),
      responseMessage("user", "fix the bug", "input_text"),
      JSON.stringify({
        timestamp: "t",
        type: "response_item",
        payload: { type: "function_call", name: "exec", arguments: "{}", call_id: "c1" },
      }),
      JSON.stringify({
        timestamp: "t",
        type: "response_item",
        payload: { type: "function_call_output", call_id: "c1", output: "secret tool output" },
      }),
      responseMessage("assistant", "Fixed by pinning the clock."),
      responseMessage("developer", "injected instructions", "input_text"),
      // duplicate assistant turn via event_msg must NOT double-count
      JSON.stringify({
        timestamp: "t",
        type: "event_msg",
        payload: { type: "agent_message", message: "Fixed by pinning the clock." },
      }),
    ].join("\n");

    const turns = parseCodexTurns(raw);
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(turns[0]?.text).toBe("fix the bug");
    expect(turns[1]?.text).toContain("pinning the clock");
  });

  it("falls back to event_msg user/agent messages when no response_item messages exist", () => {
    const raw = [
      meta("/proj"),
      JSON.stringify({
        timestamp: "t1",
        type: "event_msg",
        payload: { type: "user_message", message: "hello codex", kind: "plain" },
      }),
      JSON.stringify({
        timestamp: "t2",
        type: "event_msg",
        payload: { type: "token_count", input: 10 },
      }),
      JSON.stringify({
        timestamp: "t3",
        type: "event_msg",
        payload: { type: "agent_message", message: "hello human" },
      }),
    ].join("\n");
    const turns = parseCodexTurns(raw);
    expect(turns.map((t) => [t.role, t.text])).toEqual([
      ["user", "hello codex"],
      ["assistant", "hello human"],
    ]);
  });

  it("parses oldest bare-legacy lines (no payload wrapper)", () => {
    const raw = [
      JSON.stringify({ id: "legacy", timestamp: "2025-08-13T15:22:56.917Z", instructions: null }),
      JSON.stringify({ record_type: "state" }),
      JSON.stringify({ type: "message", id: null, role: "user", content: [{ type: "input_text", text: "old style" }] }),
      JSON.stringify({ type: "message", role: "assistant", content: [{ type: "output_text", text: "still works" }] }),
    ].join("\n");
    const turns = parseCodexTurns(raw);
    expect(turns.map((t) => t.text)).toEqual(["old style", "still works"]);
  });

  it("strips request prefixes and drops injected wrapper turns", () => {
    const raw = [
      responseMessage("user", "<environment_context>stuff</environment_context>", "input_text"),
      responseMessage("user", "## My request for Codex: do the thing", "input_text"),
    ].join("\n");
    const turns = parseCodexTurns(raw);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.text).toBe("do the thing");
  });
});

describe("codex session connector", () => {
  let projectRoot: string;
  let codexHome: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-codex-root-"));
    codexHome = mkdtempSync(path.join(os.tmpdir(), "cb-codex-home-"));
  });

  afterEach(() => {
    for (const dir of [projectRoot, codexHome]) rmSync(dir, { recursive: true, force: true });
  });

  function writeRollout(name: string, lines: string[], mtimeSec: number): void {
    const dir = path.join(codexHome, "sessions", "2026", "07", "10");
    mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, name);
    writeFileSync(filePath, lines.join("\n"));
    utimesSync(filePath, mtimeSec, mtimeSec);
  }

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createCodexConnector({ codexHome, maxSessions }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
  }

  it("is enabled only when the sessions dir exists", () => {
    const connector = createCodexConnector({ codexHome });
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    mkdirSync(path.join(codexHome, "sessions"), { recursive: true });
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("scopes by session_meta cwd and orders by recency", async () => {
    writeRollout(
      "rollout-2026-07-10T09-00-00-aaa.jsonl",
      [meta(projectRoot), responseMessage("user", "first session", "input_text")],
      1_000
    );
    writeRollout(
      "rollout-2026-07-10T10-00-00-bbb.jsonl",
      [meta(path.join(projectRoot, "sub")), responseMessage("user", "subdir session", "input_text")],
      2_000
    );
    writeRollout(
      "rollout-2026-07-10T11-00-00-ccc.jsonl",
      [meta("/elsewhere"), responseMessage("user", "other project", "input_text")],
      3_000
    );

    const result = await snapshot();
    expect(result.sessions?.map((s) => s.sessionId)).toEqual([
      "2026-07-10T10-00-00-bbb",
      "2026-07-10T09-00-00-aaa",
    ]);
    expect(result.sessions?.every((s) => s.source === "codex")).toBe(true);
  });

  it("digests only the tail of oversized rollouts", async () => {
    const filler = responseMessage("assistant", "early filler ".repeat(50));
    const lines = [meta(projectRoot), ...Array.from({ length: 200 }, () => filler),
      responseMessage("user", "the recent question", "input_text"),
      responseMessage("assistant", "the recent answer")];
    writeRollout("rollout-2026-07-10T12-00-00-ddd.jsonl", lines, 4_000);

    const config = loadConfig({ root: projectRoot, env: {} });
    const result = await createCodexConnector({ codexHome, maxTailBytes: 4_096 }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions?.[0]?.digest).toContain("the recent answer");
  });
});
