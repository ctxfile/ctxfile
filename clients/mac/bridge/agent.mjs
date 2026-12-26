// Launch the bundled MCP server in the client's project. Never use the entire home as a root.
import { realpathSync, statSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
const home = realpathSync(homedir());
const workspace = join(home, ".ctxfile", "Workspace");
const candidate = process.argv[2] ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
let root = workspace;
if (isAbsolute(candidate)) {
  const path = realpathSync(candidate);
  if (path !== "/" && path !== home && statSync(path).isDirectory()) root = path;
}
if (root === workspace) {
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  if (realpathSync(workspace) !== workspace) process.exit(2);
}
const cli = join(import.meta.dirname, "node_modules/ctxfile/dist/cli.js");
process.argv = [process.execPath, cli, "--root", root, "--config", join(import.meta.dirname, "defaults.json")];
await import("./node_modules/ctxfile/dist/cli.js");
