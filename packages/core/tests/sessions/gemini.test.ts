import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGeminiConnector } from "../../src/connectors/sessions/gemini.js";

describe("gemini session connector", () => {
  let projectRoot: string;
  let geminiHome: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-gem-root-"));
    geminiHome = mkdtempSync(path.join(os.tmpdir(), "cb-gem-home-"));
  });

  afterEach(() => {
    for (const dir of [projectRoot, geminiHome]) rmSync(dir, { recursive: true, force: true });
  });

  function chatsDir(projectDirName: string): string {
    const dir = path.join(geminiHome, "tmp", projectDirName, "chats");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  let count = 0;
  function message(type: string, text: string, { id = `m${(count += 1)}`, timestamp = "2026-07-10T10:00:00.000Z" } = {}): string {
    return JSON.stringify({ id, type, content: [{ text }], timestamp });
  }

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createGeminiConnector({ geminiHome, maxSessions }).snapshot({
      config,
      budget: new TokenBudget(50_000),
    });
  }

  it("is enabled only when ~/.gemini/tmp exists", () => {
    const connector = createGeminiConnector({ geminiHome });
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    mkdirSync(path.join(geminiHome, "tmp"), { recursive: true });
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("parses jsonl sessions matched via metadata directories, skipping control records", async () => {
    const dir = chatsDir("registry-short-id");
    const lines = [
      JSON.stringify({ sessionId: "sess-1", projectHash: "unrelated", directories: [projectRoot] }),
      JSON.stringify({ $set: { lastUpdated: "2026-07-10T10:05:00.000Z" } }),
      message("user", "explain the cache layer"),
      message("gemini", "The cache invalidates on config fingerprint change."),
      "{corrupt json",
    ].join("\n");
    writeFileSync(path.join(dir, "session-2026-07-10T10-00-sess1.jsonl"), lines);

    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions?.[0];
    expect(session?.source).toBe("gemini-cli");
    expect(session?.sessionId).toBe("sess-1");
    expect(session?.turnCount).toBe(2);
    expect(session?.digest).toContain("config fingerprint");
    expect(session?.startedAt).toBe("2026-07-10T10:00:00.000Z");
  });

  it("leaves out what the user rewound, and shows an updated message once", async () => {
    const lines = [
      JSON.stringify({ sessionId: "sess-1", directories: [projectRoot] }),
      message("user", "keep this", { id: "a" }),
      message("gemini", "half an ans", { id: "b" }),
      message("gemini", "half an answer, now whole", { id: "b" }),
      message("user", "the velvet plan", { id: "c" }),
      message("gemini", "velvet it is", { id: "d" }),
      JSON.stringify({ $rewindTo: "c" }),
      message("user", "the plain plan", { id: "e" }),
      message("user", "taken out", { id: "f" }),
      JSON.stringify({ $patch: { removeIds: ["f"], updates: [{ id: "e", content: [{ text: "the plainer plan" }] }] } }),
    ];
    writeFileSync(path.join(chatsDir("proj"), "session.jsonl"), lines.join("\n"));
    const session = (await snapshot()).sessions?.[0];
    expect(session?.digest.split("\n---\n")).toEqual(["user: keep this", "assistant: half an answer, now whole", "user: the plainer plan"]);
    expect(session?.turnCount).toBe(3);
  });

  it("shows nothing from before a rewind it can't follow", async () => {
    const lines = [
      JSON.stringify({ sessionId: "sess-1", directories: [projectRoot] }),
      message("user", "the velvet plan"),
      JSON.stringify({ $rewindTo: "unknown" }),
      message("user", "the plain plan"),
    ];
    writeFileSync(path.join(chatsDir("proj"), "session.jsonl"), lines.join("\n"));
    expect((await snapshot()).sessions?.[0]?.digest).toBe("user: the plain plan");
  });

  it("matches legacy sha256(root) project dirs and parses legacy monolithic .json", async () => {
    const legacyDirName = createHash("sha256").update(projectRoot).digest("hex");
    const dir = chatsDir(legacyDirName);
    writeFileSync(
      path.join(dir, "session-legacy.json"),
      JSON.stringify({
        sessionId: "legacy-1",
        startTime: "2026-07-01T09:00:00.000Z",
        messages: [
          { type: "user", content: [{ text: "old question" }], timestamp: "2026-07-01T09:00:01.000Z" },
          { type: "gemini", content: [{ text: "old answer" }], timestamp: "2026-07-01T09:00:02.000Z" },
        ],
      })
    );

    const result = await snapshot();
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions?.[0]?.sessionId).toBe("legacy-1");
    expect(result.sessions?.[0]?.digest).toContain("old answer");
  });

  it("ignores other projects' sessions and subagent subdirectories", async () => {
    const dir = chatsDir("some-project");
    writeFileSync(
      path.join(dir, "other.jsonl"),
      [
        JSON.stringify({ sessionId: "other", directories: ["/an/unrelated/root"] }),
        message("user", "not ours"),
      ].join("\n")
    );
    const subDir = path.join(dir, "parent-session-id");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      path.join(subDir, "sub.jsonl"),
      [JSON.stringify({ sessionId: "sub", directories: [projectRoot] }), message("user", "sidechain")].join("\n")
    );

    const result = await snapshot();
    expect(result.sessions).toEqual([]);
  });

  it("caps at maxSessions by file recency", async () => {
    const dir = chatsDir("proj");
    for (const [name, when] of [
      ["a.jsonl", 1_000],
      ["b.jsonl", 3_000],
      ["c.jsonl", 2_000],
    ] as const) {
      const filePath = path.join(dir, name);
      writeFileSync(
        filePath,
        [
          JSON.stringify({ sessionId: name.replace(".jsonl", ""), directories: [projectRoot] }),
          message("user", `question in ${name}`),
        ].join("\n")
      );
      utimesSync(filePath, when, when);
    }
    const result = await snapshot(2);
    expect(result.sessions?.map((s) => s.sessionId)).toEqual(["b", "c"]);
  });
});
