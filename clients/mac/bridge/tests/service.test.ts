import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { perform, type DesktopServices } from "../service.js";

const secret = "sk-" + "s".repeat(30);
const api = (agent: string) => ({ action: "ask", agent, key: "sample-key", model: "model-id", context: secret, text: "Review" });
const fixture = (overrides: Partial<DesktopServices> = {}): DesktopServices => ({

  request: async () => { throw new Error("unexpected request"); }, ...overrides,
});

describe("Mac workspace", () => {
  it.each([
    ["chatgpt", "https://api.openai.com/v1/chat/completions"],
    ["claude", "https://api.anthropic.com/v1/messages"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"],
    ["grok", "https://api.grok.com/v1/responses"],
    ["muse", "https://api.meta.ai/v1/chat/completions"],
  ])("routes %s only to its own API and redacts in both directions", async (agent, endpoint) => {
    const request = vi.fn(async () => Response.json({
      choices: [{ message: { content: secret } }], content: [{ type: "text", text: secret }],
      output: [{ type: "message", content: [{ type: "output_text", text: secret }] }],
    }));
    const result = await perform({ ...api(agent), url: "https://example.org" }, fixture({ request }));
    expect(result).toEqual({ text: "[REDACTED:api-key]" });
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ redirect: "error" }));
    expect(JSON.stringify(request.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(request.mock.calls)).toContain("sample-key");
  });

  it("prevents custom destinations and suppresses upstream error details", async () => {
    const request = vi.fn(async () => new Response(secret, { status: 429 }));
    expect(await perform(api("other"), fixture({ request }))).toEqual({ error: "invalid" });
    expect(request).not.toHaveBeenCalled();
    expect(await perform(api("claude"), fixture({ request }))).toEqual({ error: "limit" });
    expect(await perform(api("muse"), fixture())).toEqual({ error: "offline" });
  });

  it("builds a local preview without file bodies, user configuration or symlink traversal", async () => {
    const root = mkdtempSync(join(tmpdir(), "ctx-mac-"));
    try {
      writeFileSync(join(root, ".ctxfile.json"), "broken");
      writeFileSync(join(root, "source.ts"), "very private source");
      writeFileSync(join(root, ".env"), "secret setting");
      symlinkSync(join(root, ".env"), join(root, "linked.ts"));
      const result = await perform({ action: "snapshot", root }, fixture());
      expect(result.text).toContain("source.ts");
      for (const value of [root, "private source", "secret setting", ".env", "linked.ts"]) {
        expect(result.text).not.toContain(value);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

it("shares a user-selected, redacted handoff with the same MCP project only", async () => {
  const store = mkdtempSync(join(tmpdir(), "mac-store-"));
  const root = mkdtempSync(join(tmpdir(), "mac-repo-"));
  const services = { ...fixture(), cacheDir: store };
  try {
    const sent = await perform({ action: "share", root, title: "Checkout", text: "Retry with " + secret }, services);
    expect(sent.text).toBe("Checkout");
    const index = await perform({ action: "threads", root }, services);
    const thread = index.threads?.[0];
    expect(thread?.title).toBe("Checkout");
    const session = await perform({ action: "resume", id: thread?.id, root }, services);
    expect(session.text).toContain("Retry with [REDACTED:api-key]");
    expect(session.text).not.toContain(secret);
    expect((await perform({ action: "resume", id: thread?.id, root: store }, services)).error).toBe("folder");
    expect((await perform({ action: "memory", root }, services)).text).toBe("");
  } finally {
    rmSync(store, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

it("accepts an explicit local or HTTPS API and refuses insecure remote connections", async () => {
  const request = vi.fn(async () => Response.json({ choices: [{ message: { content: "ok" } }] }));
  for (const endpoint of ["https://openrouter.ai/api/v1", "http://127.0.0.1:11434/v1"]) {
    expect((await perform({ ...api("custom"), endpoint }, fixture({request}))).text).toBe("ok");
    expect(request).toHaveBeenCalledWith(endpoint + "/chat/completions", expect.objectContaining({redirect: "error"}));
  }
  for (const endpoint of ["http://example.org/v1", "file:///etc", "https://example.org@elsewhere.org/"]) {
    expect((await perform({ ...api("custom"), endpoint }, fixture({request}))).error).toBe("invalid");
  }
  expect(request).toHaveBeenCalledTimes(2);
});

it("previews only redacted, ordinary text files under the selected project", async () => {
  const root = mkdtempSync(join(tmpdir(), "ctx-local-"));
  try {
    writeFileSync(join(root, "notes.ts"), "Decision " + secret);
    writeFileSync(join(root, ".env.local"), "blocked");
    writeFileSync(join(root, "binary"), Buffer.from([0, 32, 0]));
    writeFileSync(join(root, "large"), "a".repeat(262145));
    symlinkSync(join(root, ".env.local"), join(root, "link.md"));
    const preview = (path: string) => perform({ action: "file", root, path }, fixture());
    expect((await preview(join(root, "notes.ts"))).text).toBe("notes.ts\n\nDecision [REDACTED:api-key]");
    for (const file of [".env.local", "binary", "large", "link.md", "..", "../outside"]) {
      expect((await preview(join(root, file))).error).toBe("folder");
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
