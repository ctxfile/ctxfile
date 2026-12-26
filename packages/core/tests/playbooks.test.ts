import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Provider } from "../src/consult/providers.js";
import { buildDistillContext, distillPlaybook, parseDistillOutput } from "../src/prompts/distill.js";
import { PlaybookLibrary } from "../src/prompts/library.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "cb-playbooks-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const KEY = randomBytes(32);

function sessionFixture(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    root: "/p",
    harness: "claude",
    harnessVersion: null,
    sessionId: "s1",
    reportedBy: "agent" as const,
    door: "save_session" as const,
    trigger: "manual" as const,
    startedAt: null,
    endedAt: null,
    summary: "Mapped university options around a math constraint.",
    keyDecisions: ["diploma ladder chosen"],
    filesTouched: [],
    openItems: ["confirm intake dates"],
    threadId: 1,
    threadTitle: "Wayne education pathway",
    continuesFrom: null,
    handoff: false,
    state: null,
    gotchas: ["published tuition excludes mandatory extras"],
    artifacts: [],
    suggestedFirstPrompt: null,
    transcript: null,
    ingestedAt: "2026-07-13T00:00:00.000Z",
    updatedAt: "2026-07-13T00:00:00.000Z",
    revision: 1,
    ...over,
  };
}

describe("PlaybookLibrary (encrypted store)", () => {
  it("round-trips, redacts, lists newest-first, and removes", () => {
    const lib = new PlaybookLibrary(path.join(dir, "playbooks.db"), KEY);
    const a = lib.add({
      title: "First playbook",
      prompt: "Do the thing with token sk-abc123def456ghi789jkl012mno345pqr carefully.",
      provenance: "distilled by test from 1 session(s)",
    });
    // Secrets are redacted before encryption, like every ctxfile store.
    expect(lib.get(a.id)?.prompt).not.toContain("sk-abc123def456ghi789jkl012mno345pqr");
    expect(lib.get(a.id)?.prompt).toContain("Do the thing");

    const b = lib.add({ title: "Second", prompt: "A perfectly reasonable reusable prompt body.", provenance: "test" });
    const listed = lib.list();
    expect(listed.map((e) => e.id)).toContain(a.id);
    expect(listed.map((e) => e.id)).toContain(b.id);

    expect(lib.remove(a.id)).toBe(true);
    expect(lib.get(a.id)).toBeNull();
    // Wrong key fails closed: entries are unreadable, not garbage.
    lib.close();
    const wrong = new PlaybookLibrary(path.join(dir, "playbooks.db"), randomBytes(32));
    expect(wrong.list()).toEqual([]);
    wrong.close();
  });
});

it("removes a secret from the source of a playbook too, which is stored unencrypted", () => {
  const file = path.join(dir, "source.db");
  const lib = new PlaybookLibrary(file, KEY);
  const added = lib.add({ title: "Third", prompt: "A reusable prompt body.", provenance: 'distilled from 1 session(s) in thread "Rotate sk-abc123def456ghi789jkl012mno345pqr"' });
  expect(added.provenance).toBe('distilled from 1 session(s) in thread "Rotate [REDACTED:api-key]"');
  expect(lib.get(added.id)).toEqual(added);
  lib.close();
});

describe("distillation", () => {
  it("builds token-lean context (transcripts capped) and parses provider output", async () => {
    const long = "x".repeat(50_000);
    const ctx = buildDistillContext([sessionFixture({ transcript: long }) as never]);
    expect(ctx.length).toBeLessThan(10_000);
    expect(ctx).toContain("mandatory extras");

    expect(parseDistillOutput("<think>musing...</think>\nTITLE: Plan pathways around constraints\nPROMPT: " + "Given a <subject> with a <constraint>, verify requirements in order and avoid the known traps.")).toMatchObject({
      title: "Plan pathways around constraints",
    });
    expect(parseDistillOutput("no structure at all")).toBeNull();
    const files = "Check every file in src/**/*.ts for <problem>, **never** skip one, then run the tests.";
    for (const raw of [`TITLE: Check files\nPROMPT: ${files}`, `**TITLE:** Check files\n\n**PROMPT:** ${files}`, `**TITLE: Check files**\n**PROMPT:**\n${files}`]) {
      expect(parseDistillOutput(raw)).toEqual({ title: "Check files", prompt: files });
    }

    const fake: Provider = {
      name: "fake/model",
      ask: async () => "TITLE: Reusable research method\nPROMPT: For any <student> with a <constraint>, check entry rules, fees including mandatory extras, and credit transfer conditions before recommending.",
    };
    const candidates = await distillPlaybook([sessionFixture() as never], [fake]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ provider: "fake/model", title: "Reusable research method" });

    const broken: Provider = { name: "broken", ask: async () => "gibberish with no sections" };
    expect(await distillPlaybook([sessionFixture() as never], [broken])).toEqual([]);
  });
});
