import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyName } from "../src/memory/crypto.js";
import { getOrCreateKey, type KeyEntry } from "../src/memory/keychain.js";

// Every test brings its own keychain and home folder; the real ones are never opened.
describe("the key to encrypted memory", () => {
  let home: string;
  const keyFile = () => path.join(home, ".ctxfile", "memory.key");
  const some = (fill: number) => Buffer.alloc(32, fill).toString("base64");

  /** An entry goes by its service, plus its account if that isn't the one all versions so far used. What can't be
      read is null, as the keyring library has it: nothing tells it from an entry that isn't there. */
  function keychain(initial: Record<string, string> = {}) {
    const entries = new Map(Object.entries(initial));
    const denied = new Set<string>();
    const access = { locked: false };
    const save = vi.fn((name: string, password: string) => {
      if (access.locked) throw new Error("User interaction is not allowed.");
      entries.set(name, password);
    });
    const openEntry = (service: string, account = "memory-encryption-key"): KeyEntry => {
      const name = account === "memory-encryption-key" ? service : `${service}/${account}`;
      return {
        getPassword: () => (access.locked || denied.has(name) ? null : (entries.get(name) ?? null)),
        setPassword: (password) => save(name, password),
      };
    };
    return { entries, denied, access, save, openEntry };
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

  it("uses the key under the name ctxfile had before, and writes it nowhere else", async () => {
    const { save, openEntry } = keychain({ "context-bridge": some(7) });
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true })).toEqual(Buffer.alloc(32, 7));
    // The entry under today's name may hold another key that just can't be read.
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    { how: "gives nothing", read: () => null },
    {
      how: "fails",
      read: () => {
        throw new Error("User interaction is not allowed.");
      },
    },
  ])("never replaces the key while the keychain is locked and $how", async ({ read }) => {
    const save = vi.fn();
    const openEntry = (): KeyEntry => ({ getPassword: read, setPassword: save });
    const asked = getOrCreateKey({ homedir: home, openEntry, hasData: () => true });
    await expect(asked).rejects.toThrow("Unlock your keychain");
    await expect(asked).rejects.not.toThrow(/start over|memory\.db/);
    expect(save).not.toHaveBeenCalled();
    expect(existsSync(keyFile())).toBe(false);
  });

  it.each(["locked", "denied"] as const)("leaves a key alone that it can't read because it is %s, also where nothing is encrypted yet", async (refused) => {
    const { entries, denied, access, openEntry } = keychain({ ctxfile: some(7), "context-bridge": some(8) });
    if (refused === "locked") access.locked = true;
    else for (const name of entries.keys()) denied.add(name);
    const key = await getOrCreateKey({ homedir: home, openEntry, hasData: () => false });
    expect(key).toHaveLength(32);
    expect([entries.get("ctxfile"), entries.get("context-bridge")]).toEqual([some(7), some(8)]);
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true, opens: (one) => one.equals(key) })).toEqual(key);
  });

  it("remembers that there is a key in the keychain, but nothing of the key itself", async () => {
    const { entries, access, save, openEntry } = keychain();
    const key = await getOrCreateKey({ homedir: home, openEntry });
    const notes = readdirSync(path.join(home, ".ctxfile")).filter((name) => name !== "memory.lock");
    expect(notes).toHaveLength(1);
    const note = path.join(home, ".ctxfile", notes[0] ?? "");
    expect(readFileSync(note, "utf8")).not.toMatch(new RegExp(`${key.toString("base64").slice(0, 12).replace(/[+/]/g, ".")}|${key.toString("hex").slice(0, 12)}`));
    if (process.platform !== "win32") expect(statSync(note).mode & 0o777).toBe(0o600);
    // So a locked keychain isn't taken for an empty one, and gets no second key.
    access.locked = true;
    await getOrCreateKey({ homedir: home, openEntry });
    access.locked = false;
    expect([...entries.values()]).toEqual([key.toString("base64")]);
    expect(save).toHaveBeenCalledOnce();
    expect(existsSync(keyFile())).toBe(true);
  });

  it("finds a key by the name that a store keeps, when the note about it is gone", async () => {
    const { openEntry } = keychain();
    const key = await getOrCreateKey({ homedir: home, openEntry });
    rmSync(path.join(home, ".ctxfile"), { recursive: true });
    expect(await getOrCreateKey({ homedir: home, openEntry, hasData: () => true, names: () => [keyName(key)] })).toEqual(key);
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
