import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadConfig, type ResolvedConfig } from "../src/config.js";
import type { Connector, Summarizer } from "../src/connectors/types.js";
import { buildContext, filterScope } from "../src/engine/build.js";
import type { BuildEvent, ContextObject, VaultNote } from "../src/engine/types.js";
import { UserError } from "../src/user-error.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "cb-engine-"));
const config = loadConfig({ root: dir, env: {} });

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const okConnector: Connector = {
  name: "ok",
  isEnabled: () => true,
  snapshot: async () => ({
    plan: "the plan",
    keyFiles: [{ path: "a.ts", tokens: 3, truncated: false, redactions: 0, content: "abc" }],
  }),
};

const failingConnector: Connector = {
  name: "boom",
  isEnabled: () => true,
  snapshot: async () => {
    throw new Error("connector exploded");
  },
};

const disabledConnector: Connector = {
  name: "off",
  isEnabled: () => false,
  snapshot: async () => ({ sessionSummary: "should never appear" }),
};

describe("buildContext", () => {
  it("merges successful connectors and isolates failures", async () => {
    const ctx = await buildContext(config, [okConnector, failingConnector, disabledConnector], null);
    expect(ctx.plan).toBe("the plan");
    expect(ctx.keyFiles).toHaveLength(1);
    expect(ctx.sessionSummary).toBeNull();

    const byName = Object.fromEntries(ctx.meta.connectors.map((c) => [c.name, c]));
    expect(byName.ok?.status).toBe("ok");
    expect(byName.boom?.status).toBe("error");
    expect(byName.boom?.error).toBe("This couldn't be read.");
    expect(byName.off?.status).toBe("skipped");
    expect(ctx.meta.root).toBe(config.root);
    expect(ctx.meta.tokenBudget).toBe(config.tokenBudget);
  });

  it("runs the summarizer over the merged context when enabled", async () => {
    const summarizer: Summarizer = {
      name: "sum",
      isEnabled: () => true,
      summarize: async (ctx: ContextObject) => `summary of ${ctx.plan}`,
    };
    const ctx = await buildContext(config, [okConnector], summarizer);
    expect(ctx.sessionSummary).toBe("summary of the plan");
  });

  it("records a summarizer failure without crashing", async () => {
    const summarizer: Summarizer = {
      name: "sum",
      isEnabled: () => true,
      summarize: async () => {
        throw new Error("ollama down");
      },
    };
    const ctx = await buildContext(config, [okConnector], summarizer);
    expect(ctx.sessionSummary).toBeNull();
    const status = ctx.meta.connectors.find((c) => c.name === "sum");
    expect(status?.status).toBe("error");
  });

  it("skips a disabled summarizer", async () => {
    const summarizer: Summarizer = {
      name: "sum",
      isEnabled: (c: ResolvedConfig) => c.ollama.summarize,
      summarize: async () => "nope",
    };
    const ctx = await buildContext(config, [okConnector], summarizer);
    expect(ctx.sessionSummary).toBeNull();
  });
});

describe("filterScope", () => {
  it("keeps everything for full scope", async () => {
    const ctx = await buildContext(config, [okConnector], null);
    expect(filterScope(ctx, "full")).toEqual(ctx);
  });

  it("keeps only git section (plus meta) for git scope", async () => {
    const ctx = await buildContext(config, [okConnector], null);
    const filtered = filterScope(ctx, "git");
    expect(filtered.plan).toBeNull();
    expect(filtered.keyFiles).toEqual([]);
    expect(filtered.notionPages).toEqual([]);
    expect(filtered.meta).toEqual(ctx.meta);
  });

  it("keeps only plan for plan scope and files for files scope", async () => {
    const ctx = await buildContext(config, [okConnector], null);
    expect(filterScope(ctx, "plan").plan).toBe("the plan");
    expect(filterScope(ctx, "plan").keyFiles).toEqual([]);
    expect(filterScope(ctx, "files").keyFiles).toHaveLength(1);
    expect(filterScope(ctx, "files").plan).toBeNull();
  });

  it("carries session digests on full and excludes them from narrow scopes by design", async () => {
    const sessionConnector: Connector = {
      name: "sessions",
      isEnabled: () => true,
      snapshot: async () => ({
        sessions: [
          { source: "claude-code", sessionId: "s1", startedAt: null, lastActiveAt: null, turnCount: 3, digest: "d" },
        ],
      }),
    };
    const ctx = await buildContext(config, [okConnector, sessionConnector], null);
    // full working state includes sessions...
    expect(filterScope(ctx, "full").sessions).toHaveLength(1);
    // ...narrow scopes intentionally omit them (git scope = git only).
    expect(filterScope(ctx, "git").sessions).toBeUndefined();
    expect(filterScope(ctx, "files").sessions).toBeUndefined();
  });
});

