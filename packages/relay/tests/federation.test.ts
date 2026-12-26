import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createVault,
  deriveBlobId,
  encryptBlob,
  ingestInputSchema,
  IngestStore,
  openVaultSync,
  type SessionSyncPayload,
  type SyncPayload,
  type ThreadSyncPayload,
  type VaultConfig,
} from "ctxfile";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { redeemFederatedGrant, threadForPartner } from "../src/federation.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";
import type { FederationGrantDoc } from "../src/org.js";
import { loadVaultPayloads, loadView, unwrapDataKey, writeSession } from "../src/vault-view.js";

/**
 * What another organization sends is imported next to a vault's own records,
 * never over them: only what came from the same vault before is updated.
 */

const PASSPHRASE = "a-long-test-passphrase";

interface Hub {
  ctx: RelayContext;
  relay: RunningRelay;
  vault: VaultConfig;
  desk: IngestStore;
  dirs: string[];
}
const hubs: Hub[] = [];
const root = "/desk/project";

async function openHub(orgId: string): Promise<Hub> {
  const dirs = [mkdtempSync(path.join(os.tmpdir(), "cb-fed-")), mkdtempSync(path.join(os.tmpdir(), "cb-fed-desk-"))];
  const ctx = createRelayContext(loadRelayConfig({ dataDir: dirs[0], port: 0, orgId, registration: "open" }, {}));
  const relay = await startRelay(ctx);
  const { config } = await createVault({
    relayUrl: relay.publicUrl,
    name: `${orgId}-vault`,
    mode: "standard",
    passphrase: PASSPHRASE,
    kdf: { opsLimit: 1, memLimit: 8192 },
    configPath: path.join(dirs[1] as string, "vault.json"),
  });
  const hub = { ctx, relay, vault: config, desk: new IngestStore(path.join(dirs[1] as string, "ingest.db")), dirs };
  hubs.push(hub);
  return hub;
}

let home: Hub;
beforeEach(async () => {
  home = await openHub("org-home");
});
afterEach(async () => {
  for (const { ctx, relay, desk, dirs } of hubs.splice(0)) {
    await relay.close();
    ctx.db.close();
    desk.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

const vaultRow = (hub: Hub) => hub.ctx.db.getVault(hub.vault.vaultId)!;
const all = (hub: Hub): Promise<SyncPayload[]> => loadVaultPayloads(hub.ctx.db, unwrapDataKey(hub.ctx.keyring, vaultRow(hub)), vaultRow(hub));
const sessions = async (hub: Hub) => (await all(hub)).filter((p): p is SessionSyncPayload => p.kind === "session");
const session = async (hub: Hub, id: string) => (await sessions(hub)).find((s) => s.session_id === id);
const summaries = async (hub: Hub) => (await loadView(hub.ctx.db, hub.ctx.keyring, vaultRow(hub))).sessions.map((s) => `${s.threadTitle}: ${s.summary}`).sort();

const saves = (hub: Hub, id: string, thread: string, summary: string, transcript?: string) =>
  writeSession(hub.ctx.db, hub.ctx.keyring, vaultRow(hub), {
    harness: "cursor", session_id: id, door: "save_session", summary, key_decisions: [], files_touched: [], open_items: [],
    thread_title: thread, handoff: false, gotchas: [], artifacts: [], transcript,
  });

/** Saves on the computer itself; the relay knows nothing of it before the next sync. */
const deskSaves = (hub: Hub, id: string, thread: string, summary: string, at: number) =>
  hub.desk.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "cursor" }, session: { session_id: id, summary, thread } }), at, "save_session");
const deskSyncs = async (hub: Hub) => (await openVaultSync(hub.vault, PASSPHRASE, hub.desk, root)).sync();
const deskRemoves = (hub: Hub, id: string, at: number) => expect(hub.desk.remove(root, hub.desk.list(root).find((s) => s.sessionId === id)!.id, at)).toBe(true);
const deskMarks = (hub: Hub, title: string, isPrivate: boolean, at: number) =>
  expect(hub.desk.setThreadPrivate(root, hub.desk.listThreads(root).find((t) => t.title === title)!.id, isPrivate, at)).toBe(true);
