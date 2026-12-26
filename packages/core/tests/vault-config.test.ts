import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadVaultConfig, saveVaultConfig, type VaultConfig } from "../src/sync/vault.js";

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
