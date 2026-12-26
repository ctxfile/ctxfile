import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCodexConnector, parseCodexTurns } from "../../src/connectors/sessions/codex.js";
import { mergeIngestedSessions } from "../../src/ingest.js";
import { IngestStore } from "../../src/storage/ingest-store.js";

function meta(cwd: string, id: unknown = "u-1", more: object = {}): string {
  return JSON.stringify({
    timestamp: "2026-07-10T09-00-00",
    type: "session_meta",
    payload: { session_id: id, id, timestamp: "2026-07-10T09-00-00", cwd, source: "cli", ...more },
  });
}

function event(type: string, fields: object): string {
  return JSON.stringify({ timestamp: "t", type: "event_msg", payload: { type, ...fields } });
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

  it("drops the project's instructions and the note about a stopped turn, which the user didn't write", () => {
    const raw = [
      responseMessage("user", "# AGENTS.md instructions for /proj\n\n<INSTRUCTIONS>be brief</INSTRUCTIONS>", "input_text"),
      responseMessage("user", "hello", "input_text"),
      responseMessage("user", "<turn_aborted>The user interrupted the previous turn.</turn_aborted>", "input_text"),
    ].join("\n");
    expect(parseCodexTurns(raw).map((t) => t.text)).toEqual(["hello"]);
  });

  describe("after the user went back", () => {
    const asked = (text: string) => [responseMessage("user", text, "input_text"), event("user_message", { message: text })];
    const answered = (text: string) => [event("agent_message", { message: text }), responseMessage("assistant", text)];
    const texts = (...lines: (string | string[])[]) => parseCodexTurns(lines.flat().join("\n")).map((t) => t.text);

    it("leaves out the turns that were taken back", () => {
      expect(
        texts(asked("start"), answered("ok"), asked("the velvet plan"), answered("velvet it is"), event("thread_rolled_back", { num_turns: 1 }), asked("the plain plan"), answered("plain it is"))
      ).toEqual(["start", "ok", "the plain plan", "plain it is"]);
    });

    it("counts only what the user sent, with text or without", () => {
      const picture = [responseMessage("user", "", "input_text"), event("user_message", { message: "", images: ["x"] })];
      const stopped = responseMessage("user", "<some_note>stopped</some_note>", "input_text");
      expect(texts(asked("start"), asked("the velvet plan"), stopped, event("thread_rolled_back", { num_turns: 1 }))).toEqual(["start"]);
      expect(texts(asked("start"), answered("ok"), picture, answered("a cat"), event("thread_rolled_back", { num_turns: 1 }))).toEqual(["start", "ok"]);
    });

    it("works in every form a chat is stored in", () => {
      const back = event("thread_rolled_back", { num_turns: 1 });
      const [first, second] = ["start", "the velvet plan"].map((message) => event("user_message", { message }));
      expect(texts(first!, event("agent_message", { message: "ok" }), second!, back)).toEqual(["start", "ok"]);
      const items = ["start", "the velvet plan"].map((text) => responseMessage("user", text, "input_text"));
      expect(texts(items, back)).toEqual(["start"]);
      expect(texts([second!, items[1]!], back, asked("the plain plan"))).toEqual(["the plain plan"]);
    });

    it("keeps nothing from before when it went back further than the part that is read", () => {
      expect(texts(answered("velvet it is"), asked("more velvet"), event("thread_rolled_back", { num_turns: 2 }), asked("the plain plan"))).toEqual(["the plain plan"]);
      expect(texts(answered("ok"), asked("the velvet plan"), event("thread_rolled_back", { num_turns: 1 }))).toEqual(["ok"]);
    });

    it("changes nothing for a number that makes no sense", () => {
      for (const num_turns of [0, -1, "1", null]) expect(texts(asked("start"), event("thread_rolled_back", { num_turns }))).toEqual(["start"]);
    });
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
      [meta(projectRoot, "aaa"), responseMessage("user", "first session", "input_text")],
      1_000
    );
    writeRollout(
      "rollout-2026-07-10T10-00-00-bbb.jsonl",
      [meta(path.join(projectRoot, "sub"), "bbb"), responseMessage("user", "subdir session", "input_text")],
      2_000
    );
    writeRollout(
      "rollout-2026-07-10T11-00-00-ccc.jsonl",
      [meta("/elsewhere"), responseMessage("user", "other project", "input_text")],
      3_000
    );

    const result = await snapshot();
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["bbb", "aaa"]);
    expect(result.sessions?.every((s) => s.source === "codex")).toBe(true);
  });

  it("goes by Codex's own id, so a chat the agent also saved itself appears once", async () => {
    writeRollout("rollout-2026-07-10T09-00-00-aaa.jsonl", [meta(projectRoot, "aaa"), responseMessage("user", "hello", "input_text")], 1_000);
    const { sessions } = await snapshot();
    const store = new IngestStore(path.join(codexHome, "ingest.db"));
    try {
      store.ingest(projectRoot, { ctxfile_ingest_schema: "1", source: { harness: "codex" }, session: { session_id: "aaa", summary: "Said hello.", key_decisions: [], files_touched: [], open_items: [] } }, Date.now(), "ingest_context");
      expect(store.list(projectRoot)).toHaveLength(1);
      expect(mergeIngestedSessions(sessions, store.list(projectRoot))?.map((s) => s.sessionId)).toEqual(["aaa"]);
    } finally {
      store.close();
    }
  });

  it("falls back to the file's name when the id is missing or no text", async () => {
    for (const [i, id] of [null, 42, " "].entries()) {
      writeRollout(`rollout-2026-07-10T09-00-0${i}-x.jsonl`, [meta(projectRoot, id), responseMessage("user", "hello", "input_text")], i + 1);
    }
    expect((await snapshot()).sessions?.map((s) => s.sessionId)).toEqual(["2026-07-10T09-00-02-x", "2026-07-10T09-00-01-x", "2026-07-10T09-00-00-x"]);
  });

  it("reads a header of any usual length, and gives up on one without an end", async () => {
    const question = responseMessage("user", "the recent question", "input_text");
    writeRollout("rollout-2026-07-10T12-00-00-long.jsonl", [meta(projectRoot, "long", { base_instructions: { text: "é".repeat(60_000) } }), question], 1_000);
    writeRollout("rollout-2026-07-10T12-00-00-endless.jsonl", [meta(projectRoot, "endless", { base_instructions: { text: "x".repeat(5 * 1024 * 1024) } }), question], 2_000);
    const { sessions } = await snapshot();
    expect(sessions?.map((s) => s.sessionId)).toEqual(["long"]);
    expect(sessions?.[0]?.digest).toContain("the recent question");
  });

  it("looks past chats without a word to find the newest ones", async () => {
    writeRollout("rollout-2026-07-10T09-00-00-aaa.jsonl", [meta(projectRoot, "aaa"), responseMessage("user", "hello", "input_text")], 1_000);
    for (const id of ["b", "c", "d"]) writeRollout(`rollout-2026-07-10T10-00-00-${id}.jsonl`, [meta(projectRoot, id), "null"], 2_000);
    expect((await snapshot()).sessions?.map((s) => s.sessionId)).toEqual(["aaa"]);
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