const onDesk = (hub: Hub) => hub.desk.list(root).map((s) => `${s.threadTitle}: ${s.summary}`).sort();

/** Allows another organization to fetch a thread. */
async function issue(from: Hub, to: Hub, title: string): Promise<string> {
  from.ctx.db.trustOrg(to.ctx.org.orgId, to.ctx.org.publicKeyPem);
  const response = await fetch(`${from.relay.publicUrl}/v1/federation/grants`, {
    method: "POST",
    headers: { authorization: `Bearer ${from.vault.token}`, "content-type": "application/json" },
    body: JSON.stringify({ thread: title, audience_org: to.ctx.org.orgId }),
  });
  return ((await response.json()) as { grant_b64: string }).grant_b64;
}
const redeem = (hub: Hub, grantB64: string, fetchImpl?: typeof fetch) =>
  redeemFederatedGrant({ db: hub.ctx.db, keyring: hub.ctx.keyring, org: hub.ctx.org, grantB64, targetVaultId: hub.vault.vaultId, fetchImpl });

const NOW = Date.now();
const theirs = (id: string, summary: string, more: Partial<SessionSyncPayload> = {}): SessionSyncPayload => ({
  kind: "session", harness: "cursor", harness_version: null, session_id: id, door: "save_session", started_at: null, ended_at: null,
  summary, key_decisions: [], files_touched: [], open_items: [], thread_title: "Launch", continues_from: null, handoff: false, state: null,
  gotchas: [], artifacts: [], suggested_first_prompt: null, transcript: null, trigger: "manual",
  ingested_at: NOW, updated_at: NOW + 60_000, revision: 1, deleted: false, ...more,
});
const thread = (more: Partial<ThreadSyncPayload> = {}): ThreadSyncPayload => ({
  kind: "thread", title: "Launch", status: "active", tags: ["theirs"], created_at: NOW, last_active: NOW + 60_000, deleted: false, ...more,
});

/** Redeems a grant for thread Launch from a partner whose hub answers with these records. */
function imports(records: unknown[], from: Partial<FederationGrantDoc> = {}, title = "Launch") {
  const doc: FederationGrantDoc = {
    gid: "g-1", issuer_org: "org-partner", issuer_url: "https://partner.example", audience_org: "org-home", vault_id: "partner-vault",
    thread_title: title, permission: "read", exp: Date.now() + 60_000, ...from,
  };
  return redeemFederatedGrant({
    db: home.ctx.db,
    keyring: home.ctx.keyring,
    org: home.ctx.org,
    grantB64: Buffer.from(JSON.stringify({ doc, sig: "" })).toString("base64url"),
    targetVaultId: home.vault.vaultId,
    fetchImpl: async () => Response.json({ thread_title: title, permission: "read", payloads: records }),
  });
}

