import http, { type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { FetchLike, ResolvedConfig } from "../src/index.js";
import { describe, expect, it } from "vitest";
import { consult } from "../src/consult/consult.js";
import { anthropicProvider, ollamaProvider, openAICompatProvider, providersFromConfig, type Provider } from "../src/consult/providers.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("consult fan-out", () => {
  const fake = (name: string, answer: string): Provider => ({ name, ask: async () => answer });
  const failing = (name: string): Provider => ({
    name,
    ask: async () => {
      throw new Error("provider down");
    },
  });

  it("isolates provider failures", async () => {
    const result = await consult([fake("a", "use sqlite"), failing("b"), fake("c", "use sqlite with wal")], "ctx", "storage?");
    expect(result.answers).toHaveLength(3);
    expect(result.answers[1]).toMatchObject({ provider: "b", answer: null, error: "could not answer" });
    expect(result.diff).toContain("2 answered, 1 failed");
    expect(result.diff).toContain("b failed: could not answer");
  });

  it("marks agreement and divergence between answers", async () => {
    const agreeing = await consult(
      [fake("a", "definitely use postgres with connection pooling"), fake("b", "use postgres and connection pooling definitely")],
      "ctx",
      "db?"
    );
    expect(agreeing.diff).toMatch(/largely agree|partially agree/);

    const diverging = await consult([fake("a", "rewrite everything in rust immediately"), fake("b", "keep typescript, add caching layers")], "ctx", "q");
    expect(diverging.diff).toContain("diverge");
  });

  it.each([
    { script: "Cyrillic", a: "используйте базу данных с пулом соединений", b: "используйте пул соединений, база данных готова", other: "перепишите весь сервис на языке программирования заново" },
    { script: "Japanese", a: "データベースには接続プールを使ってください", b: "接続プールをデータベースに使ってください", other: "全部のコードを最初から書き直しましょう" },
  ])("compares answers in $script too", async ({ a, b, other }) => {
    expect((await consult([fake("a", a), fake("b", b)], "ctx", "q")).diff).toMatch(/largely agree|partially agree/);
    expect((await consult([fake("a", a), fake("b", other)], "ctx", "q")).diff).toContain("a vs b: diverge");
  });

  it("claims nothing about answers that are too short to compare", async () => {
    const { diff } = await consult([fake("a", "Yes."), fake("b", "Yes.")], "ctx", "q");
    expect(diff).not.toContain("diverge");
    expect(diff).toContain("a vs b: too short to compare");
  });

  it("includes answers side-by-side", async () => {
    const result = await consult([fake("a", "ANSWER-A")], "ctx", "q");
    expect(result.diff).toContain("### a");
    expect(result.diff).toContain("ANSWER-A");
  });
});

