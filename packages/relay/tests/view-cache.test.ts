import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createVault, type VaultConfig } from "ctxfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";
import { cachedVaults, clearViewCache, loadView, writeSession } from "../src/vault-view.js";

/** Decrypted records are kept for a minute to answer the next call sooner, and then they are gone. */

let dir: string;
let ctx: RelayContext;
let relay: RunningRelay;
let vault: VaultConfig;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-cache-"));
  ctx = createRelayContext(loadRelayConfig({ dataDir: dir, port: 0, registration: "open" }, {}));
  relay = await startRelay(ctx);
  ({ config: vault } = await createVault({
    relayUrl: relay.publicUrl, name: "cache", mode: "standard", passphrase: "a-long-test-passphrase",
    kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dir, "vault.json"),
  }));
  clearViewCache();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await relay.close();
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const row = () => ctx.db.getVault(vault.vaultId)!;
const read = () => loadView(ctx.db, ctx.keyring, row());
const save = (id: string) =>
  writeSession(ctx.db, ctx.keyring, row(), {
    harness: "cursor", session_id: id, door: "save_session", summary: "x", key_decisions: [], files_touched: [], open_items: [],
    thread_title: "Launch", handoff: false, gotchas: [], artifacts: [],
  });

describe("decrypted records in memory", () => {
  it("are gone after a minute, also when nobody asks again", async () => {
    await save("a");
    await read();
    expect(cachedVaults()).toEqual([vault.vaultId]);
    await vi.advanceTimersByTimeAsync(59_000);
    await read();
    expect(cachedVaults()).toEqual([vault.vaultId]);
    // The minute counts from when they were decrypted, not from the last call.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cachedVaults()).toEqual([]);
  });

  it("go with the vault when an operator deletes it from the command line", async () => {
    await save("a");
    await read();
    ctx.db.deleteVault(vault.vaultId, "cli");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cachedVaults()).toEqual([]);
  });

  it("are not dropped early by the clock of the records they replaced", async () => {
    await save("a");
    await read();
    await vi.advanceTimersByTimeAsync(30_000);
    await save("b");
    expect((await read()).sessions).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cachedVaults()).toEqual([vault.vaultId]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cachedVaults()).toEqual([]);
  });

  it("do not outlive the server that read them", async () => {
    await save("a");
    await read();
    await relay.close();
    expect(cachedVaults()).toEqual([]);
  });
});
