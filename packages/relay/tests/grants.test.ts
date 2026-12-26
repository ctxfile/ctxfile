import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createVault, type VaultConfig } from "ctxfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRelayConfig } from "../src/config.js";
import { createRelayContext, startRelay, type RelayContext, type RunningRelay } from "../src/http.js";
import type { FederationGrantDoc } from "../src/org.js";
import { operator } from "./support/operator.js";

/** A grant or token is printed only if somebody can use it. */

const DAY = 86_400_000;
let dirs: string[];
let ctx: RelayContext;
let relay: RunningRelay;
let standard: VaultConfig;
let strict: VaultConfig;

beforeEach(async () => {
  dirs = [mkdtempSync(path.join(os.tmpdir(), "cb-grants-")), mkdtempSync(path.join(os.tmpdir(), "cb-grants-other-"))];
  ctx = createRelayContext(loadRelayConfig({ dataDir: dirs[0], port: 0, registration: "open" }, {}));
  relay = await startRelay(ctx);
  const vault = async (mode: "standard" | "strict") =>
    (await createVault({
      relayUrl: relay.publicUrl, name: mode, mode, passphrase: "a-long-test-passphrase",
      kdf: { opsLimit: 1, memLimit: 8192 }, configPath: path.join(dirs[1] as string, `${mode}.json`),
    })).config;
  standard = await vault("standard");
  strict = await vault("strict");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await relay.close();
  ctx.db.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const here = () => ["--data-dir", dirs[0] as string];
const grant = (...more: string[]) => operator("grants", "issue", "--vault", standard.vaultId, "--thread", "Launch", ...here(), ...more);
const federation = (...more: string[]) =>
  operator("federation", "issue", "--vault", standard.vaultId, "--thread", "Launch", "--audience", "org-partner", ...here(), ...more);
const docOf = (blob: string) => (JSON.parse(Buffer.from(blob.trim(), "base64url").toString("utf8")) as { doc: FederationGrantDoc }).doc;
const post = async (route: string, body: unknown) => {
  const response = await fetch(`${relay.publicUrl}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${standard.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe("the operator's commands", () => {
  it("print a grant that the running relay accepts for that thread", async () => {
    const issued = await grant("--days", "3", "--permission", "read+ingest");
    expect(issued.failed).toBe(false);
    expect(ctx.db.resolveToken(issued.out.trim())).toMatchObject({ vault_id: standard.vaultId, kind: "grant", grant_thread: "Launch", grant_permission: "read+ingest" });
  });

  it.each([
    ["grants issue", (id: string, dir: string) => operator("grants", "issue", "--vault", id, "--thread", "Launch", "--data-dir", dir)],
    ["tokens create", (id: string, dir: string) => operator("tokens", "create", "--vault", id, "--name", "tablet", "--data-dir", dir)],
    ["federation issue", (id: string, dir: string) => operator("federation", "issue", "--vault", id, "--thread", "Launch", "--audience", "org-partner", "--url", "https://hub.example", "--data-dir", dir)],
  ])("refuse '%s' for a vault that is not in this data folder, and say which folder that is", async (_name, run) => {
    const other = dirs[1] as string;
    const refused = await run(standard.vaultId, other);
    expect(refused).toMatchObject({ out: "", failed: true });
    expect(refused.told).toContain(`no vault ${standard.vaultId} in ${other}`);
    expect(refused.told).toContain("--data-dir");

    const db = createRelayContext(loadRelayConfig({ dataDir: other }, {})).db;
    expect(db.listTokens()).toEqual([]);
    expect(db.auditRows()).toEqual([]);
    db.close();
  });

  it("refuse to share a thread of a Strict vault, which the relay cannot read", async () => {
    for (const refused of [
      await operator("grants", "issue", "--vault", strict.vaultId, "--thread", "Launch", ...here()),
      await operator("federation", "issue", "--vault", strict.vaultId, "--thread", "Launch", "--audience", "org-partner", ...here()),
    ]) {
      expect(refused).toMatchObject({ out: "", failed: true });
      expect(refused.told).toMatch(/Standard vault/);
    }
    expect(ctx.db.listTokens(strict.vaultId).filter((t) => t.kind === "grant")).toEqual([]);
    // A second device of a Strict vault still gets its token.
    const device = await operator("tokens", "create", "--vault", strict.vaultId, "--name", "tablet", ...here());
    expect(ctx.db.resolveToken(device.out.trim())).toMatchObject({ name: "tablet" });
  });

  it("refuse a thread without a name", async () => {
    expect(await operator("grants", "issue", "--vault", standard.vaultId, "--thread", " ", ...here())).toMatchObject({ out: "", failed: true });
    expect(await operator("federation", "issue", "--vault", standard.vaultId, "--thread", " ", "--audience", "o", ...here())).toMatchObject({ out: "", failed: true });
  });
});

describe("how long a grant lasts", () => {
  it("is never for good, whatever is given as the number of days", async () => {
    for (const refused of [await grant("--days", "soon"), await federation("--days", "soon")]) {
      expect(refused).toMatchObject({ out: "", failed: true });
      expect(refused.told).toMatch(/days must be a number from 1 to 90/);
    }
    for (const days of ["soon", {}, [1, 2], true]) {
      expect(await post("/v1/grants", { thread: "Launch", days })).toMatchObject({ status: 400 });
      expect(await post("/v1/federation/grants", { thread: "Launch", audience_org: "org-partner", days })).toMatchObject({ status: 400 });
    }
    expect(ctx.db.listTokens(standard.vaultId).filter((t) => t.kind === "grant")).toEqual([]);
  });

  it("is a week unless said otherwise, and 90 days at most", async () => {
    for (const [days, lasts] of [[undefined, 7], [2, 2], ["2", 2], [0, 1], [4_000, 90]] as const) {
      const { body } = await post("/v1/grants", { thread: "Launch", days });
      expect(Math.round((Number(body.expires_at) - Date.now()) / DAY)).toBe(lasts);
    }
  });
});

describe("the address in a grant", () => {
  it("is the public one that the operator set", async () => {
    vi.stubEnv("CTXFILE_RELAY_PUBLIC_URL", "https://relay.example/");
    expect((await grant("--host", "0.0.0.0")).told).toContain("https://relay.example/mcp");
    expect(docOf((await federation("--host", "0.0.0.0")).out).issuer_url).toBe("https://relay.example");
  });

  it.each(["0.0.0.0", "::"])("is not %s, where the relay only listens", async (host) => {
    const issued = await grant("--host", host);
    expect(ctx.db.resolveToken(issued.out.trim())).toMatchObject({ kind: "grant" });
    expect(issued.told).not.toContain(`${host}`.padEnd(8, ":"));
    expect(issued.told).not.toMatch(/http:\/\//);
    expect(issued.told).toMatch(/CTXFILE_RELAY_PUBLIC_URL/);

    // Another hub reads the address out of the signed grant, so it has to be right.
    const refused = await federation("--host", host);
    expect(refused).toMatchObject({ out: "", failed: true });
    expect(refused.told).toMatch(/CTXFILE_RELAY_PUBLIC_URL/);
    expect(docOf((await federation("--host", host, "--url", "https://hub.example/")).out).issuer_url).toBe("https://hub.example");
  });

  it("is said to work on this computer only when it does", async () => {
    const issued = await grant("--host", "::1", "--port", "5959");
    expect(issued.told).toContain("http://[::1]:5959/mcp");
    expect(issued.told).toMatch(/this computer only.*CTXFILE_RELAY_PUBLIC_URL/);
  });

  it("is left out over HTTP when the relay does not know it", async () => {
    expect((await post("/v1/grants", { thread: "Launch" })).body).toMatchObject({ mcp_url: `${relay.publicUrl}/mcp` });
    ctx.publicUrl = "http://0.0.0.0:5959";
    const { status, body } = await post("/v1/grants", { thread: "Launch" });
    expect(status).toBe(200);
    expect(body.grant_token).toMatch(/^ctx_/);
    expect(body.mcp_url).toBeNull();
    const refused = await post("/v1/federation/grants", { thread: "Launch", audience_org: "org-partner" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/CTXFILE_RELAY_PUBLIC_URL/);
  });
});
