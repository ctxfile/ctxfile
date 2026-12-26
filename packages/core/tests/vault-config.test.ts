import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVault, loadVaultConfig, saveVaultConfig, type VaultConfig } from "../src/sync/vault.js";

/** Who may read each file, looked at the moment it was written. */
const modes = vi.hoisted((): number[] => []);

vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();
  const writeAndLook: typeof actual.writeFileSync = (file, data, options) => {
    actual.writeFileSync(file, data, options);
    if (typeof file === "string") modes.push(actual.statSync(file).mode & 0o777);
  };
  return { ...actual, writeFileSync: writeAndLook };
});

const config = (token: string): VaultConfig => ({ relayUrl: "https://relay.example", vaultId: "v1", name: "Home", mode: "strict", token });

describe.skipIf(process.platform === "win32")("the file with the vault token", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-vault-"));
    file = path.join(dir, "home", "vault.json");
    modes.length = 0;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("can never be read by others, not even while it is written", () => {
    saveVaultConfig(config("first"), file);
    expect(modes).toEqual([0o600]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadVaultConfig(file)).toEqual(config("first"));
  });

  it("is replaced in one step, so that whoever has the old one open never sees the new token", () => {
    saveVaultConfig(config("first"), file);
    const old = openSync(file, "r");
    saveVaultConfig(config("second"), file);
    const seen = readFileSync(old, "utf8");
    closeSync(old);
    expect(JSON.parse(seen)).toEqual(config("first"));
    expect(loadVaultConfig(file)).toEqual(config("second"));
    expect(readdirSync(path.dirname(file))).toEqual(["vault.json"]);
  });

  it("stays where the user keeps it when it is a link", () => {
    const kept = path.join(dir, "kept.json");
    writeFileSync(kept, "{}");
    const link = path.join(dir, "vault.json");
    symlinkSync(kept, link);
    saveVaultConfig(config("first"), link);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(loadVaultConfig(kept)).toEqual(config("first"));
    expect(statSync(kept).mode & 0o777).toBe(0o600);
  });
});

describe("what is kept of a vault that is not finished", () => {
  const INVITE = "ctxi_one-time-code";
  const PASSPHRASE = "a-long-test-passphrase";
  let dir: string;
  let file: string;
  let note: string;
  let bodies: { request_id?: string }[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cb-vault-new-"));
    file = path.join(dir, "home", "vault.json");
    note = `${file}.pending`;
    bodies = [];
    modes.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A relay that answers, or is not there. */
  const relay = (there: boolean): typeof fetch => async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { request_id?: string });
    if (!there) throw new TypeError("fetch failed");
    return Response.json({ vault_id: "v1", token: "ctx_token-of-this-device" });
  };
  const create = (there: boolean, more: { relayUrl?: string; invite?: string } = {}) =>
    createVault({
      relayUrl: "https://relay.example", name: "Home", mode: "strict", passphrase: PASSPHRASE, invite: INVITE,
      kdf: { opsLimit: 1, memLimit: 8192 }, configPath: file, fetchImpl: relay(there), ...more,
    });

  it("is a private file without any secret, and the next run asks for the same vault", async () => {
    await expect(create(false)).rejects.toThrow(/could not be reached/);
    if (process.platform !== "win32") expect(new Set(modes)).toEqual(new Set([0o600]));
    const kept = readFileSync(note, "utf8");
    for (const secret of [INVITE, PASSPHRASE, "ctx_token"]) expect(kept).not.toContain(secret);
    expect(loadVaultConfig(file)).toBeNull();

    await create(true);
    expect(bodies[0]!.request_id).toMatch(/^[\w-]{32,}$/);
    expect(bodies[1]!.request_id).toBe(bodies[0]!.request_id);
    expect(readdirSync(path.dirname(file))).toEqual(["vault.json"]);

    await create(true);
    expect(bodies[2]!.request_id).not.toBe(bodies[0]!.request_id);
  });

  it("counts only for the relay it was meant for", async () => {
    await expect(create(false)).rejects.toThrow();
    await create(true, { relayUrl: "https://other.example" });
    expect(bodies[1]!.request_id).not.toBe(bodies[0]!.request_id);
  });

  it("is not needed where no invite is", async () => {
    await expect(create(false, { invite: undefined })).rejects.toThrow();
    expect(bodies[0]).not.toHaveProperty("request_id");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not disturb a run that is still going, and is not in the way when that one died", async () => {
    await expect(create(false)).rejects.toThrow();
    const kept = JSON.parse(readFileSync(note, "utf8")) as Record<string, unknown>;
    const running = (pid: number, since: number) => writeFileSync(note, JSON.stringify({ ...kept, pid, since }));
    running(process.ppid, Date.now());
    await expect(create(true)).rejects.toThrow(/another 'ctxfile vault create' is running/);
    expect(bodies).toHaveLength(1);
    running(process.ppid, Date.now() - 3_600_000); // The number belongs to another program by now.
    await create(true);
    expect(bodies[1]!.request_id).toBe(bodies[0]!.request_id);
  });

  it("does not matter when it is damaged", async () => {
    await expect(create(false)).rejects.toThrow();
    for (const damaged of ["", "null", '{"requestId":7}']) {
      writeFileSync(note, damaged);
      await create(true);
      expect(bodies.at(-1)!.request_id).toMatch(/^[\w-]{32,}$/);
    }
  });
});
