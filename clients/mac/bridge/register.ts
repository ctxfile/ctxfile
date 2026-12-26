import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { execute, locate, type Client } from "./clients.js";
import { sharedRoot } from "./unified.js";

type Outcome = "connected" | "existing" | "review";
const config = z.object({ mcpServers: z.record(z.string(), z.unknown()).optional() }).passthrough();

function merge(file: string, args: string[]): Outcome {
  const original = lstatSync(file, { throwIfNoEntry: false });
  if (original && (!original.isFile() || original.size > 4_000_000 || original.uid !== process.getuid?.()))
    return "review";
  const before = original ? readFileSync(file, "utf8") : "{}";
  const settings = config.parse(JSON.parse(before));
  settings.mcpServers ??= {};
  if (Object.hasOwn(settings.mcpServers, "ctxfile")) return "existing";
  settings.mcpServers.ctxfile = { command: process.execPath, args };
  const next = JSON.stringify(settings, null, 2) + "\n";
  if (!original) {
    writeFileSync(file, next, { mode: 0o600, flag: "wx" });
    return "connected";
  }
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, next, { mode: 0o600, flag: "wx" });
    if (!lstatSync(file).isFile() || readFileSync(file, "utf8") !== before) return "review";
    // Back up the exact previous settings, with owner-only permissions.
    writeFileSync(file + ".ctxfile-backup", before, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
    return "connected";
  } finally {
    rmSync(temp, { force: true });
  }
}

async function registerCli(client: Client, cwd: string, script: string): Promise<Outcome> {
  const command = (args: string[]) => execute({ client, cwd, args, timeout: 12000 });
  const check = await command(["mcp", "get", "ctxfile"]);
  if (!check.stopped && check.code === 0) return "existing";
  if (
    check.stopped ||
    !/no (?:mcp )?server (?:named |found (?:with )?name:? )?['"]?ctxfile|no (?:mcp )?server found with name: ctxfile/i.test(
      check.stderr + check.stdout,
    )
  )
    return "review";
  const scope = client.agent === "claude" ? ["--scope", "user"] : [];
  const add = await command(["mcp", "add", ...scope, "ctxfile", "--", process.execPath, script]);
  return !add.stopped && add.code === 0 ? "connected" : "review";
}

export async function registerClients(home: string): Promise<Record<string, Outcome>> {
  const script = join(dirname(process.argv[1] ?? process.execPath), "agent.mjs");
  const workspace = sharedRoot(join(home, ".ctxfile"));
  const results: Record<string, Outcome> = {};
  const targets = [
    ["Claude Desktop", "Library/Application Support/Claude", "claude_desktop_config.json", workspace],
    ["Cursor", ".cursor", "mcp.json", "${workspaceFolder}"],
    ["Gemini CLI", ".gemini", "settings.json", ""],
  ] as const;
  for (const [name, relative, file, project] of targets) {
    try {
      const folder = join(home, relative);
      if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
      if (realpathSync(folder) !== folder) {
        results[name] = "review";
        continue;
      }
      results[name] = merge(join(folder, file), project ? [script, project] : [script]);
    } catch {
      results[name] = "review";
    }
  }
  await Promise.all(
    (["chatgpt", "claude"] as const).map(async (agent) => {
      const name = agent === "claude" ? "Claude Code" : "Codex";
      try {
        const client = locate(agent, home);
        if (client) results[name] = await registerCli(client, workspace, script);
      } catch {
        results[name] = "review";
      }
    }),
  );
  return results;
}
