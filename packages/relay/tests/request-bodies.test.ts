import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createVault, ingestInputSchema, IngestStore, openVaultSync, type VaultConfig } from "ctxfile";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";

/** Whatever a device may save must fit through the relay, and whoever sends
    something that does not fit is told so. */

const PASSPHRASE = "a-long-test-passphrase";
const root = "/desk/project";
const KB = 1024;
let dirs: string[];
let ctx: RelayContext;
let relay: RunningRelay;
let vault: VaultConfig;
const desks: IngestStore[] = [];

beforeAll(async () => {
  dirs = [mkdtempSync(path.join(os.tmpdir(), "cb-bodies-")), mkdtempSync(path.join(os.tmpdir(), "cb-bodies-desk-"))];
  ctx = createRelayContext(loadRelayConfig({ dataDir: dirs[0], port: 0, registration: "open" }, {}));
  relay = await startRelay(ctx);
  vault = (
    await createVault({
      relayUrl: relay.publicUrl, name: "bodies", mode: "standard", passphrase: PASSPHRASE,
      kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dirs[1] as string, "vault.json"),
    })
  ).config;
});
afterAll(async () => {
  await relay.close();
  ctx.db.close();
  for (const desk of desks) desk.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function newDesk(): IngestStore {
  const desk = new IngestStore(path.join(dirs[1] as string, `ingest-${desks.length}.db`));
  desks.push(desk);
  return desk;
}
const sync = async (desk: IngestStore) => (await openVaultSync(vault, PASSPHRASE, desk, root)).sync();

/** What a desk has of a session, as it goes to the vault. */
const recordOf = (desk: IngestStore, id: string): string =>
  desk.exportSyncEntries(root).map((e) => Buffer.from(e.payload).toString("utf8")).find((p) => p.includes(`"session_id":"${id}"`)) ?? "";

/** Every field as long as the ingest schema lets it be. */
function longestSession(id: string, char: string) {
  const text = (length: number) => char.repeat(length / char.length); // an emoji counts as two
  const texts = (count: number) => Array.from({ length: count }, () => text(500));
  return {
    session_id: id, thread: `Long talks ${id}`, summary: text(8_000), key_decisions: texts(50), files_touched: texts(100), open_items: texts(50),
    state: text(4_000), gotchas: texts(50), artifacts: Array.from({ length: 100 }, () => ({ ref: text(500), role: text(300) })),
    suggested_first_prompt: text(4_000), transcript: text(150_000),
  };
}

describe("the longest session a device takes", () => {
  it.each([["Japanese", "漢"], ["characters that JSON writes as six", "\u0001"], ["quotes", '"'], ["emoji", "🙂"]])("gets to the other device: %s", async (id, char) => {
    const desk = newDesk();
    desk.ingest(root, ingestInputSchema.parse({ ctxfile_ingest_schema: "2", source: { harness: "claude" }, session: longestSession(id, char) }), Date.now() - 60_000, "save_session");
    const sent = recordOf(desk, id);
    expect(Buffer.byteLength(sent)).toBeGreaterThan(512 * KB);
    expect((await sync(desk)).pushed).toBe(2);
    const other = newDesk();
    await sync(other);
    expect(recordOf(other, id)).toBe(sent);
  });
});

describe("a request that is too large", () => {
  const send = (method: string, route: string, body: string, chunked: boolean) =>
    fetch(`${relay.publicUrl}${route}`, {
      method,
      headers: { authorization: `Bearer ${vault.token}`, "content-type": "application/json" },
      ...(chunked ? { body: new Blob([body]).stream(), duplex: "half" } : { body }),
    } as RequestInit);
  const filler = (bytes: number) => JSON.stringify({ filler: "x".repeat(bytes) });
  const blob = `/v1/blobs/${"a".repeat(32)}`;
  const routes: [string, string, number][] = [
    ["POST", "/v1/vaults", 513 * KB],
    ["POST", "/v1/federation/redeem", 513 * KB],
    ["POST", "/v1/vaults/rewrap", 513 * KB],
    ["POST", "/v1/vaults/enroll-key", 513 * KB],
    ["POST", "/v1/vaults/approver-keys", 513 * KB],
    ["POST", "/v1/grants", 513 * KB],
    ["POST", "/v1/federation/grants", 513 * KB],
    ["POST", "/v1/push/targets", 513 * KB],
    ["PUT", blob, 4097 * KB],
    ["PUT", blob, 20_000 * KB],
  ];

  it.each(routes)("%s %s (%i bytes) is answered, not cut off", async (method, route, bytes) => {
    for (const chunked of [false, true]) {
      const refused = await send(method, route, filler(bytes), chunked);
      expect(refused.status).toBe(413);
      expect(await refused.json()).toEqual({ error: expect.stringMatching(/^this is too large for the relay \(at most (512 KB|4 MB)\)$/) });
    }
  });

  it("to /mcp is answered as well", async () => {
    expect((await send("POST", "/mcp", filler(4097 * KB), false)).status).toBe(413);
    expect((await send("POST", "/mcp", filler(4097 * KB), true)).status).toBe(411);
  });

  it("changes nothing, and the relay goes on", async () => {
    expect(ctx.db.getBlob(vault.vaultId, "a".repeat(32))).toBeNull();
    expect((await fetch(`${relay.publicUrl}/healthz`)).status).toBe(200);
  });

  it.each(["{", "null", '"text"', "7"])("and one that is no JSON object (%s) are the sender's mistake, not the relay's", async (body) => {
    const refused = await send("POST", "/v1/grants", body, false);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "the request is not a JSON object" });
  });
});