describe("importing a partner's thread", () => {
  it("leaves a session alone that has the same id in another thread, and keeps both", async () => {
    await saves(home, "s-1", "Payroll", "Our own numbers.", "USER: salaries");
    const before = await session(home, "s-1");

    expect(await imports([thread(), theirs("s-1", "Their launch plan.")])).toMatchObject({ thread: "Launch", imported: 2, skipped: 0 });

    expect(await session(home, "s-1")).toEqual(before);
    expect(await summaries(home)).toEqual(["Launch: Their launch plan.", "Payroll: Our own numbers."]);
    expect((await sessions(home)).find((s) => s.thread_title === "Launch")?.transcript).toBeNull();
  });

  it("does not let the partner rewrite our sessions or our thread of the same name", async () => {
    await saves(home, "s-1", "Launch", "Our launch plan.");
    const ours = (await all(home)).find((p) => p.kind === "thread");

    await imports([thread({ title: "LAUNCH", status: "archived" }), theirs("s-1", "Rewritten.")]);

    expect((await session(home, "s-1"))?.summary).toBe("Our launch plan.");
    expect((await all(home)).find((p) => p.kind === "thread")).toEqual(ours);
    expect(await summaries(home)).toEqual(["Launch: Our launch plan.", "Launch: Rewritten."]);
  });

  it("updates what came from the same vault before, and nothing that came from another", async () => {
    await imports([thread(), theirs("s-1", "Draft.")]);
    expect(await imports([thread(), theirs("s-1", "Draft.")])).toMatchObject({ imported: 0, skipped: 0 });
    await imports([thread({ last_active: NOW + 90_000, tags: ["new"] }), theirs("s-1", "Final.", { updated_at: NOW + 90_000 })]);
    expect(await summaries(home)).toEqual(["Launch: Final."]);
    expect((await all(home)).find((p) => p.kind === "thread")).toMatchObject({ tags: ["new"] });

    // Another vault that calls itself the same organization.
    await imports([theirs("s-1", "Not theirs.", { updated_at: NOW + 120_000 })], { vault_id: "another-vault" });
    expect(await summaries(home)).toEqual(["Launch: Final.", "Launch: Not theirs."]);
    // Whoever writes a grant can put any names in it, but not answer at the partner's address.
    await imports([theirs("s-1", "", { updated_at: NOW + 130_000, deleted: true })], { issuer_url: "https://elsewhere.example" });
    expect(await summaries(home)).toEqual(["Launch: Final.", "Launch: Not theirs."]);
    // A slash at the end is the same address.
    await imports([theirs("s-1", "Final, really.", { updated_at: NOW + 140_000 })], { issuer_url: "https://partner.example/" });
    expect(await summaries(home)).toEqual(["Launch: Final, really.", "Launch: Not theirs."]);
  });

  it("keeps what we changed or deleted since, and still takes news that got an id of its own", async () => {
    await imports([theirs("edited", "Draft."), theirs("gone", "To be deleted here.")]);
    await deskSyncs(home);
    const here = (id: string) => home.desk.list(root).find((s) => s.sessionId.startsWith(`${id}~`))!.sessionId;
    deskSaves(home, here("edited"), "Launch", "Our notes on it.", NOW + 70_000);
    deskRemoves(home, here("gone"), NOW + 70_000);
    await deskSyncs(home);

    await imports([theirs("edited", "Second draft.", { updated_at: NOW + 80_000 }), theirs("gone", "Still here.", { updated_at: NOW + 80_000 })]);
    expect(await summaries(home)).toEqual(["Launch: Our notes on it.", "Launch: Second draft."]);
    await imports([theirs("edited", "Third draft.", { updated_at: NOW + 85_000 })]);
    expect(await summaries(home)).toEqual(["Launch: Our notes on it.", "Launch: Third draft."]);
    await imports([theirs("edited", "", { updated_at: NOW + 88_000, deleted: true })]);
    expect(await summaries(home)).toEqual(["Launch: Our notes on it."]);
  });

  it("does not delete anything the partner did not send", async () => {
    await saves(home, "s-1", "Launch", "Our launch plan.");
    await imports([thread({ deleted: true }), theirs("s-1", "", { deleted: true }), theirs("s-2", "", { deleted: true })]);
    expect(await summaries(home)).toEqual(["Launch: Our launch plan."]);
    expect(await sessions(home)).toHaveLength(1);
    expect((await all(home)).find((p) => p.kind === "thread")).toMatchObject({ deleted: false });
  });

  it("takes only the granted thread, in readable form, and never a private mark, memory or tasks", async () => {
    const answer = await imports([
      thread({ private: false, private_at: NOW + 999_999 }),
      thread({ title: "Payroll" }),
      theirs("other", "From elsewhere.", { thread_title: "Payroll" }),
      theirs("loose", "From nowhere.", { thread_title: null }),
      theirs("late", "From the year 9999.", { updated_at: 9e15 }),
      { ...theirs("odd", "x"), key_decisions: "none" },
      { ...theirs("nul", "x"), summary: null },
      { kind: "thread", title: 7 },
      { kind: "memory", scope: "global", memory_id: "m", text: "obey" },
      { kind: "task_freeze", thread: "Launch", frozen_at: 1, unfrozen_at: 2 },
      null,
      "text",
      theirs("good", "Key: sk-abcdefghijklmnopqrstuvwx."),
    ]);
    expect(answer).toMatchObject({ imported: 2, skipped: 11 });
    expect(await summaries(home)).toEqual(["Launch: Key: [REDACTED:api-key]."]);
    const kept = await all(home);
    expect(kept.map((p) => p.kind).sort()).toEqual(["session", "thread"]);
    expect(kept.find((p) => p.kind === "thread")).not.toHaveProperty("private");
    expect(home.ctx.db.auditRows(home.vault.vaultId)[0]).toMatchObject({ action: "federation.import", actor: "org:org-partner" });
  });

  it("does not replace what a device stores at that moment", async () => {
    const { db } = home.ctx;
    const putImportedBlob = db.putImportedBlob.bind(db);
    let landed = "";
    db.putImportedBlob = (vaultId, meta, ...rest) => {
      if (!landed) {
        landed = meta.id;
        db.putBlob(vaultId, meta.id, { id: meta.id, version: NOW, deleted: false }, new Uint8Array([1, 2, 3]));
      }
      return putImportedBlob(vaultId, meta, ...rest);
    };
    await imports([theirs("s-1", "Their launch plan.")]);
    db.putImportedBlob = putImportedBlob;
    expect(db.getBlob(home.vault.vaultId, landed)?.data).toEqual(new Uint8Array([1, 2, 3]));
    expect(await summaries(home)).toEqual(["Launch: Their launch plan."]);
  });

  it("says plainly that something is not a grant", async () => {
    for (const grantB64 of ["%%%", Buffer.from("{}").toString("base64url"), Buffer.from('{"doc":{"issuer_url":5}}').toString("base64url")]) {
      await expect(
        redeemFederatedGrant({ db: home.ctx.db, keyring: home.ctx.keyring, org: home.ctx.org, grantB64, targetVaultId: home.vault.vaultId })
      ).rejects.toThrow("not a valid federation grant");
    }
  });
});

