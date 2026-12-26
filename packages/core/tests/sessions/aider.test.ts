import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, TokenBudget } from "../../src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAiderConnector, parseAiderHistory } from "../../src/connectors/sessions/aider.js";

const HISTORY = `# aider chat started at 2026-07-09 09:55:13
> /usr/local/bin/aider src/main.rs

#### Create a Config struct with env overrides
#### and sensible defaults

Here is the Config struct:

\`\`\`rust
struct Config { port: u16 }
\`\`\`

> Tokens: 3,052 sent, 502 received. Cost: $0.02 message.
> Applied edit to src/config.rs

# aider chat started at 2026-07-10 14:20:00
> /usr/local/bin/aider

#### Fix the flaky retry test

The test races the timer; pinning the clock fixes it.

> Applied edit to tests/retry.rs
`;

describe("parseAiderHistory", () => {
  it("splits sessions on headers and classifies user/assistant/tool lines", () => {
    const sessions = parseAiderHistory(HISTORY);
    expect(sessions).toHaveLength(2);

    const first = sessions[0]!;
    expect(first.startedAt).toBe(new Date("2026-07-09T09:55:13").toISOString());
    expect(first.turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(first.turns[0]?.text).toBe("Create a Config struct with env overrides\nand sensible defaults");
    expect(first.turns[1]?.text).toContain("struct Config");
    expect(first.turns[1]?.text).not.toContain("Tokens:");
    expect(first.turns[1]?.text).not.toContain("Applied edit");

    const second = sessions[1]!;
    expect(second.turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(second.turns[1]?.text).toContain("pinning the clock");
  });

  it("reads a file with Windows line endings the same way", () => {
    expect(parseAiderHistory(HISTORY.replaceAll("\n", "\r\n"))).toEqual(parseAiderHistory(HISTORY));
  });

  it("returns nothing for content before any session header", () => {
    expect(parseAiderHistory("#### stray line\nprose\n")).toEqual([]);
  });
});

describe("aider session connector", () => {
  let projectRoot: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(os.tmpdir(), "cb-aider-"));
  });

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true });
  });

  async function snapshot(maxSessions = 3) {
    const config = loadConfig({ root: projectRoot, env: {} });
    return createAiderConnector({ maxSessions }).snapshot({ config, budget: new TokenBudget(50_000) });
  }

  it("is enabled only when .aider.chat.history.md exists in the root", () => {
    const connector = createAiderConnector();
    const config = loadConfig({ root: projectRoot, env: {} });
    expect(connector.isEnabled(config)).toBe(false);
    writeFileSync(path.join(projectRoot, ".aider.chat.history.md"), HISTORY);
    expect(connector.isEnabled(config)).toBe(true);
  });

  it("digests the newest sessions first, capped at maxSessions", async () => {
    writeFileSync(path.join(projectRoot, ".aider.chat.history.md"), HISTORY);
    const result = await snapshot(1);
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions?.[0];
    expect(session?.source).toBe("aider");
    expect(session?.startedAt).toBe(new Date("2026-07-10T14:20:00").toISOString());
    expect(session?.lastActiveAt).not.toBeNull();
    expect(session?.digest).toContain("flaky retry test");
    expect(session?.digest).not.toContain("Config struct");
  });

  it("redacts secrets that leaked into the chat history", async () => {
    writeFileSync(
      path.join(projectRoot, ".aider.chat.history.md"),
      `# aider chat started at 2026-07-10 15:00:00\n\n#### use key sk-ABCDEFGHIJKLMNOP1234 please\n\nDone.\n`
    );
    const result = await snapshot();
    expect(result.sessions?.[0]?.digest).toContain("[REDACTED:api-key]");
    expect(result.sessions?.[0]?.digest).not.toContain("sk-ABCDEFGHIJKLMNOP1234");
  });

  it("follows no link out of the project", async () => {
    const elsewhere = mkdtempSync(path.join(os.tmpdir(), "cb-aider-other-"));
    try {
      writeFileSync(path.join(elsewhere, "history.md"), HISTORY);
      symlinkSync(path.join(elsewhere, "history.md"), path.join(projectRoot, ".aider.chat.history.md"));
      expect(createAiderConnector().isEnabled(loadConfig({ root: projectRoot, env: {} }))).toBe(false);
      expect((await snapshot()).sessions).toEqual([]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("follows no link inside the project either, because it may lead to a file that is never read", async () => {
    writeFileSync(path.join(projectRoot, ".env.local"), HISTORY);
    symlinkSync(path.join(projectRoot, ".env.local"), path.join(projectRoot, ".aider.chat.history.md"));
    expect(createAiderConnector().isEnabled(loadConfig({ root: projectRoot, env: {} }))).toBe(false);
    expect((await snapshot()).sessions).toEqual([]);
  });

  it("takes a folder of that name for no history", async () => {
    mkdirSync(path.join(projectRoot, ".aider.chat.history.md"));
    expect(createAiderConnector().isEnabled(loadConfig({ root: projectRoot, env: {} }))).toBe(false);
    expect((await snapshot()).sessions).toEqual([]);
  });

  it("returns no sessions for an empty or headerless file", async () => {
    writeFileSync(path.join(projectRoot, ".aider.chat.history.md"), "just some prose\n");
    const result = await snapshot();
    expect(result.sessions).toEqual([]);
  });
});
