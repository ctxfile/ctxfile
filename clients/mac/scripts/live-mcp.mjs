// Called only by the opt-in live test. HOME is a throwaway directory.
import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [resources, root, thread] = process.argv.slice(2);
const client = new Client({ name: "ctxfile-continuity", version: "1" });
try {
  assert.equal(root, realpathSync(join(process.env.HOME, "Demo")));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(resources, "agent.mjs")],
      cwd: root,
      env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin" },
    }),
  );
  const resumed = await client.callTool({ name: "continue_thread", arguments: { thread } });
  assert.match(JSON.stringify(resumed.content), /Cedar/);
  const saved = await client.callTool({
    name: "save_session",
    arguments: { thread, summary: "The project checkpoint number is 427." },
  });
  assert.ok(!saved.isError);
} finally {
  await client.close();
}