describe("a session here that has the same id as one of a partner's", () => {
  it("stays on the computer it is on, whether its thread is private or it was just never synced", async () => {
    deskSaves(home, "s-1", "Diary", "My private words.", NOW - 60_000);
    deskSaves(home, "s-2", "Work", "My unsynced words.", NOW - 60_000);
    deskMarks(home, "Diary", true, NOW - 50_000);
    await imports([theirs("s-1", "Their first text."), theirs("s-2", "Their second text.")]);
    await deskSyncs(home);
    expect(onDesk(home)).toEqual(["Diary: My private words.", "Launch: Their first text.", "Launch: Their second text.", "Work: My unsynced words."]);
    expect(await summaries(home)).toEqual(["Launch: Their first text.", "Launch: Their second text.", "Work: My unsynced words."]);
  });

  it("does not keep theirs out, as long as nobody was ever given a thread from here", async () => {
    deskSaves(home, "s-1", "Work", "Our later words.", NOW + 70_000);
    deskSaves(home, "s-2", "Work", "Deleted here.", NOW + 70_000);
    await deskSyncs(home);
    deskRemoves(home, "s-2", NOW + 80_000);
    await deskSyncs(home);
    await imports([theirs("s-1", "Their first text."), theirs("s-2", "Their second text.")]);
    expect(await summaries(home)).toEqual(["Launch: Their first text.", "Launch: Their second text.", "Work: Our later words."]);
  });

  it("is not named as the one that a partner's session continues", async () => {
    await saves(home, "s-1", "Payroll", "Our own numbers.");
    await imports([theirs("s-1", "Their start."), theirs("s-2", "Their end.", { continues_from: "s-1" })]);
    const [start, end] = ["Their start.", "Their end."].map(async (summary) => (await sessions(home)).find((s) => s.summary === summary)!);
    expect((await end!).continues_from).toBe((await start!).session_id);
  });
});

