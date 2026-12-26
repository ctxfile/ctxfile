import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRuntime, type Runtime } from "../src/runtime.js";
import { setSessionSources } from "../src/permissions.js";
import { closeRuntime } from "./support/runtime.js";

const AIDER = "# aider chat started at 2026-01-01 10:00:00\n\n#### the velvet plan\n\nhello\n";
const ROLLOUT = `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "the velvet plan" }] } })}\n`;

describe("chats of other tools that lie in a project or its notes", () => {
  let home: string;
  let root: string;
  const runtimes: Runtime[] = [];

  beforeEach(() => {
    home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "cb-chats-home-")));
    root = path.join(home, "work", "app");
    mkdirSync(root, { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    runtimes.splice(0).forEach(closeRuntime);
    rmSync(home, { recursive: true, force: true });
  });

  function put(file: string, content: string): void {
    const target = path.resolve(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  /** A snapshot of `dir`, whose Markdown files are notes as well. */
  async function snapshot({ dir = root, sessions }: { dir?: string; sessions?: boolean } = {}) {
    writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ vaults: [{ path: "." }] }));
    const config = loadConfig({ root: dir, env: {}, homedir: home });
    const runtime = createRuntime(config, { homedir: home, cache: null, summarizer: null, ...(sessions === undefined ? {} : { sessions }) });
    runtimes.push(runtime);
    return runtime.service.getContext();
  }

  it("stay out of the notes until the user allows the tool, and always over HTTP", async () => {
    put(".aider.chat.history.md", AIDER);
    put("notes.md", "a note");
    const before = await snapshot();
    expect(JSON.stringify(before)).not.toContain("velvet plan");
    expect(before.notes?.map((note) => note.path)).toEqual(["notes.md"]);
    setSessionSources(root, ["aider"], home);
    const after = await snapshot();
    expect(after.sessions?.[0]?.digest).toContain("velvet plan");
    expect(JSON.stringify([after.notes, after.keyFiles])).not.toContain("velvet plan");
    expect(JSON.stringify(await snapshot({ sessions: false }))).not.toContain("velvet plan");
  });

  it("are not shown as the first line of a linked note", async () => {
    put("notes.md", "see [[.aider.chat.history]] and [[kept]]");
    put(".aider.chat.history.md", `the velvet plan\n${AIDER}`);
    put("kept.md", `kept ${"word ".repeat(200)}`);
    const { notes } = await snapshot();
    expect(notes?.map((note) => note.path).sort()).toEqual(["kept.md", "notes.md"]);
    expect(JSON.stringify(notes)).not.toContain("velvet plan");
  });

  it("are known by their beginning when Aider was told to keep them elsewhere", async () => {
    put("docs/log.md", `\n${AIDER}`);
    put("docs/about.md", "Aider starts its history with:\n\n# aider chat started at");
    const { keyFiles, notes } = await snapshot();
    expect(keyFiles.map((file) => file.path)).toEqual([".ctxfile.json", "docs/about.md"].sort());
    expect(notes?.map((note) => note.path)).toEqual(["docs/about.md"]);
  });

  it("stay out wherever a tool's usual folder is in the project", async () => {
    put(".codex/sessions/2026/07/10/log.jsonl", ROLLOUT);
    put(".codex/history.jsonl", ROLLOUT);
    put("backup/rollout-2026-07-10T09-00-00-aaa.jsonl", ROLLOUT);
    put("nested/.Claude/projects/x/s.jsonl", ROLLOUT);
    put(".gemini/tmp/x/chats/s.json", ROLLOUT);
    put(".cursor/projects/x/agent-transcripts/s.jsonl", ROLLOUT);
    put(".openclaw/agents/main/sessions/s.jsonl", ROLLOUT);
    put(".claude/agents/reviewer.md", "a helper of this project");
    put(".cursor/rules/style.md", "a rule of this project");
    put("data/rollout-1.jsonl", '{"reward":1}\n');
    const { keyFiles } = await snapshot();
    expect(keyFiles.map((file) => file.path).sort()).toEqual([".claude/agents/reviewer.md", ".ctxfile.json", ".cursor/rules/style.md", "data/rollout-1.jsonl"]);
  });

  it.each([
    ["CODEX_HOME", "sessions/2026/07/10/log.jsonl"],
    ["CLAUDE_CONFIG_DIR", "projects/x/s.jsonl"],
    ["OPENCLAW_STATE_DIR", "agents/main/sessions/s.jsonl"],
    ["HERMES_HOME", "logs/chat.txt"],
  ])("stay out where %s puts them in the project", async (name, file) => {
    vi.stubEnv(name, path.join(root, "tool-data"));
    put(`tool-data/${file}`, ROLLOUT);
    put("tool-data/notes.md", "the velvet plan");
    put("kept.md", "kept");
    const context = await snapshot();
    expect(JSON.stringify(context)).not.toContain("velvet plan");
    expect(context.notes?.map((note) => note.path)).toEqual(["kept.md"]);
  });

  it("are the only thing left out when the project is a tool's own folder", async () => {
    const codex = path.join(home, "codex-settings");
    vi.stubEnv("CODEX_HOME", codex);
    put(path.join(codex, "sessions/2026/log.jsonl"), ROLLOUT);
    put(path.join(codex, "AGENTS.md"), "how to work");
    put(path.join(codex, "projects/list.md"), "not Codex's word for chats");
    const { keyFiles } = await snapshot({ dir: codex });
    expect(keyFiles.map((file) => file.path).sort()).toEqual([".ctxfile.json", "AGENTS.md", "projects/list.md"]);
    const inside = path.join(codex, "sessions", "2026");
    expect((await snapshot({ dir: inside })).keyFiles).toEqual([]);
  });
});