describe("buildContext onEvent", () => {
  const stubConnector = (name: string): Connector => ({
    name,
    isEnabled: () => true,
    snapshot: async () => ({ plan: `plan from ${name}` }),
  });

  // Self-contained config factory — one temp dir for the whole describe block.
  const eventDir = mkdtempSync(path.join(os.tmpdir(), "cb-events-"));
  afterAll(() => rmSync(eventDir, { recursive: true, force: true }));
  const makeConfig = () => loadConfig({ root: eventDir });

  it("emits start/done per connector, then tokens, then done", async () => {
    const config = makeConfig();
    const events: BuildEvent[] = [];
    await buildContext(config, [stubConnector("a"), stubConnector("b")], null, "full", (e) => events.push(e));

    const types = events.map((e) => e.type);
    expect(types.filter((t) => t === "connector:start")).toHaveLength(2);
    expect(types.filter((t) => t === "connector:done")).toHaveLength(2);
    expect(types.at(-2)).toBe("tokens");
    expect(types.at(-1)).toBe("done");
    const doneA = events.find((e) => e.type === "connector:done" && e.connector.name === "a");
    expect(doneA && doneA.type === "connector:done" ? doneA.connector.status : null).toBe("ok");
  });

  it("emits connector:done with status skipped/error and never throws from a bad listener", async () => {
    const config = makeConfig();
    const disabled: Connector = { name: "off", isEnabled: () => false, snapshot: async () => ({}) };
    const failing: Connector = {
      name: "boom",
      isEnabled: () => true,
      snapshot: async () => {
        throw new Error("kaput");
      },
    };
    const events: BuildEvent[] = [];
    const ctx = await buildContext(config, [disabled, failing], null, "full", (e) => {
      events.push(e);
      throw new Error("listener bug"); // must not break the build
    });
    expect(ctx.meta.connectors.map((c) => c.status).sort()).toEqual(["error", "skipped"]);
    const doneBoom = events.find((e) => e.type === "connector:done" && e.connector.name === "boom");
    expect(doneBoom && doneBoom.type === "connector:done" ? doneBoom.connector.error : null).toBe("This couldn't be read.");
  });

  describe("when a source or the summary fails", () => {
    const failWith = async (error: unknown) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const events: BuildEvent[] = [];
      try {
        const boom = { isEnabled: () => true };
        const connector: Connector = { ...boom, name: "source", snapshot: () => Promise.reject(error) };
        const summarizer: Summarizer = { ...boom, name: "summary", summarize: () => Promise.reject(error) };
        const ctx = await buildContext(makeConfig(), [connector], summarizer, "full", (event) => events.push(event));
        return { shown: JSON.stringify([ctx, events]), errors: ctx.meta.connectors.map((c) => c.error), logged: logged.mock.calls.join("\n") };
      } finally {
        logged.mockRestore();
      }
    };

    it("keeps paths and other details in the log", async () => {
      const { shown, errors, logged } = await failWith(new Error("ENOENT: no such file, stat '/home/someone/lost.jsonl'"));
      expect(errors).toEqual(["This couldn't be read.", "This couldn't be made."]);
      expect(shown).not.toContain("someone");
      expect(logged).toContain("source failed: ENOENT: no such file, stat '/home/someone/lost.jsonl'");
      expect(logged).toContain("summary failed: ENOENT");
    });

    it("passes on what is written for the user", async () => {
      const { errors } = await failWith(new UserError("This needs your OK."));
      expect(errors).toEqual(["This needs your OK.", "This needs your OK."]);
    });
  });
});

function fakeNote(overrides: Partial<VaultNote> = {}): VaultNote {
  return {
    source: "obsidian",
    vault: "work",
    path: "Projects/launch.md",
    title: "Launch",
    tags: ["launch"],
    modifiedAt: "2026-07-19T00:00:00.000Z",
    pinned: false,
    tokens: 5,
    truncated: false,
    redactions: 0,
    content: "hello",
    links: [],
    ...overrides,
  };
}

describe("notes plumbing", () => {
  it("merges notes from multiple connectors and forwards hints", async () => {
    const seenHints: unknown[] = [];
    const noteConnector = (p: string): Connector => ({
      name: `vault:${p}`,
      isEnabled: () => true,
      async snapshot({ hints }) {
        seenHints.push(hints);
        return { notes: [fakeNote({ vault: p, path: `${p}.md` })] };
      },
    });
    const config = loadConfig({ root: dir, env: {} });
    const ctx = await buildContext(config, [noteConnector("a"), noteConnector("b")], null, "full", undefined, {
      threadTags: ["launch"],
    });
    expect(ctx.notes).toHaveLength(2);
    expect(seenHints).toEqual([{ threadTags: ["launch"] }, { threadTags: ["launch"] }]);
  });

  it("filterScope keeps notes in files scope and omits them for plan/git", async () => {
    const config = loadConfig({ root: dir, env: {} });
    const connector: Connector = {
      name: "vault:x",
      isEnabled: () => true,
      async snapshot() {
        return { notes: [fakeNote()] };
      },
    };
    const ctx = await buildContext(config, [connector], null);
    expect(filterScope(ctx, "files").notes).toHaveLength(1);
    expect(filterScope(ctx, "plan").notes).toBeUndefined();
    expect(filterScope(ctx, "git").notes).toBeUndefined();
  });
});
