import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type ResolvedConfig } from "./config.js";
import { IngestStore } from "./storage/ingest-store.js";

const thread = "Checkout retries";
const sample = {
  thread,
  summary: "Added retries to checkout. The timeout test is still missing.",
  handoff: true,
  state: "Retry logic implemented. Tests pending.",
  key_decisions: ["Reuse the idempotency key so the customer is charged only once."],
  open_items: ["Test a timeout after the payment succeeds."],
  gotchas: ["A timeout does not mean the payment failed."],
  artifacts: [{ ref: "src/checkout.ts", role: "Payment retry logic" }],
  suggested_first_prompt: "Check the retry logic and write the timeout test.",
};

export interface DemoCall {
  config: ResolvedConfig;
  ingest: IngestStore;
  clientName: "claude-code" | "codex";
  tool: "save_session" | "continue_thread";
  args: Record<string, unknown>;
}

/** New project root and in-memory DB keep this out of real threads and counters. */
export async function runDemo(call: (options: DemoCall) => Promise<string>): Promise<void> {
  const root = mkdtempSync(path.join(os.tmpdir(), "ctxfile-demo-"));
  try {
    const config = { ...loadConfig({ root, env: {} }), cacheDir: root, ownDir: root };
    const ingest = new IngestStore(":memory:");
    try {
      const saved = await call({ config, ingest, clientName: "claude-code", tool: "save_session", args: sample });
      const resumed = await call({ config, ingest, clientName: "codex", tool: "continue_thread", args: { thread } });
      process.stdout.write([
        "ctxfile demo · sample project, simulated clients, real MCP calls",
        "", "Claude Code → save_session", saved.split("\n")[0],
        "", "Codex → continue_thread", resumed,
        "", "Try it in your project with npx -y ctxfile@latest connect claude-code codex",
        "This sample stays in memory. No agent settings changed.", "",
      ].join("\n"));
    } finally {
      ingest.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