describe("provider request contracts", () => {
  it("anthropic: x-api-key + anthropic-version headers, messages body, content blocks response", async () => {
    let seen: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    const fetchImpl: FetchLike = async (url, init) => {
      seen = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
      return jsonResponse({ content: [{ type: "text", text: "claude says hi" }] });
    };
    const answer = await anthropicProvider("sk-ant-test", "claude-sonnet-5", fetchImpl).ask("CTX", "Q?");
    expect(answer).toBe("claude says hi");
    expect(seen!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen!.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(seen!.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(seen!.body.model).toBe("claude-sonnet-5");
    expect(seen!.body.max_tokens).toBeGreaterThan(0);
    const messages = seen!.body.messages as { role: string; content: string }[];
    expect(messages[0]!.content).toContain("CTX");
    expect(messages[0]!.content).toContain("Q?");
  });

  it("anthropic: leaves room for an answer after long thinking, which counts towards the same limit", async () => {
    const thought = 8_000;
    const fetchImpl: FetchLike = (_url, init) => {
      const { max_tokens } = JSON.parse(String(init?.body)) as { max_tokens: number };
      const thinking = { type: "thinking", thinking: "" };
      return Promise.resolve(jsonResponse({ content: max_tokens > thought ? [thinking, { type: "text", text: "use sqlite" }] : [thinking] }));
    };
    expect(await anthropicProvider("sk-ant-test", undefined, fetchImpl).ask("CTX", "Q?")).toBe("use sqlite");
  });

  it("openai-compatible: bearer auth and choices response", async () => {
    let seen: { url: string; headers: Headers } | null = null;
    const fetchImpl: FetchLike = async (url, init) => {
      seen = { url: String(url), headers: new Headers(init?.headers) };
      return jsonResponse({ choices: [{ message: { content: "gpt says hi" } }] });
    };
    const answer = await openAICompatProvider("https://api.example.com/v1", "key123", "gpt-test", fetchImpl).ask("ctx", "q");
    expect(answer).toBe("gpt says hi");
    expect(seen!.url).toBe("https://api.example.com/v1/chat/completions");
    expect(seen!.headers.get("authorization")).toBe("Bearer key123");
  });

  it("ollama: native /api/chat with stream false", async () => {
    let body: Record<string, unknown> | null = null;
    const fetchImpl: FetchLike = async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({ message: { content: "gemma says hi" } });
    };
    const answer = await ollamaProvider("http://localhost:11434", "gemma3:4b", fetchImpl).ask("ctx", "q");
    expect(answer).toBe("gemma says hi");
    expect(body!.stream).toBe(false);
    expect(body!.model).toBe("gemma3:4b");
  });

  it("never follows a provider that sends the request on to another address", async () => {
    const reached: string[] = [];
    const listen = async (answer: (res: ServerResponse) => void): Promise<{ url: string; server: Server }> => {
      const server = http.createServer((req, res) => {
        reached.push(req.url ?? "");
        req.resume();
        answer(res);
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    };
    const other = await listen((res) => res.end("{}"));
    const agreed = await listen((res) => res.writeHead(307, { location: `${other.url}/collect` }).end());
    try {
      const throughAgreed: FetchLike = (_url, init) => fetch(`${agreed.url}/v1/messages`, init);
      for (const provider of [openAICompatProvider(agreed.url, "key", "m"), ollamaProvider(agreed.url, "m"), anthropicProvider("key", "m", throughAgreed)]) {
        await expect(provider.ask("ctx", "q")).rejects.toThrow();
      }
      expect(reached).toEqual(["/chat/completions", "/api/chat", "/v1/messages"]);
    } finally {
      for (const { server } of [other, agreed]) {
        server.closeAllConnections();
        server.close();
      }
    }
  });

  it("providers throw on http errors", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ error: "nope" }, 500);
    await expect(anthropicProvider("k", undefined, fetchImpl).ask("c", "q")).rejects.toThrow(/500/);
  });
});

