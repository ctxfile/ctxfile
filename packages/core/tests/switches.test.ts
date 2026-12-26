import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBehaviorState } from "../src/behavior.js";
import { runTasks } from "../src/cli-tasks.js";
import { loadConfig, type ResolvedConfig } from "../src/config.js";
import { allowSettings, settingsRequest } from "../src/permissions.js";
import { createServer } from "../src/server.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { writeTasksSwitch } from "../src/storage/task-store.js";
import { captureStop, forgetConsent, pauseCapture, resumeCapture, setConsent, tasksOff } from "../src/switches.js";

// `ctxfile pause` and `ctxfile tasks off` stop every project, whichever data
// folder it uses and whatever the environment says.
describe("the switches that stop agents", () => {
  const usual = path.join(os.homedir(), ".ctxfile"); // a folder of this test run, see home.setup.ts
  let dir: string;
  let plain: ResolvedConfig;
  let moved: ResolvedConfig;

  /** A project; with a data folder of its own, the user said yes to it. */
  function project(name: string, settings: { cacheDir?: string } = {}): ResolvedConfig {
    const root = path.join(dir, name);
    mkdirSync(root);
    writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify(settings));
    const config = loadConfig({ root, env: {} });
    const request = settingsRequest(config);
    if (request === null) return config;
    allowSettings(config, request.hash);
    return loadConfig({ root, env: {} });
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-switch-"));
    rmSync(usual, { recursive: true, force: true });
    plain = project("plain");
    moved = project("moved", { cacheDir: path.join(dir, "store") });
    expect(moved.cacheDir).not.toBe(plain.cacheDir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(usual, { recursive: true, force: true });
  });

  async function call(config: ResolvedConfig, tool: string, args: Record<string, unknown>): Promise<string> {
    const ingest = new IngestStore(":memory:");
    const server = createServer(config, { cache: null, ingest, connectors: [], summarizer: null });
    const client = new Client({ name: "agent", version: "0.0.0" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(far);
      await client.connect(near);
      return JSON.stringify(await client.callTool({ name: tool, arguments: args }));
    } finally {
      await Promise.all([client.close(), server.close()]);
      ingest.close();
    }
  }
  const autoSave = (config: ResolvedConfig) => call(config, "save_session", { summary: "Done.", trigger: "auto" });

  it.each(["plain", "moved"])("holds 'tasks off' from the %s project everywhere, until it is turned on again", async (from) => {
    const root = path.join(dir, from);
    const other = from === "plain" ? moved : plain;
    expect(await call(other, "list_tasks", {})).not.toContain("tasks on");
    await runTasks(["off", "--root", root]);
    for (const config of [plain, moved]) expect(await call(config, "list_tasks", {})).toContain("tasks on");
    await runTasks(["on", "--root", root], { confirm: () => Promise.resolve(true) });
    for (const config of [plain, moved]) expect(tasksOff(config)).toBe(false);
  });

  it.each(["plain", "moved"])("holds a pause from the %s project everywhere, until it is resumed", async (from) => {
    for (const config of [plain, moved]) setConsent(config, true, "2026-01-01T00:00:00.000Z");
    pauseCapture(from === "plain" ? plain : moved, "2026-01-02T00:00:00.000Z");
    for (const config of [plain, moved]) expect(await autoSave(config)).toContain("paused");
    resumeCapture(from === "plain" ? plain : moved);
    for (const config of [plain, moved]) expect(await autoSave(config)).toContain('"stored":true');
  });

  it("still heeds what an older version wrote beside the project's data", () => {
    mkdirSync(moved.cacheDir, { recursive: true });
    writeTasksSwitch(moved.cacheDir, { off: true });
    writeBehaviorState(moved.cacheDir, { autoCapture: true, paused: true });
    expect(tasksOff(moved)).toBe(true);
    expect(captureStop(moved)).toContain("paused");
    resumeCapture(moved);
    expect(captureStop(moved)).toBeNull();
  });

  it("keeps a pause when one project gives or takes back its consent to automatic saves", () => {
    for (const config of [plain, moved]) setConsent(config, true, "2026-01-01T00:00:00.000Z");
    pauseCapture(moved, "2026-01-02T00:00:00.000Z");
    expect(forgetConsent(plain)).toBe(true);
    expect(captureStop(moved)).toContain("paused");
    setConsent(plain, false, "2026-01-03T00:00:00.000Z");
    expect(captureStop(moved)).toContain("paused");
    expect(forgetConsent(plain)).toBe(false);
    setConsent(plain, true, "2026-01-04T00:00:00.000Z"); // `ctxfile init` with a yes turns it on again
    expect(captureStop(plain)).toBeNull();
  });

  it("asks each data folder for its own consent", () => {
    setConsent(plain, true, "2026-01-01T00:00:00.000Z");
    expect(captureStop(plain)).toBeNull();
    expect(captureStop(moved)).toContain("disabled");
    expect(forgetConsent(moved)).toBe(false);
    expect(forgetConsent(plain)).toBe(true);
    expect(captureStop(plain)).toContain("disabled");
  });
});
