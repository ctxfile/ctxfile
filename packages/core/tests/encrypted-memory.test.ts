import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decrypt, encrypt } from "../src/memory/crypto.js";
import { getOrCreateFileKey } from "../src/memory/keychain.js";
import { EncryptedMemoryStore } from "../src/memory/store.js";

describe("memory crypto", () => {
  const key = randomBytes(32);

  it("round-trips plaintext", () => {
    const blob = encrypt("secret architectural decision", key);
    expect(decrypt(blob, key)).toBe("secret architectural decision");
  });

  it("produces unique ciphertexts per call (fresh IV)", () => {
    expect(encrypt("same", key).ciphertext === encrypt("same", key).ciphertext).toBe(false);
  });

  it("fails closed with the wrong key", () => {
    const blob = encrypt("secret", key);
    expect(() => decrypt(blob, randomBytes(32))).toThrow();
  });

  it("rejects non-32-byte keys", () => {
    expect(() => encrypt("x", randomBytes(16))).toThrow(/32 bytes/);
  });
});

describe("EncryptedMemoryStore", () => {
  let dir: string;
  let store: EncryptedMemoryStore;
  const key = randomBytes(32);

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-memory-"));
    store = new EncryptedMemoryStore(path.join(dir, "memory.db"), key);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("remembers and recalls with agent isolation", () => {
    store.remember({ agentId: "researcher", kind: "fact", content: "API uses cursor pagination", provenance: "user" });
    store.remember({ agentId: "writer", kind: "fact", content: "tone should be direct", provenance: "user" });

    const research = store.recall("researcher", "pagination");
    expect(research).toHaveLength(1);
    expect(research[0]!.content).toBe("API uses cursor pagination");
    expect(research[0]!.provenance).toBe("user");
    expect(store.recall("researcher", "tone")).toHaveLength(0);
  });

  it("finds the newest first, even when two were stored in the same millisecond", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const content of ["first", "second", "third"]) store.remember({ agentId: "a", kind: "fact", content, provenance: "user" });
      expect(store.recall("a", "", 2).map(({ content }) => content)).toEqual(["third", "second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads and migrates legacy rows written without AAD (upgrade path)", () => {
    // A row as the pre-AAD version wrote it: ciphertext with no AAD binding.
    const id = "legacy-1";
    const legacyBlob = encrypt("a decision from before the upgrade", key);
    const seed = new Database(path.join(dir, "memory.db"));
    seed
      .prepare("INSERT INTO memories (id, agent_id, kind, blob, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, "researcher", "decision", JSON.stringify(legacyBlob), "user", new Date().toISOString());
    seed.close();

    // recall must still surface it (fall back to the no-AAD decrypt)...
    const found = store.recall("researcher", "upgrade");
    expect(found).toHaveLength(1);
    expect(found[0]!.content).toBe("a decision from before the upgrade");

    // ...and migrate it in place so it is now AAD-bound (plain decrypt fails).
    const check = new Database(path.join(dir, "memory.db"));
    const row = check.prepare("SELECT blob FROM memories WHERE id = ?").get(id) as { blob: string };
    check.close();
    expect(() => decrypt(JSON.parse(row.blob), key)).toThrow();
  });

  it("redacts secrets before storing and recalling", () => {
    store.remember({
      agentId: "a",
      kind: "fact",
      content: "deploy key is ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      provenance: "user",
    });
    const recalled = store.recall("a", "deploy");
    expect(recalled).toHaveLength(1);
    expect(recalled[0]!.content).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(recalled[0]!.content).toContain("[REDACTED:");
  });

  it("stores no plaintext on disk", () => {
    store.remember({ agentId: "a", kind: "decision", content: "SUPERSECRETPLAINTEXT", provenance: "agent:a" });
    const onDisk = () =>
      readdirSync(dir)
        .filter((name) => name.startsWith("memory.db"))
        .map((name) => ({ name, raw: readFileSync(path.join(dir, name)) }));
    const reader = new Database(path.join(dir, "memory.db"), { readonly: true });
    const row = reader.prepare("SELECT * FROM memories").get() as Record<string, unknown>;
    reader.close();
    expect(row.agent_id).toBe("a");
    expect(JSON.stringify(row)).not.toContain("SUPERSECRETPLAINTEXT");

    // While the store is open, what was just written lies in the write-ahead log.
    const open = onDisk();
    expect(open.find(({ name }) => name === "memory.db-wal")!.raw.includes(Buffer.from("agent:a"))).toBe(true);
    store.close();
    const closed = onDisk();
    expect(closed.find(({ name }) => name === "memory.db")!.raw.includes(Buffer.from("agent:a"))).toBe(true);
    for (const { raw } of [...open, ...closed]) expect(raw.includes(Buffer.from("SUPERSECRETPLAINTEXT"))).toBe(false);
    store = new EncryptedMemoryStore(path.join(dir, "memory.db"), key);
  });

  it("recall with wrong-key store exposes nothing", () => {
    store.remember({ agentId: "a", kind: "fact", content: "hidden", provenance: "user" });
    store.close();
    const wrong = new EncryptedMemoryStore(path.join(dir, "memory.db"), randomBytes(32));
    expect(wrong.recall("a", "")).toEqual([]);
    wrong.close();
    store = new EncryptedMemoryStore(path.join(dir, "memory.db"), key);
  });

  it("forgets by id", () => {
    const entry = store.remember({ agentId: "a", kind: "preference", content: "dark mode", provenance: "user" });
    expect(store.forget(entry.id)).toBe(true);
    expect(store.forget(entry.id)).toBe(false);
    expect(store.recall("a", "dark")).toEqual([]);
  });

  it("empty query recalls newest entries up to the limit", () => {
    for (let i = 0; i < 15; i += 1) {
      store.remember({ agentId: "a", kind: "fact", content: `fact ${i}`, provenance: "user" });
    }
    expect(store.recall("a", "", 10)).toHaveLength(10);
  });
});

describe("file key fallback", () => {
  it("creates a stable 32-byte key with 0600 permissions", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cb-key-"));
    const keyPath = path.join(dir, "memory.key");
    const first = getOrCreateFileKey(keyPath);
    const second = getOrCreateFileKey(keyPath);
    expect(first.length).toBe(32);
    expect(first.equals(second)).toBe(true);
    // POSIX permission bits aren't meaningful on Windows.
    if (process.platform !== "win32") {
      expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});
