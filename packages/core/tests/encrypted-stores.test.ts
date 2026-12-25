import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyOptions } from "../src/memory/keychain.js";
import { openEncryptedStores } from "../src/memory/stores.js";

describe("the encrypted stores", () => {
  let dir: string;
  const key = Buffer.alloc(32, 5);
  const fact = { agentId: "claude", kind: "fact", content: "We use Postgres", provenance: "test" } as const;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-stores-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("asks for the key on first use only, once for everything", async () => {
    const getKey = vi.fn(() => Promise.resolve(key));
    const stores = openEncryptedStores(dir, getKey);
    expect(stores.playbookTitles()).toEqual([]);
    expect(getKey).not.toHaveBeenCalled();
    expect(existsSync(path.join(dir, "playbooks.db"))).toBe(false);
    (await stores.memory()).remember(fact);
    (await stores.playbooks()).add({ title: "Release", prompt: "Run the checks", provenance: "test" });
    expect(await stores.memory()).toBe(await stores.memory());
    expect(getKey).toHaveBeenCalledOnce();
    expect(stores.playbookTitles()).toMatchObject([{ title: "Release", provenance: "test" }]);
    stores.close();
  });

  it("tries again after the key could not be read", async () => {
    const getKey = vi.fn(() => Promise.resolve(key)).mockRejectedValueOnce(new Error("locked"));
    const stores = openEncryptedStores(dir, getKey);
    await expect(stores.memory()).rejects.toThrow("locked");
    expect((await stores.memory()).recall("claude", "")).toEqual([]);
    stores.close();
  });

  it("says whether something is encrypted already, so its key is never replaced", async () => {
    const told: boolean[] = [];
    const getKey = ({ hasData }: KeyOptions) => {
      told.push(hasData?.() ?? false);
      return Promise.resolve(key);
    };
    const first = openEncryptedStores(dir, getKey);
    const memory = await first.memory();
    first.close();
    const second = openEncryptedStores(dir, getKey);
    (await second.memory()).remember(fact);
    second.close();
    const third = openEncryptedStores(dir, getKey);
    await third.playbooks();
    third.close();
    expect(memory).toBeDefined();
    expect(told).toEqual([false, false, true]);
  });

  it("counts a store it can't read as one that holds something", async () => {
    writeFileSync(path.join(dir, "memory.db"), "this is no database, but it may have been one");
    let told: boolean | undefined;
    const stores = openEncryptedStores(dir, ({ hasData }) => {
      told = hasData?.();
      return Promise.reject(new Error("stop here"));
    });
    await expect(stores.playbooks()).rejects.toThrow("stop here");
    expect(told).toBe(true);
  });
});