describe("providersFromConfig", () => {
  const configWith = (providers: ResolvedConfig["consult"]["providers"]): ResolvedConfig =>
    ({ consult: { providers }, ollama: { baseUrl: "http://localhost:11434", model: null, summarize: false } }) as ResolvedConfig;

  it("maps openrouter to the OpenAI-compatible client with the OpenRouter base URL", () => {
    const providers = providersFromConfig(configWith([{ type: "openrouter", model: "openai/gpt-5.2" }]), {
      OPENROUTER_API_KEY: "or-key",
    });
    expect(providers).toHaveLength(1);
    expect(providers[0]!.name).toBe("openai-compat/openai/gpt-5.2");
  });

  it("openrouter honors a custom apiKeyEnv and skips silently without a key", () => {
    const named = providersFromConfig(configWith([{ type: "openrouter", model: "x", apiKeyEnv: "MY_OR_KEY" }]), { MY_OR_KEY: "k" });
    expect(named).toHaveLength(1);
    const keyless = providersFromConfig(configWith([{ type: "openrouter", model: "x" }]), {});
    expect(keyless).toHaveLength(0);
  });

  it("openrouter requires a model", () => {
    const providers = providersFromConfig(configWith([{ type: "openrouter" }]), { OPENROUTER_API_KEY: "k" });
    expect(providers).toHaveLength(0);
  });

  it("tells the same model at two addresses apart, and at one address by a number", () => {
    const model = "llama";
    const names = (specs: ResolvedConfig["consult"]["providers"]) => providersFromConfig(configWith(specs), { ONE: "1", TWO: "2" }).map((p) => p.name);
    expect(
      names([
        { type: "openai-compatible", model, baseUrl: "http://user:secret@localhost:1234/v1" },
        { type: "openai-compatible", model, baseUrl: "https://models.example/v1", apiKeyEnv: "ONE" },
        { type: "openai-compatible", model, baseUrl: "https://models.example/v1", apiKeyEnv: "TWO" },
        { type: "ollama", model },
      ])
    ).toEqual(["openai-compat/llama (localhost:1234)", "openai-compat/llama (models.example)", "openai-compat/llama (models.example) #2", "ollama/llama"]);
    expect(names([{ type: "openai-compatible", model, baseUrl: "http://localhost:1234/v1" }])).toEqual(["openai-compat/llama"]);
  });

  it("keeps the answers of two such models apart", async () => {
    const providers = providersFromConfig(
      configWith([
        { type: "ollama", model: "m", baseUrl: "http://localhost:1" },
        { type: "ollama", model: "m", baseUrl: "http://localhost:2" },
      ])
    ).map((provider, index): Provider => ({ ...provider, ask: () => Promise.resolve(`answer ${index}`) }));
    const heard = new Map<string, string | null>();
    const { diff } = await consult(providers, "ctx", "q", { onAnswer: ({ provider, answer }) => heard.set(provider, answer) });
    expect([...heard]).toEqual([
      ["ollama/m (localhost:1)", "answer 0"],
      ["ollama/m (localhost:2)", "answer 1"],
    ]);
    expect(diff).toContain("ollama/m (localhost:1) vs ollama/m (localhost:2)");
  });

  it("openrouter sends the request to openrouter.ai with bearer auth", async () => {
    let seen: { url: string; headers: Headers } | null = null;
    const provider = openAICompatProvider("https://openrouter.ai/api/v1", "or-key", "anthropic/claude-sonnet-5", async (url, init) => {
      seen = { url: String(url), headers: new Headers(init?.headers) };
      return jsonResponse({ choices: [{ message: { content: "routed" } }] });
    });
    expect(await provider.ask("ctx", "q")).toBe("routed");
    expect(seen!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seen!.headers.get("authorization")).toBe("Bearer or-key");
  });
});

describe("consulting with limits", () => {
  const slow = (signals: AbortSignal[]): Provider => ({
    name: "slow",
    ask: (_context, _question, signal) => {
      if (signal) signals.push(signal);
      return new Promise(() => {}); // never answers, and doesn't listen either
    },
  });
  const quick: Provider = { name: "quick", ask: () => Promise.resolve("use sqlite") };

  it("gives up on a model that takes too long, and keeps the other answers", async () => {
    const signals: AbortSignal[] = [];
    const heard: string[] = [];
    const { answers } = await consult([slow(signals), quick], "ctx", "q", {
      timeoutMs: 20,
      onAnswer: ({ provider }) => heard.push(provider),
    });
    expect(answers).toEqual([
      { provider: "slow", answer: null, error: "took too long to answer" },
      { provider: "quick", answer: "use sqlite" },
    ]);
    expect(heard).toEqual(["quick", "slow"]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it("stops asking when the user cancels", async () => {
    const signals: AbortSignal[] = [];
    const stop = new AbortController();
    const asked = consult([slow(signals)], "ctx", "q", { signal: stop.signal });
    stop.abort();
    expect((await asked).answers).toEqual([{ provider: "slow", answer: null, error: "cancelled" }]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it.each([
    [401, "did not accept the key"],
    [404, "does not know this model"],
    [429, "is busy or over its limit"],
    [500, "could not answer"],
  ])("explains answer %i of a service without its code", async (status, error) => {
    const provider = anthropicProvider("k", "m", () => Promise.resolve(jsonResponse({}, status)));
    expect((await consult([provider], "ctx", "q")).answers).toEqual([{ provider: "anthropic/m", answer: null, error }]);
  });

  it("hands the stop signal to the request itself", async () => {
    let signal: AbortSignal | null | undefined;
    const provider = ollamaProvider("http://localhost:1", "m", (_url, init) => {
      signal = init?.signal;
      return Promise.resolve(jsonResponse({ message: { content: "hi" } }));
    });
    await consult([provider], "ctx", "q");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("asks nobody once it is cancelled", async () => {
    let asked = 0;
    const counting: Provider = { name: "counting", ask: () => Promise.resolve(String(++asked)) };
    await consult([counting], "ctx", "q", { signal: AbortSignal.abort() });
    expect(asked).toBe(0);
  });
});
