import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runExport, type ExportArgs } from "../src/cli-export.js";
import { loadConfig } from "../src/config.js";
import { setSessionSources } from "../src/permissions.js";
import { IngestStore } from "../src/storage/ingest-store.js";
import { UserError } from "../src/user-error.js";

const nothingMore = { key_decisions: [], files_touched: [], open_items: [] };

describe("ctxfile export", () => {
  let home: string;
  let root: string;
  let said: string[];
  let printed: string[];
  const output = (name: string) => path.join(root, ".ctxfile", name);

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-export-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-export-"));
    writeFileSync(path.join(root, "PLAN.md"), "Ship it.");
    said = [];
    printed = [];
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  const settings = (value: object) => writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify(value));
  const run = (args: ExportArgs = {}) =>
    runExport({ root, ...args }, { homedir: home, say: (text) => void said.push(text), print: (text) => void printed.push(text) });

  /** Sessions agents saved: one in an open thread, one in a private one. */
  function saveSessions(): void {
    const { cacheDir } = loadConfig({ root, env: {}, homedir: home });
    const store = new IngestStore(path.join(cacheDir, "ingest.db"));
    try {
      for (const [thread, summary] of [["Launch", "the open words"], ["Secret", "the velvet words"]] as const) {
        store.ingest(root, {
          ctxfile_ingest_schema: "1",
          source: { harness: "codex" },
          session: { session_id: `id-${thread}`, thread, summary, ...nothingMore },
        });
      }
      store.setThreadPrivate(root, store.listThreads(root).find(({ title }) => title === "Secret")!.id, true);
    } finally {
      store.close();
    }
  }

  it("writes the two files, and nothing personal by default", async () => {
    saveSessions();
    await run();
    expect(readdirSync(path.join(root, ".ctxfile")).sort()).toEqual(["context.json", "context.md"]);
    expect(readFileSync(output("context.md"), "utf8")).toContain("Ship it.");
    expect(readFileSync(output("context.json"), "utf8")).not.toContain("words");
    await run(); // replaces its own files
    expect(readdirSync(path.join(root, ".ctxfile")).sort()).toEqual(["context.json", "context.md"]);
  });

  it("leaves no database open, also when it can't write", async () => {
    // SQLite takes its extra files away when the last one closes a database.
    const open = () => readdirSync(path.join(home, ".ctxfile")).filter((name) => /-(wal|shm)$/.test(name));
    await run({ stdout: true });
    expect(open()).toEqual([]);
    writeFileSync(path.join(root, ".ctxfile"), "no folder");
    await expect(run()).rejects.toThrow();
    expect(open()).toEqual([]);
  });

  it.each([
    [{ profile: "custom", include: ["plan", "sessions"] }, "chats and saved sessions", "custom"],
    [{ profile: "custom", include: ["sessionSummary"] }, "chats and saved sessions", "custom"],
    [{ profile: "custom", include: ["notes"] }, "notes", "custom"],
    [{ profile: "custom", include: ["noteContent"] }, "notes", "custom"],
    [{ profile: "custom", include: ["notionPages"] }, "Notion pages", "custom"],
    [{ profile: "full" }, "chats and saved sessions, notes, Notion pages", "full"],
  ])("lets a project's settings %j put nothing personal into the export without the user saying so", async (value, named, profile) => {
    saveSessions();
    settings({ export: value });
    for (const args of [{}, { stdout: true }]) {
      const refused = await run(args).then(() => null, (error: unknown) => error);
      expect(refused).toBeInstanceOf(UserError);
      expect((refused as Error).message).toContain(named);
      expect((refused as Error).message).toContain(`ctxfile export --profile ${profile}`);
    }
    expect(existsSync(output("context.json"))).toBe(false);
    expect(printed).toEqual([]);
  });

  it("follows the settings when they name nothing personal", async () => {
    settings({ export: { profile: "custom", include: ["plan"] } });
    await run();
    expect(JSON.parse(readFileSync(output("context.json"), "utf8"))).toMatchObject({ profile: "custom", sections: ["plan"] });
    expect(said.join("\n")).not.toContain("WARNING");
  });

  it("writes personal content when the user names the profile, and says what is in it", async () => {
    saveSessions();
    settings({ export: { profile: "custom", include: ["sessions", "notes"] } });
    await run({ profile: "custom" });
    expect(readFileSync(output("context.json"), "utf8")).toContain("the open words");
    const warning = said.join("\n");
    expect(warning).toContain("WARNING");
    expect(warning).toContain("chats and saved sessions, notes");
    expect(warning).toContain(".gitignore");
  });

  it("never holds a private thread, whichever way it would get in", async () => {
    saveSessions();
    // The same private chat, read from the tool's own files.
    writeFileSync(path.join(root, ".aider.chat.history.md"), "# aider chat started at 2026-01-01 10:00:00\n\n#### an open question\n\nan open answer\n");
    setSessionSources(root, ["aider"], home);
    await run({ profile: "full", stdout: true });
    const [text] = printed;
    expect(text).toContain("an open question");
    expect(text).toContain("the open words");
    expect(text).not.toContain("velvet");
    const { context } = JSON.parse(text!) as { context: { sessions: { source: string; sessionId: string }[] } };
    const { sessionId } = context.sessions.find(({ source }) => source === "aider")!;

    const store = new IngestStore(path.join(home, ".ctxfile", "ingest.db"));
    store.ingest(root, { ctxfile_ingest_schema: "1", source: { harness: "aider" }, session: { session_id: sessionId, thread: "Secret", summary: "the velvet words", ...nothingMore } });
    store.close();
    printed.length = 0;
    await run({ profile: "full", stdout: true });
    expect(printed[0]).not.toContain("an open question");
    expect(said.join("\n")).toMatch(/2 sessions of private threads/);
  });

  it.skipIf(process.platform === "win32").each([".ctxfile", ".ctxfile/context.json", ".ctxfile/context.md"])("writes nothing when %s is a link", async (name) => {
    const target = path.join(home, "mine");
    if (name === ".ctxfile") mkdirSync(target);
    else {
      mkdirSync(path.join(root, ".ctxfile"));
      writeFileSync(target, "my own file");
    }
    symlinkSync(target, path.join(root, name));
    await expect(run()).rejects.toThrow(UserError);
    if (name === ".ctxfile") expect(readdirSync(target)).toEqual([]);
    else {
      expect(readFileSync(target, "utf8")).toBe("my own file");
      expect(readdirSync(path.join(root, ".ctxfile"))).toEqual([path.basename(name)]);
    }
  });
});
