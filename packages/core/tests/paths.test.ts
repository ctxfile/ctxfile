import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasNamesake, isWithin } from "../src/paths.js";

describe("hasNamesake", () => {
  let base: string;
  const folder = (...parts: string[]): string => {
    const dir = path.join(base, ...parts);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  beforeEach(() => {
    // On Windows the usual name may be a short one (RUNNER~1), which no folder lists.
    base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), "cb-paths-"));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it.each([
    ["plain folders", ["my-app"], ["my", "app"]],
    ["a dot-folder above", [".config", "my-app"], [".config", "my", "app"]],
    ["punctuation at the ends", ["_work_", "my.app"], ["_work_", "my_app"]],
    ["a name without letters above", ["日本", "my-app"], ["日本", "my", "app"]],
  ])("finds the other folder with %s", (_case, own, other) => {
    const root = folder(...own);
    expect(hasNamesake(root)).toBe(false);
    folder(...other);
    expect(hasNamesake(root)).toBe(true);
  });

  it("isn't misled by folders that only begin alike", () => {
    const root = folder("my-app");
    folder("my-app-2");
    folder("my", "other");
    expect(hasNamesake(root)).toBe(false);
  });

  it("says yes when it can't tell: a folder that isn't there, or one it may not look into", () => {
    expect(hasNamesake(path.join(base, "gone"))).toBe(true);
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const root = folder("my-app");
    const closed = folder("my");
    chmodSync(closed, 0o000);
    try {
      expect(hasNamesake(root)).toBe(true);
    } finally {
      chmodSync(closed, 0o700);
    }
  });
});

describe("isWithin", () => {
  it("knows a folder from its neighbours", () => {
    const root = path.resolve("/x/app");
    expect(isWithin(root, root)).toBe(true);
    expect(isWithin(path.join(root, "..notes"), root)).toBe(true);
    expect(isWithin(path.resolve("/x/app-2"), root)).toBe(false);
    expect(isWithin(path.resolve("/x"), root)).toBe(false);
  });
});
