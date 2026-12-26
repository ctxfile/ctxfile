import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createVault, fetchVaultMeta, unlockVault } from "ctxfile";
import { afterEach, describe, expect, it } from "vitest";
import { loadRelayConfig, type RelayConfigOverrides } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";
import { operator } from "./support/operator.js";

/** Who may put a vault on somebody's relay: whoever the operator invited, unless they opened it to everyone. */

const HOUR = 3_600_000;
let dir: string;
let ctx: RelayContext;
let relay: RunningRelay;

async function start(overrides: RelayConfigOverrides = {}, env: NodeJS.ProcessEnv = {}): Promise<void> {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-reg-"));
  ctx = createRelayContext(loadRelayConfig({ dataDir: dir, port: 0, ...overrides }, env));
  relay = await startRelay(ctx);
}
afterEach(async () => {
  await relay.close();
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const PASSPHRASE = "a-long-test-passphrase";
const create = (invite?: string, more: { folder?: string; fetchImpl?: typeof fetch } = {}) =>
  createVault({
    relayUrl: relay.publicUrl, name: "mine", mode: "standard", passphrase: PASSPHRASE,
    kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dir, more.folder ?? "", "vault.json"), invite, fetchImpl: more.fetchImpl,
  });
const refusal = /403.*vaults invite.*CTXFILE_VAULT_INVITE/;

describe("a new vault on a relay", () => {
  it("is not for strangers unless the operator says so", async () => {
    await start();
    await expect(create()).rejects.toThrow(refusal);
    await expect(create("ctxi_made-up")).rejects.toThrow(refusal);
    expect(ctx.db.listVaults()).toEqual([]);
  });

  it.each(["", "Open", "yes", "closed"])("is not open to everyone with the setting %j", async (setting) => {
    await start({}, { CTXFILE_RELAY_REGISTRATION: setting });
    await expect(create()).rejects.toThrow(refusal);
  });

  it("can still be open to everyone where the operator chose that", async () => {
    await start({}, { CTXFILE_RELAY_REGISTRATION: "open" });
    await create();
    expect(ctx.db.listVaults()).toHaveLength(1);
  });

  it("takes an invite, and each invite makes one vault", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const { config } = await create(invite);
    expect(await fetchVaultMeta(fetch, relay.publicUrl, config.token)).toMatchObject({ name: "mine" });

    await expect(create(invite)).rejects.toThrow(refusal);
    expect(ctx.db.listVaults()).toHaveLength(1);
    expect(ctx.db.auditRows(config.vaultId).at(-1)).toMatchObject({ actor: "invite", action: "vault.create" });
  });

  it("takes the invite that the operator's command prints, for the hours they chose", async () => {
    await start();
    const day = await operator("vaults", "invite", "--data-dir", dir);
    expect(day.told).toMatch(/one vault, within 24 hours/);
    await create(day.out.trim());

    const short = await operator("vaults", "invite", "--data-dir", dir, "--hours", "2");
    expect(short.told).toMatch(/within 2 hours/);
    expect(ctx.db.inviteHolds(short.out.trim(), Date.now() + 1.9 * HOUR)).toBe(true);
    expect(ctx.db.inviteHolds(short.out.trim(), Date.now() + 2.1 * HOUR)).toBe(false);

    const wrong = await operator("vaults", "invite", "--data-dir", dir, "--hours", "soon");
    expect(wrong).toMatchObject({ out: "", failed: true });
    expect(wrong.told).toMatch(/--hours must be a number from 1 to 168/);
  });

  it("is made once when an invite is used twice at the same moment", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const results = await Promise.allSettled([create(invite), create(invite), create(invite)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(ctx.db.listVaults()).toHaveLength(1);
  });

  it("is made once when two people use an invite at the same moment", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const results = await Promise.allSettled(["a", "b", "c"].map((folder) => create(invite, { folder })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(ctx.db.listVaults()).toHaveLength(1);
  });

  it("does not take an invite that has expired", async () => {
    await start();
    await expect(create(ctx.db.createVaultInvite(Date.now() - 1))).rejects.toThrow(refusal);
  });

  it("does not use up the invite when the request was incomplete", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const incomplete = await fetch(`${relay.publicUrl}/v1/vaults`, { method: "POST", headers: { authorization: `Bearer ${invite}` }, body: '{"name":"x"}' });
    expect(incomplete.status).toBe(400);
    await create(invite);
  });

  it("is all that an invite gives, and a vault's own token is no invite", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    for (const route of ["/v1/vaults/me", "/v1/blobs", "/v1/audit", "/mcp"]) {
      expect((await fetch(`${relay.publicUrl}${route}`, { headers: { authorization: `Bearer ${invite}` } })).status).toBe(401);
    }
    const { config } = await create(invite);
    await expect(create(config.token)).rejects.toThrow(refusal);
    // Nothing in the database can be used as an invite.
    const stored = JSON.stringify(ctx.db.db.prepare("SELECT * FROM vault_invites").all());
    expect(stored).not.toContain(invite);
  });
});

