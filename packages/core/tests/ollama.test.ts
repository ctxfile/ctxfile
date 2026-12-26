import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createOllamaSummarizer } from "../src/connectors/ollama.js";
import type { FetchLike } from "../src/connectors/notion.js";
import type { ContextObject } from "../src/engine/types.js";
import { UserError } from "../src/user-error.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "cb-ollama-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function configWith(summarize: boolean, model?: string) {
  writeFileSync(
    path.join(dir, ".ctxfile.json"),
    JSON.stringify({ ollama: { summarize, ...(model ? { model } : {}) } })
  );
  return loadConfig({ root: dir, env: {} });
}

const sampleContext: ContextObject = {
  meta: {
    name: "ctxfile",
    version: "0.1.0",
    generatedAt: "2026-07-09T00:00:00.000Z",
    root: dir,
    tokenBudget: 50_000,
    tokensUsed: 10,
    connectors: [],
  },
  plan: "Ship phase 1",
  keyFiles: [{ path: "src/index.ts", tokens: 5, truncated: false, redactions: 0, content: "export {}" }],
  gitState: null,
  notionPages: [],
  sessionSummary: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("createOllamaSummarizer", () => {
  it("is disabled unless summarize is configured", () => {
    const summarizer = createOllamaSummarizer();
    expect(summarizer.isEnabled(configWith(false))).toBe(false);
    expect(summarizer.isEnabled(configWith(true))).toBe(true);
  });

  it("returns null gracefully when ollama is unreachable", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };
    const summarizer = createOllamaSummarizer({ fetchImpl });
    const result = await summarizer.summarize(sampleContext, configWith(true));
    expect(result).toBeNull();
  });

  it("falls back to the first available model when none configured", async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? String(init.body) : undefined });
      if (String(url).endsWith("/api/tags")) {
        return jsonResponse({ models: [{ name: "qwen3:4b" }, { name: "llama3:8b" }] });
      }
      return jsonResponse({ response: " A tidy summary. " });
    };
    const summarizer = createOllamaSummarizer({ fetchImpl });
    const result = await summarizer.summarize(sampleContext, configWith(true));
    expect(result).toBe("A tidy summary.");
    const generateCall = calls.find((c) => c.url.endsWith("/api/generate"));
    expect(generateCall).toBeDefined();
    const payload = JSON.parse(generateCall!.body!);
    expect(payload.model).toBe("qwen3:4b");
    expect(payload.stream).toBe(false);
    expect(payload.prompt).toContain("Ship phase 1");
  });

  it("uses the configured model when present", async () => {
    const fetchImpl: FetchLike = async (url, init) => {
      if (String(url).endsWith("/api/tags")) return jsonResponse({ models: [{ name: "other" }] });
      const payload = JSON.parse(String(init!.body));
      expect(payload.model).toBe("my-model:latest");
      return jsonResponse({ response: "ok" });
    };
    const summarizer = createOllamaSummarizer({ fetchImpl });
    const result = await summarizer.summarize(sampleContext, configWith(true, "my-model:latest"));
    expect(result).toBe("ok");
  });

  describe("with a server that sends requests on to another address", () => {
    const servers: Server[] = [];
    const reached: string[] = [];
    afterEach(() => {
      reached.length = 0;
      for (const server of servers.splice(0)) {
        server.closeAllConnections();
        server.close();
      }
    });

    async function listen(name: string, answer: (path: string, res: ServerResponse) => void): Promise<string> {
      const server = http.createServer((req, res) => {
        reached.push(`${name} ${req.url}`);
        req.resume();
        answer(req.url ?? "", res);
      });
      servers.push(server);
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }

    it.each([["/api/tags"], ["/api/generate"]])("sends nothing there when %s does so, and says what to change", async (redirected) => {
      const other = await listen("other", (_path, res) => res.end(JSON.stringify({ models: [{ name: "m" }], response: "A summary." })));
      const agreed = await listen("agreed", (path, res) => {
        if (path === redirected) res.writeHead(307, { location: `${other}${path}` }).end();
        else res.end(JSON.stringify({ models: [{ name: "m" }] }));
      });
      const config = configWith(true);
      const summary = createOllamaSummarizer().summarize(sampleContext, { ...config, ollama: { ...config.ollama, baseUrl: agreed } });
      await expect(summary).rejects.toThrow(UserError);
      await expect(summary).rejects.toThrow("another address");
      expect(reached.filter((request) => request.startsWith("other"))).toEqual([]);
      expect(reached.at(-1)).toBe(`agreed ${redirected}`);
    });
  });

  it("returns null when no models are installed", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (String(url).endsWith("/api/tags")) return jsonResponse({ models: [] });
      throw new Error("should not generate");
    };
    const summarizer = createOllamaSummarizer({ fetchImpl });
    const result = await summarizer.summarize(sampleContext, configWith(true));
    expect(result).toBeNull();
  });
});