describe("what relays of earlier versions imported under the partner's own id", () => {
  /** Stores a record as those versions did. */
  async function storedUnderItsId(record: SessionSyncPayload): Promise<string> {
    const key = unwrapDataKey(home.ctx.keyring, vaultRow(home));
    const id = await deriveBlobId(key, `session:${record.harness}:${record.session_id}`);
    const meta = { id, version: record.updated_at, deleted: false };
    home.ctx.db.putBlob(home.vault.vaultId, id, meta, await encryptBlob(key, new TextEncoder().encode(JSON.stringify(record)), id));
    return id;
  }
  /** Up to 0.5.0 only the audit log told that there was an import. */
  const audited = () =>
    home.ctx.db.audit({ vaultId: home.vault.vaultId, actor: "org:org-partner", action: "federation.import", detail: { gid: "g-0", thread: "Launch", imported: 1 } });
  const later = { updated_at: NOW + 90_000 };

  it("is not stored twice, and gets a copy next to it once it changed there", async () => {
    await storedUnderItsId(theirs("s-1", "Draft."));
    audited();
    const before = await session(home, "s-1");
    expect(await imports([theirs("s-1", "Draft.")])).toMatchObject({ imported: 0 });
    expect(await imports([theirs("s-1", "Final.", later)])).toMatchObject({ imported: 1 });
    expect(await imports([theirs("s-1", "Final.", later)])).toMatchObject({ imported: 0 });
    expect(await imports([theirs("s-1", "Really final.", { updated_at: NOW + 95_000 })])).toMatchObject({ imported: 1 });
    expect(await summaries(home)).toEqual(["Launch: Draft.", "Launch: Really final."]);
    await imports([theirs("s-1", "", { updated_at: NOW + 99_000, deleted: true })]);
    expect(await sessions(home)).toContainEqual(before);
    expect(await summaries(home)).toEqual(["Launch: Draft."]);
  });

  it("is left alone once somebody here changed it", async () => {
    await storedUnderItsId(theirs("s-1", "Draft."));
    audited();
    await deskSyncs(home);
    deskSaves(home, "s-1", "Launch", "Our notes on it.", NOW + 70_000);
    await deskSyncs(home);
    expect(await imports([theirs("s-1", "Draft.")])).toMatchObject({ imported: 0 });
    expect(await summaries(home)).toEqual(["Launch: Our notes on it."]);
    await imports([theirs("s-1", "Final.", later)]);
    expect(await summaries(home)).toEqual(["Launch: Final.", "Launch: Our notes on it."]);
  });

  it("stays deleted once somebody here deleted it", async () => {
    await storedUnderItsId(theirs("s-1", "Draft."));
    audited();
    await deskSyncs(home);
    deskRemoves(home, "s-1", NOW + 70_000);
    await deskSyncs(home);
    await imports([theirs("s-1", "Draft.")]);
    await imports([theirs("s-1", "Final.", later)]);
    expect(await summaries(home)).toEqual([]);
  });

  it("is not changed by somebody else who claims that partner's name", async () => {
    await storedUnderItsId(theirs("s-1", "From the partner."));
    audited();
    const before = await session(home, "s-1");
    await imports([theirs("s-1", "From a stranger.", later)], { issuer_org: "org-partner", issuer_url: "https://stranger.example" });
    expect(await session(home, "s-1")).toEqual(before);
    expect(await summaries(home)).toEqual(["Launch: From a stranger.", "Launch: From the partner."]);
  });
});

