import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectClient, findClient, resolveLaunch } from "../src/connect.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
describe.skipIf(!existsSync(cli))("first run", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "ctx-first-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function run(...args: string[]) {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd: home, encoding: "utf8", timeout: 10_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: home },
    });
  }

  it("resumes a real sample through two MCP clients without loading user config or creating a store", () => {
    writeFileSync(path.join(home, ".ctxfile.json"), "invalid config");
    const result = run("demo");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("claude-code");
    expect(result.stdout).toContain("Codex");
    expect(result.stdout).toContain("idempotency key");
    expect(result.stdout).toContain("timeout");
    expect(result.stdout).toContain("ctxfile@latest connect");
    expect(readdirSync(home)).toEqual([".ctxfile.json"]);
    expect(run("demo", "--root", ".").status).toBe(1);
  });

  it("previews only the new entry, never other servers or instructions implying success", () => {
    const file = path.join(home, ".cursor", "mcp.json");
    mkdirSync(path.dirname(file));
    const before = JSON.stringify({ mcpServers: { private: { env: { token: "unrelated-secret" } } } });
    writeFileSync(file, before);
    const result = run("connect", "cursor", "--dry-run");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"ctxfile"');
    expect(result.stdout).not.toContain("unrelated-secret");
    expect(result.stdout).not.toContain("Restart");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(file + ".ctxfile-backup")).toBe(false);
  });

  it("suggests both halves of the handoff only after registration", () => {
    const result = run("connect", "cursor", "--project");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("save_session");
    expect(result.stdout).toContain("continue_thread");
    expect(run("connect", "--print", "cursor").stdout).not.toContain("save_session");
  });

  it("reports partial setup without suggesting that the second client is ready", () => {
    writeFileSync(path.join(home, "opencode.json"), "// manual config");
    const result = run("connect", "cursor", "opencode", "--project");
    expect(result.stdout).toContain("by hand");
    expect(result.stdout).not.toContain("continue_thread");
    expect(result.stdout).toContain("Finish");
  });

  it.skipIf(process.platform === "win32")("keeps backups private and never follows a backup symlink", () => {
    const file = path.join(home, ".cursor", "mcp.json");
    const unrelated = path.join(home, "unrelated");
    mkdirSync(path.dirname(file));
    writeFileSync(file, "{}");
    writeFileSync(unrelated, "unchanged");
    symlinkSync(unrelated, file + ".ctxfile-backup");
    expect(run("connect", "cursor").status).toBe(0);
    expect(readFileSync(unrelated, "utf8")).toBe("unchanged");
    expect(readFileSync(file + ".ctxfile-backup", "utf8")).toBe("{}");
    expect(statSync(file + ".ctxfile-backup").mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("leaves linked client settings untouched", () => {
    const file = path.join(home, ".cursor", "mcp.json");
    mkdirSync(path.dirname(file));
    const target = path.join(home, "target");
    writeFileSync(target, "{}");
    symlinkSync(target, file);
    const result = run("connect", "cursor", "--project");
    expect(result.stdout).toContain("left untouched");
    expect(existsSync(file + ".ctxfile-backup")).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("{}");
  });

  it("does not relay arbitrary CLI stderr into the setup output", () => {
    const result = connectClient(findClient("codex")!, {
      root: home, home, platform: process.platform, appData: null, launch: resolveLaunch(cli, process.execPath, process.platform),
    }, { run: () => ({ missing: false, status: 1, stdout: "", stderr: "sensitive error details" }) });
    expect(result.action).toBe("failed");
    expect(result.detail).not.toContain("sensitive error details");
    expect(result.detail).toContain("codex");
  });
});
