import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { getOrCreateKey, type KeyOptions } from "../src/memory/keychain.js";
import { openEncryptedStores, type EncryptedStores } from "../src/memory/stores.js";
import { PlaybookLibrary } from "../src/prompts/library.js";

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

  it("lists the newest playbook first, even when two were stored in the same millisecond", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const stores = openEncryptedStores(dir, () => Promise.resolve(key));
    try {
      const library = await stores.playbooks();
      for (const title of ["first", "second", "third"]) library.add({ title, prompt: "Run the checks", provenance: "test" });
      expect(library.list().map(({ title }) => title)).toEqual(["third", "second", "first"]);
      expect(stores.playbookTitles().map(({ title }) => title)).toEqual(["third", "second", "first"]);
    } finally {
      vi.useRealTimers();
      stores.close();
    }
  });

  it("asks for the key once when several tools need it at the same moment", async () => {
    const getKey = vi.fn(() => Promise.resolve(key));
    const stores = openEncryptedStores(dir, getKey);
    const [first, , second] = await Promise.all([stores.memory(), stores.playbooks(), stores.memory()]);
    expect(getKey).toHaveBeenCalledOnce();
    expect(first).toBe(second);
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

  it.each([
    { how: "gives nothing", read: () => null },
    {
      how: "fails",
      read: () => {
        throw new Error("User interaction is not allowed.");
      },
    },
  ])("never opens a store with a key that can't read it, so nothing seems forgotten, when the keychain is locked and $how", async ({ read }) => {
    const home = path.join(dir, "home");
    const inKeychain = Buffer.alloc(32, 7);
    let locked = false;
    const getKey = (options: KeyOptions) =>
      getOrCreateKey({
        ...options,
        homedir: home,
        openEntry: () => ({ getPassword: () => (locked ? read() : inKeychain.toString("base64")), setPassword: () => {} }),
      });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const use = async <T>(folder: string, work: (stores: EncryptedStores) => Promise<T>): Promise<T> => {
      const stores = openEncryptedStores(path.join(dir, folder), getKey);
      try {
        return await work(stores);
      } finally {
        stores.close();
      }
    };
    const remember = (folder: string) => use(folder, async (stores) => (await stores.memory()).remember(fact));
    const recalled = (folder: string) => use(folder, async (stores) => (await stores.memory()).recall("claude", "").map(({ content }) => content));

    await remember("usual");
    locked = true;
    await remember("elsewhere"); // makes a key file, as on a computer without a keychain
    await expect(recalled("usual")).rejects.toThrow("Unlock your keychain");
    await expect(remember("usual")).rejects.toThrow("Unlock your keychain");
    expect(await recalled("elsewhere")).toEqual([fact.content]);
    locked = false;
    expect(await recalled("usual")).toEqual([fact.content]);
    expect(await recalled("elsewhere")).toEqual([fact.content]);
    vi.restoreAllMocks();
  });

  describe("used by two programs, of which only one can use the keychain", () => {
    const kinds = {
      memory: {
        write: async (stores: EncryptedStores, text: string) => (await stores.memory()).remember({ ...fact, content: text }).id,
        remove: async (stores: EncryptedStores, id: string) => (await stores.memory()).forget(id),
        read: async (stores: EncryptedStores) => ((await stores.savedMemory())?.recall("claude", "") ?? []).map(({ content }) => content).sort(),
      },
      playbooks: {
        write: async (stores: EncryptedStores, text: string) => (await stores.playbooks()).add({ title: text, prompt: text, provenance: "test" }).id,
        remove: async (stores: EncryptedStores, id: string) => (await stores.playbooks()).remove(id),
        read: async (stores: EncryptedStores) => ((await stores.savedPlaybooks())?.list() ?? []).map(({ prompt }) => prompt).sort(),
      },
    };
    let entries: Map<string, string>;
    let opened: EncryptedStores[];
    const program = (keychain: boolean, folder = "data") => {
      const stores = openEncryptedStores(path.join(dir, folder), (options: KeyOptions) =>
        getOrCreateKey({
          ...options,
          homedir: path.join(dir, "home"),
          openEntry: (service, account) => ({
            getPassword: () => (keychain ? (entries.get(`${service}/${account}`) ?? null) : null),
            setPassword: (password) => {
              if (!keychain) throw new Error("User interaction is not allowed.");
              entries.set(`${service}/${account}`, password);
            },
          }),
        })
      );
      opened.push(stores);
      return stores;
    };

    beforeEach(() => {
      entries = new Map();
      opened = [];
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      for (const stores of opened) stores.close();
      vi.restoreAllMocks();
    });

    it.each(["memory", "playbooks"] as const)("keeps one key for all %s, also after the last entry was removed", async (kind) => {
      const { write, remove, read } = kinds[kind];
      const [desktop, background] = [program(true), program(false)];
      await remove(desktop, await write(desktop, "gone"));
      await write(background, "from the background");
      expect(await read(desktop)).toEqual(["from the background"]);
      await write(desktop, "from the desktop");
      for (const stores of [desktop, background, program(true), program(false)]) {
        expect(await read(stores)).toEqual(["from the background", "from the desktop"]);
      }
    });

    it("never writes with a second key when both opened the empty store before", async () => {
      const [desktop, background] = [program(true), program(false)];
      const [ours, theirs] = [await desktop.memory(), await background.memory()];
      ours.remember({ ...fact, content: "first" });
      expect(() => theirs.remember({ ...fact, content: "second" })).toThrow("Try again");
      await expect(kinds.memory.write(background, "second")).rejects.toThrow("Unlock your keychain");
      expect(await kinds.memory.read(desktop)).toEqual(["first"]);
    });

    it.each(["memory", "playbooks"] as const)("brings %s together that an earlier version wrote with two keys", async (kind) => {
      const { write, read } = kinds[kind];
      await write(program(true, "one"), "from the desktop");
      const elsewhere = program(false, "two");
      await write(elsewhere, "from the background");
      const file = kind === "memory" ? "memory.db" : "playbooks.db";
      const db = new Database(path.join(dir, "one", file));
      db.prepare("ATTACH ? AS two").run(path.join(dir, "two", file));
      db.exec(`INSERT INTO ${kind === "memory" ? "memories" : "playbooks"} SELECT * FROM two.${kind === "memory" ? "memories" : "playbooks"}`);
      db.close();
      expect(await read(program(true, "one"))).toEqual(["from the background", "from the desktop"]);
      rmSync(path.join(dir, "home", ".ctxfile", "memory.key"));
      expect(await read(program(true, "one"))).toEqual(["from the background", "from the desktop"]);
    });

    it("finds the key when only the data folder is left of ctxfile's files", async () => {
      await kinds.memory.write(program(true), "kept");
      rmSync(path.join(dir, "home"), { recursive: true });
      expect(await kinds.memory.read(program(true))).toEqual(["kept"]);
    });
  });

  it("opens each store with its own key when an earlier version used two", async () => {
    const other = Buffer.alloc(32, 6);
    const first = openEncryptedStores(dir, () => Promise.resolve(key));
    (await first.memory()).remember(fact);
    first.close();
    const second = new PlaybookLibrary(path.join(dir, "playbooks.db"), other);
    second.add({ title: "Release", prompt: "Run the checks", provenance: "test" });
    second.close();
    const stores = openEncryptedStores(dir, ({ opens }) => Promise.resolve([key, other].find((one) => opens?.(one))!));
    expect((await stores.memory()).recall("claude", "")).toHaveLength(1);
    expect((await stores.playbooks()).list()).toHaveLength(1);
    stores.close();
  });

  it("still opens a store that has one damaged entry", async () => {
    const stores = openEncryptedStores(dir, () => Promise.resolve(key));
    const memory = await stores.memory();
    const damaged = memory.remember(fact);
    memory.remember({ ...fact, content: "We use SQLite" });
    stores.close();
    const db = new Database(path.join(dir, "memory.db"));
    db.prepare("UPDATE memories SET blob = 'x' WHERE id = ?").run(damaged.id);
    db.close();
    const again = openEncryptedStores(dir, ({ opens }) => (opens?.(key) ? Promise.resolve(key) : Promise.reject(new Error("wrong key"))));
    expect((await again.memory()).recall("claude", "").map(({ content }) => content)).toEqual(["We use SQLite"]);
    again.close();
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