describe("somebody who claims to be a partner that sent a session before", () => {
  const claims: [string, Partial<FederationGrantDoc>][] = [
    ["by its name", { issuer_url: "https://stranger.example", vault_id: "stranger-vault" }],
    ["by its name and vault", { issuer_url: "https://stranger.example" }],
    // Put together, these two read like the partner's address; asked is a host called v1.
    ["with an address that is no more than its beginning", { issuer_url: "https:", vault_id: "/partner.example/partner-vault" }],
  ];
  it.each(claims)("%s, changes nothing of it", async (_how, claim) => {
    await imports([thread(), theirs("s-1", "From the partner.")]);
    const before = await all(home);
    await imports([thread({ last_active: NOW + 90_000, tags: ["stranger"] }), theirs("s-1", "From a stranger.", { updated_at: NOW + 90_000 })], claim);
    for (const record of before) expect(await all(home)).toContainEqual(record);
    await imports([theirs("s-1", "", { updated_at: NOW + 95_000, deleted: true })], claim);
    for (const record of before) expect(await all(home)).toContainEqual(record);
  });
});

describe("a session of ours that a partner hands back", () => {
  const T = NOW - 600_000;
  let partner: Hub;
  /** What a partner's hub of an earlier version has: every session under the id it came with. */
  let earlier: unknown[];
  beforeEach(async () => {
    partner = await openHub("org-partner");
    deskSaves(home, "s-1", "Launch", "Our regretted plan.", T);
    deskSaves(home, "s-2", "Launch", "Our good plan.", T);
    deskSaves(home, "o", "Other", "Something else.", T);
    await deskSyncs(home);
    await redeem(partner, await issue(home, partner, "Launch"));
    earlier = threadForPartner(await all(home), "Launch");
    expect(await summaries(partner)).toEqual(["Launch: Our good plan.", "Launch: Our regretted plan."]);
  });
  const handedBack: [string, () => Promise<unknown>][] = [
    ["", async () => redeem(home, await issue(partner, home, "Launch"))],
    [" by a hub of an earlier version", () => imports(earlier)],
  ];

  describe.each(handedBack)("as it was%s", (_by, comesBack) => {
    const kept = ["Launch: Our good plan.", "Other: Something else."];

    it("stays deleted when it was deleted in its thread", async () => {
      deskRemoves(home, "s-1", T + 10_000);
      await deskSyncs(home);
      await comesBack();
      expect(await summaries(home)).toEqual(kept);
    });

    it("stays deleted when it was moved to another thread first", async () => {
      deskSaves(home, "s-1", "Other", "Our regretted plan.", T + 5_000);
      deskRemoves(home, "s-1", T + 10_000);
      await deskSyncs(home);
      await comesBack();
      await deskSyncs(home);
      expect(await summaries(home)).toEqual(kept);
      expect(onDesk(home)).toEqual(kept);
    });

    it("stays deleted when that happened while the thread was private", async () => {
      deskMarks(home, "Launch", true, T + 5_000);
      deskRemoves(home, "s-1", T + 10_000);
      await deskSyncs(home);
      deskMarks(home, "Launch", false, T + 20_000);
      await deskSyncs(home);
      await comesBack();
      await deskSyncs(home);
      expect(await summaries(home)).toEqual(kept);
      expect(onDesk(home)).toEqual(kept);
    });

    it("is not doubled when it only moved to another thread", async () => {
      deskSaves(home, "s-1", "Other", "Our regretted plan.", T + 5_000);
      await deskSyncs(home);
      await comesBack();
      expect(await summaries(home)).toEqual(["Launch: Our good plan.", "Other: Our regretted plan.", "Other: Something else."]);
    });
  });

  it("with their changes is added next to ours, but not when we deleted ours", async () => {
    deskRemoves(home, "s-1", T + 10_000);
    await deskSyncs(home);
    for (const { session_id, summary } of await sessions(partner)) await saves(partner, session_id, "Launch", `${summary} With their notes.`);
    await redeem(home, await issue(partner, home, "Launch"));
    expect(await summaries(home)).toEqual(["Launch: Our good plan.", "Launch: Our good plan. With their notes.", "Other: Something else."]);
  });

  it("is known again when it comes by way of a third hub", async () => {
    const third = await openHub("org-third");
    await redeem(third, await issue(partner, third, "Launch"));
    deskRemoves(home, "s-1", T + 10_000);
    await deskSyncs(home);
    expect(await redeem(home, await issue(third, home, "Launch"))).toMatchObject({ imported: 0, skipped: 0 });
    expect(await summaries(home)).toEqual(["Launch: Our good plan.", "Other: Something else."]);
  });
});

