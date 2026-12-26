import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createSessionConnectors } from "../src/connectors/sessions/index.js";
import { TokenBudget } from "../src/engine/tokens.js";
import { setSessionSources } from "../src/permissions.js";
import { isolateEnvironment, REAL_PLACES } from "./support/environment.js";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

describe("the environment tests run in", () => {
  let mine: string;
  let root: string;

  beforeEach(() => {
    mine = mkdtempSync(path.join(os.tmpdir(), "cb-real-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-env-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(mine, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it("has nothing in it that leads to real data, accounts or services", () => {
    expect(REAL_PLACES.filter((name) => process.env[name] !== undefined)).toEqual([]);
    expect(os.homedir()).toContain("cb-home-");
  });

  it("knows every variable the sources read for that", () => {
    const code = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(path.join(SRC, name), "utf8"))
      .join("\n");
    const named = [...code.matchAll(/\benv(?:\.([A-Z][A-Z0-9_]+)\b|\["([A-Z][A-Z0-9_]+)"\]|\[[^\]]*"([A-Z][A-Z0-9_]+)"\])/g)].map((found) => found[1] ?? found[2] ?? found[3]!);
    expect(named).toEqual(expect.arrayContaining(["CODEX_HOME", "NOTION_TOKEN", "ANTHROPIC_API_KEY"]));
    expect(named.filter((name) => name !== "PATH" && !REAL_PLACES.includes(name))).toEqual([]);
  });

  it("keeps the chats of whoever runs the tests out of them", async () => {
    const day = path.join(mine, "sessions", "2026", "07", "10");
    mkdirSync(day, { recursive: true });
    const records = [
      { timestamp: "2026-07-10T09:00:00Z", type: "session_meta", payload: { session_id: "u-1", id: "u-1", timestamp: "2026-07-10T09:00:00Z", cwd: root, source: "cli" } },
      { timestamp: "2026-07-10T09:01:00Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "a real chat" }] } },
    ];
    writeFileSync(path.join(day, "rollout-2026-07-10T09-00-00-u-1.jsonl"), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    vi.stubEnv("CODEX_HOME", mine);
    vi.stubEnv("HOME", os.homedir());
    vi.stubEnv("USERPROFILE", os.homedir());
    const chats = async () => {
      const config = loadConfig({ root, env: {} });
      setSessionSources(root, ["codex"]);
      const codex = createSessionConnectors().find(({ name }) => name.startsWith("codex"))!;
      return JSON.stringify(await codex.snapshot({ config, budget: new TokenBudget(5_000) }));
    };
    expect(await chats()).toContain("a real chat"); // what the variable does
    isolateEnvironment(process.env, os.homedir());
    expect(await chats()).not.toContain("a real chat");
  });
});
