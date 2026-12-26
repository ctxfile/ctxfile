import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createVault, fetchVaultMeta } from "ctxfile";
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

const create = (invite?: string) =>
  createVault({
    relayUrl: relay.publicUrl, name: "mine", mode: "standard", passphrase: "a-long-test-passphrase",
    kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dir, "vault.json"), invite,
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
