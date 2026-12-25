import { describe, expect, it } from "vitest";
import { buildDigest } from "../../src/connectors/sessions/digest.js";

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
