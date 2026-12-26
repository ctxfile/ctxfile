import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateKey, type KeyEntry } from "../src/memory/keychain.js";

// Every test brings its own keychain and home folder; the real ones are never opened.
describe("the key to encrypted memory", () => {
  let home: string;
  const keyFile = () => path.join(home, ".ctxfile", "memory.key");
  const some = (fill: number) => Buffer.alloc(32, fill).toString("base64");

  function keychain(initial: Record<string, string> = {}) {
    const entries = new Map(Object.entries(initial));
    const save = vi.fn((service: string, password: string) => void entries.set(service, password));
    const openEntry = (service: string): KeyEntry => ({
      getPassword: () => entries.get(service) ?? null,
      setPassword: (password) => save(service, password),
    });
    return { entries, save, openEntry };
  }

  function writeKeyFile(value: string): void {
    mkdirSync(path.dirname(keyFile()), { recursive: true });
    writeFileSync(keyFile(), value + "\n", { mode: 0o600 });
  }

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-key-"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it("creates one key in the keychain, and gives the same one from then on", async () => {
    const { save, openEntry } = keychain();
    const key = await getOrCreateKey({ homedir: home, openEntry, hasData: () => false });
    expect(key).toHaveLength(32);
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).toEqual(key);
    expect(save).toHaveBeenCalledOnce();
    expect(existsSync(keyFile())).toBe(false);
  });

  it("gives two programs that start for the first time together the same key", async () => {
    const { save, openEntry } = keychain();
    const start = () => getOrCreateKey({ homedir: home, openEntry, hasData: () => false });
    const [one, other] = await Promise.all([start(), start()]);
    expect(other).toEqual(one);
    expect(save).toHaveBeenCalledOnce();
    expect(await start()).toEqual(one);
  });

  it("makes no key while another program is making one", async () => {
    const { save, openEntry } = keychain();
    mkdirSync(path.join(home, ".ctxfile"));
    const other = new Database(path.join(home, ".ctxfile", "memory.lock"));
    other.exec("BEGIN EXCLUSIVE");
    await expect(getOrCreateKey({ homedir: home, openEntry, patience: 50 })).rejects.toThrow("Try again");
    expect(save).not.toHaveBeenCalled();
    other.close();
    expect(await getOrCreateKey({ homedir: home, openEntry, patience: 50 })).toHaveLength(32);
  });

  it("carries the key over from the name ctxfile had before", async () => {
    const { entries, openEntry } = keychain({ "context-bridge": some(7) });
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).toEqual(Buffer.alloc(32, 7));
    expect(entries.get("ctxfile")).toBe(some(7));
  });

  it("never replaces the key while the keychain is locked", async () => {
    const save = vi.fn();
    const openEntry = (): KeyEntry => ({
      getPassword: () => {
        throw new Error("User interaction is not allowed.");
      },
      setPassword: save,
    });
    await expect(getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).rejects.toThrow("Unlock your keychain");
    expect(save).not.toHaveBeenCalled();
    expect(existsSync(keyFile())).toBe(false);
  });

  it("creates no new key when something is encrypted and its key is gone", async () => {
    const { save, openEntry } = keychain();
    await expect(getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).rejects.toThrow("key is missing");
    expect(save).not.toHaveBeenCalled();
    expect(existsSync(keyFile())).toBe(false);
  });

  it("keeps using the key file once a keychain turns up, since that file opens what is stored", async () => {
    writeKeyFile(some(3));
    const { save, openEntry } = keychain();
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).toEqual(Buffer.alloc(32, 3));
    expect(save).not.toHaveBeenCalled();
    expect(readFileSync(keyFile(), "utf8").trim()).toBe(some(3));
  });

  it("falls back to a file only the user can read when there is no keychain", async () => {
    const openEntry = () => Promise.reject(new Error("no keychain here"));
    const key = await getOrCreateKey({ homedir: home, openEntry, hasData: () => false });
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).toEqual(key);
    if (process.platform !== "win32") expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
  });

  it("takes the key that opens what is stored, not the first one it finds", async () => {
    writeKeyFile(some(3));
    const { openEntry } = keychain({ ctxfile: some(7) });
    const opensWith = (fill: number) => (key: Buffer) => key.equals(Buffer.alloc(32, fill));
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true, opens: opensWith(3) })).toEqual(Buffer.alloc(32, 3));
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true, opens: opensWith(7) })).toEqual(Buffer.alloc(32, 7));
    await expect(getOrCreateKey({ homedir: home, openEntry, hasData: () => true, opens: opensWith(1) })).rejects.toThrow("key is missing");
  });

  it("asks to unlock the keychain when only a key for something else is at hand", async () => {
    writeKeyFile(some(3));
    const locked = () => Promise.reject(new Error("User interaction is not allowed."));
    await expect(getOrCreateKey({ homedir: home, openEntry: locked, hasData: () => true, opens: () => false })).rejects.toThrow("Unlock your keychain");
  });

  it("refuses a damaged key instead of writing over it", async () => {
    const { save, openEntry } = keychain({ ctxfile: "c2hvcnQ=" });
    await expect(getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).rejects.toThrow("key is damaged");
    expect(save).not.toHaveBeenCalled();
  });
});
