import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpRelayStore } from "../src/sync/http-relay.js";
import { addPushTarget } from "../src/sync/push-targets.js";
import { createVault, deleteVault, enrollApprovalKey, fetchApproverKeyIds, type VaultConfig } from "../src/sync/vault.js";

/** What the user reads when a relay says no. */

const RELAY = "https://relay.example.com";
const vault: VaultConfig = { relayUrl: RELAY, vaultId: "v1", name: "home", mode: "standard", token: "t" };
const answers = (status: number, body: string): typeof fetch => async () => new Response(body, { status });

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), "cb-refusal-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const requests: [string, (relay: typeof fetch) => Promise<unknown>][] = [
  [
    "creating a vault",
    (fetchImpl) =>
      createVault({ relayUrl: RELAY, name: "home", mode: "strict", passphrase: "a-long-test-passphrase", kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dir, "vault.json"), fetchImpl }),
  ],
  ["syncing", (fetchImpl) => new HttpRelayStore(RELAY, "t", { fetchImpl }).list()],
  ["enrolling a key", (fetchImpl) => enrollApprovalKey(vault, { keyId: "k", publicKey: "p" }, fetchImpl)],
  ["reading the keys", (fetchImpl) => fetchApproverKeyIds(vault, fetchImpl)],
  ["deleting a vault", (fetchImpl) => deleteVault(vault, fetchImpl)],
  ["adding a push target", (fetchImpl) => addPushTarget(vault, { kind: "webhook", url: "https://hook.example.com" }, fetchImpl)],
];

describe.each(requests)("a relay that refuses %s", (_name, request) => {
  it("is quoted in its own words, not as raw JSON", async () => {
    const refused = request(answers(403, JSON.stringify({ error: "a new vault here needs an invite" })));
    await expect(refused).rejects.toThrow(/^the relay refused this \(403\): a new vault here needs an invite$/);
  });

  it("is not quoted when something else answers at its address", async () => {
    const refused = request(answers(502, "<html><h1>Bad gateway velvet</h1></html>"));
    await expect(refused).rejects.toThrow(/^the relay answered 502 to \/v1\/[\w/-]+$/);
  });

  it("can't write to the terminal, or without end", async () => {
    const error: unknown = await request(answers(400, JSON.stringify({ error: "\u001b[2Jno\u202e" + "x".repeat(5_000) }))).catch((reason: unknown) => reason);
    expect((error as Error).message).toMatch(/^the relay refused this \(400\): \[2Jno x+$/);
    expect((error as Error).message.length).toBeLessThan(400);
  });
});