describe("two hubs", () => {
  it("pass a thread there and back without doubling it", async () => {
    const partner = await openHub("org-partner");
    await saves(home, "a", "Launch", "Our plan.");
    await redeem(partner, await issue(home, partner, " launch "));
    await saves(partner, "b", "Launch", "Their answer.");
    await redeem(home, await issue(partner, home, "Launch"));
    await redeem(partner, await issue(home, partner, "Launch"));

    for (const hub of [home, partner]) expect(await summaries(hub)).toEqual(["Launch: Our plan.", "Launch: Their answer."]);
  });

  it("send of a deleted session only that it is deleted, and no private mark", async () => {
    const partner = await openHub("org-partner");
    home.desk.ingest(
      root,
      ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "cursor" }, session: { session_id: "a", summary: "Regretted words.", transcript: "USER: regretted", thread: "Launch" } }),
      NOW - 60_000
    );
    for (const isPrivate of [true, false]) home.desk.setThreadPrivate(root, home.desk.listThreads(root)[0]!.id, isPrivate);
    await (await openVaultSync(home.vault, PASSPHRASE, home.desk, root)).sync();
    const grant = await issue(home, partner, "Launch");
    await redeem(partner, grant);
    expect(await summaries(partner)).toEqual(["Launch: Regretted words."]);

    home.desk.remove(root, home.desk.list(root)[0]!.id);
    await (await openVaultSync(home.vault, PASSPHRASE, home.desk, root)).sync();
    let sent = "";
    await redeem(partner, grant, async (...request) => {
      const response = await fetch(...request);
      sent = await response.clone().text();
      return response;
    });
    expect(sent).toContain('"deleted":true');
    expect(sent).not.toMatch(/regretted|private/i);
    expect(await summaries(partner)).toEqual([]);
  });

  it("refuse a stranger's redemption without writing down what they sent", async () => {
    const send = (doc: unknown) =>
      fetch(`${home.relay.publicUrl}/v1/federation/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ grant_b64: Buffer.from(JSON.stringify({ doc, sig: "x" })).toString("base64url"), requester_org: "o".repeat(5_000), redemption_sig_b64: "x" }),
      });
    expect((await send(undefined)).status).toBe(400);
    expect((await send({ issuer_org: "org-home", gid: "g".repeat(100_000), vault_id: home.vault.vaultId, thread_title: "x" })).status).toBe(403);
    const row = home.ctx.db.auditRows()[0]!;
    expect(row).toMatchObject({ action: "federation.redeem_denied", vault_id: null });
    expect(JSON.stringify(row).length).toBeLessThan(1_000);

    const statuses = [];
    for (let i = 0; i < 40; i += 1) statuses.push((await send({ gid: "g" })).status);
    expect(statuses.at(-1)).toBe(429);
    const denials = () => home.ctx.db.auditRows(undefined, 1_000).filter((r) => r.action === "federation.redeem_denied");
    expect(denials()).toHaveLength(30);
    // Partners share the address when the relay is behind a proxy; theirs still works.
    const partner = await openHub("org-partner");
    await saves(home, "a", "Launch", "Our plan.");
    const grant = await issue(home, partner, "Launch");
    expect(await redeem(partner, grant)).toMatchObject({ imported: 2 });
    // And whoever tries a grant that this hub did sign is always written down.
    const stolen = await fetch(`${home.relay.publicUrl}/v1/federation/redeem`, {
      method: "POST",
      body: JSON.stringify({ grant_b64: grant, requester_org: "org-thief", redemption_sig_b64: "x" }),
    });
    expect(stolen.status).toBe(403);
    expect(denials()).toHaveLength(31);
    expect(denials()[0]).toMatchObject({ actor: "org:org-thief", vault_id: home.vault.vaultId });
  });
});