describe("a connection that breaks while a vault is made for an invite", () => {
  /** The connection breaks at one request, before it arrives or before its answer does. */
  const breaksAt = (route: string, arrives: boolean): typeof fetch => async (input, init) => {
    if (!String(input).endsWith(route)) return fetch(input, init);
    if (arrives) await fetch(input, init);
    throw new TypeError("fetch failed");
  };
  const moments: [string, typeof fetch][] = [
    ["before the relay hears of it", breaksAt("/v1/vaults", false)],
    ["before the relay's answer arrives", breaksAt("/v1/vaults", true)],
    ["before the relay has the key", breaksAt("/enroll-key", false)],
    ["after the relay has the key", breaksAt("/enroll-key", true)],
  ];

  it.each(moments)("%s, costs nothing: the same command finishes it", async (_when, fetchImpl) => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    for (let run = 0; run < 2; run += 1) {
      await expect(create(invite, { fetchImpl })).rejects.toThrow(/could not be reached.*run the same command again/i);
      expect(existsSync(path.join(dir, "vault.json"))).toBe(false);
    }

    const { config } = await create(invite);
    const [vault, ...others] = ctx.db.listVaults();
    expect(others).toEqual([]);
    expect(vault!.id).toBe(config.vaultId);
    expect(Buffer.from(ctx.keyring.unwrap(vault!.wrapped_data_key_b64!))).toEqual(Buffer.from(await unlockVault(config, PASSPHRASE)));
    expect(readdirSync(dir).filter((file) => file.startsWith("vault.json"))).toEqual(["vault.json"]);
    await expect(create(invite)).rejects.toThrow(refusal);
  });

  /** Asks for a vault as a client does, with a word that only this client knows. */
  const ask = async (invite: string, requestId?: unknown) => {
    const response = await fetch(`${relay.publicUrl}/v1/vaults`, {
      method: "POST",
      headers: { authorization: `Bearer ${invite}` },
      body: JSON.stringify({ name: "x", mode: "strict", salt_b64: "c2FsdA==", wrapped_passphrase_b64: "x", wrapped_recovery_b64: "y", request_id: requestId }),
    });
    return { status: response.status, ...((await response.json()) as { vault_id?: string; token?: string }) };
  };
  const mine = "a".repeat(32);

  it("lets only the one who began it begin again", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const first = await ask(invite, mine);
    expect(first.status).toBe(200);
    for (const other of [undefined, "", "b".repeat(32), 7]) expect((await ask(invite, other)).status).toBe(403);
    expect(ctx.db.getVault(first.vault_id!)).not.toBeNull();

    const again = await ask(invite, mine);
    expect(again.status).toBe(200);
    expect(ctx.db.getVault(first.vault_id!)).toBeNull();
    expect(ctx.db.resolveToken(first.token!)).toBeNull();
    expect(ctx.db.resolveToken(again.token!)).toMatchObject({ vault_id: again.vault_id });
    expect(ctx.db.auditRows(first.vault_id!).map((r) => [r.actor, r.action])).toEqual([["invite", "vault.delete"], ["invite", "vault.create"]]);
    const stored = JSON.stringify(ctx.db.db.prepare("SELECT * FROM invited_vaults").all());
    for (const secret of [mine, invite]) expect(stored).not.toContain(secret);
  });

  it("is not begun again with a word that others could guess", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    expect((await ask(invite, "short")).status).toBe(200);
    expect((await ask(invite, "short")).status).toBe(403);
  });

  const uses: [string, (vaultId: string) => unknown][] = [
    ["a record", (id) => ctx.db.putBlob(id, "b".repeat(32), { id: "b".repeat(32), version: 1, deleted: false }, new Uint8Array(1))],
    ["a second device", (id) => ctx.db.createToken(id, "device-2", ["read:context"])],
    ["an approval key", (id) => ctx.db.addApproverKey(id, "k", "p", "device-1")],
  ];
  it.each(uses)("does not touch a vault that is in use already: %s", async (_what, use) => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const { vault_id: id } = await ask(invite, mine);
    use(id!);
    expect((await ask(invite, mine)).status).toBe(403);
    expect(ctx.db.listVaults().map((v) => v.id)).toEqual([id]);
  });

  it("does not make the invite good for longer, or for a second vault after the first was deleted", async () => {
    await start();
    const invite = ctx.db.createVaultInvite(Date.now() + HOUR);
    const { vault_id: id } = await ask(invite, mine);
    const expires = (at: number) => ctx.db.db.prepare("UPDATE invited_vaults SET expires_at = ?").run(at);
    expires(Date.now() - 1);
    expect((await ask(invite, mine)).status).toBe(403);
    expires(Date.now() + HOUR);
    ctx.db.deleteVault(id!, "device-1");
    expect((await ask(invite, mine)).status).toBe(403);
  });
});

it("a vault made while the relay was open keeps working after it closes", async () => {
  await start({ registration: "open" });
  const { config } = await create();
  await relay.close();
  ctx.db.close();
  ctx = createRelayContext(loadRelayConfig({ dataDir: dir, port: 0 }, {}));
  relay = await startRelay(ctx);
  expect(ctx.config.registration).toBe("closed");
  expect(await fetchVaultMeta(fetch, relay.publicUrl, config.token)).toMatchObject({ name: "mine" });
});
