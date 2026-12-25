import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeCodeConnector, encodeProjectPath } from "../../src/connectors/sessions/claudeCode.js";
import { TokenBudget } from "../../src/index.js";

function line(obj: unknown): string {
  return JSON.stringify(obj) + "\n";
}

let cwd: string;
const userTurn = (text: string, timestamp: string, where = cwd) =>
  line({ type: "user", cwd: where, timestamp, message: { role: "user", content: text } });
const assistantTurn = (text: string, timestamp: string) =>
  line({
    type: "assistant",
    cwd,
    timestamp,
    message: { role: "assistant", content: [{ type: "text", text }, { type: "tool_use", name: "Bash" }] },
  });

describe("claude code session connector", () => {
  let projectRoot: string;
  let claudeDir: string;
  let sessionsDir: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-cc-root-"));
    cwd = projectRoot;
    claudeDir = mkdtempSync(path.join(os.tmpdir(), "cb-cc-home-"));
    sessionsDir = path.join(claudeDir, "projects", encodeProjectPath(projectRoot));
    mkdirSync(sessionsDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true });
    rmSync(claudeDir, { recursive: true, force: true });
  });

  function connector(opts: { maxSessions?: number; maxTokensPerSession?: number } = {}) {
    return createClaudeCodeConnector({ claudeDir, ...opts });
  }

  async function snapshot(c = connector()) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return c.snapshot({ config, budget: new TokenBudget(50_000) });
  }

  it("encodes project paths the way Claude Code does", () => {
    expect(encodeProjectPath("/Users/me/projects/sampleapp")).toBe("-Users-me-projects-sampleapp");
    expect(encodeProjectPath("/a/b.c_d")).toBe("-a-b-c-d");
  });

  it("is disabled when the project has no session directory", () => {
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(createClaudeCodeConnector({ claudeDir: mkdtempSync(path.join(os.tmpdir(), "cb-empty-")) }).isEnabled(config)).toBe(false);
    expect(connector().isEnabled(config)).toBe(true);
  });

  it("parses user/assistant turns and skips non-message and sidechain lines", async () => {
    writeFileSync(
      path.join(sessionsDir, "session-1.jsonl"),
      line({ type: "last-prompt", leafUuid: "x" }) +
        line({ type: "mode", mode: "normal" }) +
        userTurn("How do I deploy?", "2026-07-09T10:00:00.000Z") +
        line({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "sidechain noise" }] } }) +
        "this line is not json\n" +
        assistantTurn("Use the deploy script.", "2026-07-09T10:01:00.000Z")
    );
    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions![0]!;
    expect(session.source).toBe("claude-code");
    expect(session.sessionId).toBe("session-1");
    expect(session.turnCount).toBe(2);
    expect(session.startedAt).toBe("2026-07-09T10:00:00.000Z");
    expect(session.lastActiveAt).toBe("2026-07-09T10:01:00.000Z");
    expect(session.digest).toContain("user: How do I deploy?");
    expect(session.digest).toContain("assistant: Use the deploy script.");
    expect(session.digest).not.toContain("sidechain noise");
  });

  it("takes only the newest maxSessions files", async () => {
    for (let i = 0; i < 4; i += 1) {
      const filePath = path.join(sessionsDir, `session-${i}.jsonl`);
      writeFileSync(filePath, userTurn(`message ${i}`, "2026-07-09T10:00:00.000Z"));
      const when = new Date(2026, 6, 1 + i);
      utimesSync(filePath, when, when);
    }
    const result = await snapshot(connector({ maxSessions: 3 }));
    const ids = result.sessions!.map((s) => s.sessionId);
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain("session-0");
  });

  it("redacts secrets and caps the digest tokens, preferring recent turns", async () => {
    let content = "";
    for (let i = 0; i < 50; i += 1) {
      content += userTurn(`turn ${i} ${"filler ".repeat(200)}`, "2026-07-09T10:00:00.000Z");
    }
    content += userTurn("newest secret ghp_abcdefghijklmnopqrstuvwxyz0123456789", "2026-07-09T11:00:00.000Z");
    writeFileSync(path.join(sessionsDir, "big.jsonl"), content);

    const result = await snapshot(connector({ maxTokensPerSession: 1_000 }));
    const session = result.sessions![0]!;
    expect(session.digest).toContain("newest");
    expect(session.digest).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(session.digest.length / 4).toBeLessThanOrEqual(1_100);
    expect(session.digest).not.toContain("turn 0 ");
  });

  it("ignores empty or unparseable session files", async () => {
    writeFileSync(path.join(sessionsDir, "empty.jsonl"), "");
    writeFileSync(path.join(sessionsDir, "junk.jsonl"), "not json at all\n{{{\n");
    writeFileSync(path.join(sessionsDir, "good.jsonl"), userTurn("hello", "2026-07-09T10:00:00.000Z"));
    const result = await snapshot();
    expect(result.sessions!.map((s) => s.sessionId)).toEqual(["good"]);
  });

  it("leaves out sessions of another project whose folder gets the same name", async () => {
    // Claude Code turns both /x/my-app and /x/my.app into -x-my-app.
    const time = "2026-07-09T10:00:00.000Z";
    writeFileSync(path.join(sessionsDir, "twin.jsonl"), userTurn("the velvet plan", time, projectRoot.replace("cb-cc-root", "cb.cc.root")));
    writeFileSync(path.join(sessionsDir, "unknown.jsonl"), line({ type: "user", timestamp: time, message: { role: "user", content: "the velvet plan" } }));
    writeFileSync(path.join(sessionsDir, "mine.jsonl"), userTurn("started below the root", time, path.join(projectRoot, "packages")));
    const { sessions } = await snapshot();
    expect(sessions?.map(({ sessionId }) => sessionId)).toEqual(["mine"]);
  });

  it("looks past newer sessions of the other project to find its own", async () => {
    const time = "2026-07-09T10:00:00.000Z";
    const mine = path.join(sessionsDir, "mine.jsonl");
    writeFileSync(mine, userTurn("mine", time));
    utimesSync(mine, new Date(0), new Date(0));
    for (const name of ["a", "b", "c"]) writeFileSync(path.join(sessionsDir, `${name}.jsonl`), userTurn("theirs", time, "/elsewhere"));
    expect((await snapshot()).sessions?.map(({ sessionId }) => sessionId)).toEqual(["mine"]);
  });
});
