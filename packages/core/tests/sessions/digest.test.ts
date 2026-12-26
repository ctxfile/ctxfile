import { describe, expect, it } from "vitest";
import { buildDigest, newestTurns } from "../../src/connectors/sessions/digest.js";
import { estimateTokens } from "../../src/engine/tokens.js";

const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

describe("buildDigest", () => {
  it("leaves no piece of a secret where a long turn is cut", () => {
    for (let before = 850; before < 1_000; before += 3) {
      const text = `${"a ".repeat(before / 2)}${SECRET} ${"b ".repeat(2_000)}`;
      expect(buildDigest([{ role: "user", text, timestamp: null }], 2_000)).not.toMatch(/ghp_[a-z]/);
    }
    for (let after = 550; after < 700; after += 3) {
      const text = `${"a ".repeat(2_000)}${SECRET} ${"b".repeat(after)}`;
      expect(buildDigest([{ role: "user", text, timestamp: null }], 2_000)).not.toMatch(/[a-z]{6}0123456789/);
    }
  });

  it("keeps the most recent turns when they don't all fit", () => {
    const turns = ["first", "second", "third"].map((text) => ({ role: "user", text: `${text} ${"x".repeat(200)}`, timestamp: null }));
    const digest = buildDigest(turns, 120);
    expect(digest).not.toContain("first");
    expect(digest).toContain("third");
  });
});

describe("newestTurns", () => {
  const turn = (role: string, text: string) => ({ role, text, timestamp: null });
  const digest = buildDigest([turn("user", `old ${"x".repeat(300)}`), turn("user", "the last question"), turn("assistant", "first\n---\nthen the end")], 2_000);

  it("leaves a digest that fits as it is", () => {
    expect(newestTurns(digest, 200)).toBe(digest);
  });

  it("drops the oldest turns before it shortens one", () => {
    expect(newestTurns(digest, 40)).toBe("user: the last question\n---\nassistant: first\n---\nthen the end");
    expect(newestTurns(digest, 12)).toBe("assistant: first\n---\nthen the end");
  });

  it("shortens the newest turn when not even that fits", () => {
    const long = buildDigest([turn("user", "a question"), turn("assistant", `start ${"x".repeat(400)} end`)], 2_000);
    const cut = newestTurns(long, 50);
    expect(cut).toMatch(/^assistant: start x+\n\[\.\.\.truncated\.\.\.\]\nx+ end$/);
    expect(estimateTokens(cut)).toBeLessThanOrEqual(50);
    expect(newestTurns(long, 0)).toBe("");
  });
});
