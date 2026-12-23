import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProModule } from "../src/plugin.js";
import {
  installedProEntry,
  installedProVersion,
  installPro,
  readActivatedCredential,
  verifyProPackage,
  type InstallProOptions,
  type RunNpm,
} from "../src/pro-install.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const tarball = Buffer.from("pretend tarball");
const sha256 = createHash("sha256").update(tarball).digest("hex");

function signed(payload: object, key = privateKey): string {
  const bytes = Buffer.from(JSON.stringify(payload));
  return `${bytes.toString("base64url")}.${sign(null, bytes, key).toString("base64url")}`;
}
const manifest = (version = "1.0.0"): string => signed({ kind: "ctxfile-pro-package", version, sha256 });
const answer = (body: object, status = 200) => async () => new Response(JSON.stringify(body), { status });

/** Stands in for npm: "installs" a Pro whose module reports the given version. */
const fakeNpm =
  (version: string): RunNpm =>
  async (_args, cwd) => {
    const pkg = path.join(cwd, "node_modules", "@ctxfile", "pro");
    mkdirSync(path.join(pkg, "dist"), { recursive: true });
    writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@ctxfile/pro", version, type: "module" }));
    writeFileSync(
      path.join(pkg, "dist", "index.js"),
      `export const createProModule = async () => ({ name: "fake-pro-${version}", licenseStatus: () => null });\n`
    );
  };

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "ctx-pro-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const options = (over: Partial<InstallProOptions> = {}): InstallProOptions => ({
  homedir: home,
  publicKeyPem,
  fetchImpl: answer({ manifest: manifest(), tarball: tarball.toString("base64") }),
  runNpm: fakeNpm("1.0.0"),
  ...over,
});
const leftovers = (): string[] => readdirSync(path.join(home, ".ctxfile")).filter((name) => name.startsWith("pro-"));

describe("verifyProPackage", () => {
  it("accepts only our signature, over a package manifest, for these exact bytes", () => {
    expect(verifyProPackage(manifest(), tarball, publicKeyPem)).toBe("1.0.0");
    const stranger = generateKeyPairSync("ed25519").privateKey;
    expect(() => verifyProPackage(signed({ kind: "ctxfile-pro-package", version: "1.0.0", sha256 }, stranger), tarball, publicKeyPem)).toThrow(/not signed/);
    expect(() => verifyProPackage(manifest(), Buffer.from("other"), publicKeyPem)).toThrow(/checksum/);
    // A license is signed by the same key and must not pass as a package.
    expect(() => verifyProPackage(signed({ tier: "pro", version: "1.0.0", sha256 }), tarball, publicKeyPem)).toThrow(/malformed/);
    expect(() => verifyProPackage("garbage", tarball, publicKeyPem)).toThrow(/malformed/);
    // The embedded key is the default, so a test-signed package is refused.
    expect(() => verifyProPackage(manifest(), tarball)).toThrow(/not signed/);
  });
});

describe("installPro", () => {
  it("sends only the credential, installs, and loadProModule finds the result", async () => {
    let sent: unknown;
    const base = options();
    const result = await installPro("ctxsub_a.b", {
      ...base,
      fetchImpl: async (url, init) => {
        sent = JSON.parse(String(init.body));
        return base.fetchImpl!(url, init);
      },
    });
    expect(sent).toEqual({ credential: "ctxsub_a.b" });
    expect(result.version).toBe("1.0.0");
    expect(installedProVersion(home)).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
    expect((await loadProModule(home))?.name).toBe("fake-pro-1.0.0");
  });

  it("replaces an earlier version, and keeps it when an update fails", async () => {
    await installPro("ctxsub_a.b", options());
    const failing: RunNpm = async () => {
      throw new Error("npm install failed (exit 1)");
    };
    await expect(installPro("ctxsub_a.b", options({ runNpm: failing }))).rejects.toThrow(/npm install failed/);
    await expect(installPro("ctxsub_a.b", options({ runNpm: async () => undefined }))).rejects.toThrow(/not there/);
    expect(installedProVersion(home)).toBe("1.0.0");
    await installPro("ctxsub_a.b", options({ runNpm: fakeNpm("1.1.0") }));
    expect(installedProVersion(home)).toBe("1.1.0");
    expect(leftovers()).toEqual([]);
  });

  it("never reaches npm for a refused or tampered download", async () => {
    let ran = false;
    const runNpm: RunNpm = async () => {
      ran = true;
    };
    const attempt = (fetchImpl: InstallProOptions["fetchImpl"]) => installPro("ctxsub_a.b", options({ fetchImpl, runNpm }));
    await expect(attempt(answer({ error: "x" }, 401))).rejects.toThrow(/activation code/);
    await expect(attempt(answer({ error: "x" }, 402))).rejects.toThrow(/not active/);
    await expect(attempt(answer({ error: "no build" }, 503))).rejects.toThrow(/503: no build/);
    await expect(attempt(answer({}))).rejects.toThrow(/unexpected answer/);
    await expect(attempt(answer({ manifest: manifest(), tarball: "AAAA" }))).rejects.toThrow(/checksum/);
    await expect(
      attempt(async () => {
        throw new Error("offline");
      })
    ).rejects.toThrow(/could not reach/);
    expect(ran).toBe(false);
    expect(installedProEntry(home)).toBeNull();
    expect(existsSync(path.join(home, ".ctxfile"))).toBe(false);
  });
});

it("reads back only subscription credentials", () => {
  expect(readActivatedCredential(home)).toBeNull();
  mkdirSync(path.join(home, ".ctxfile"));
  const file = path.join(home, ".ctxfile", "license.key");
  writeFileSync(file, "payload.sig\n");
  expect(readActivatedCredential(home)).toBeNull();
  writeFileSync(file, "ctxsub_a.b\n");
  expect(readActivatedCredential(home)).toBe("ctxsub_a.b");
  expect(readFileSync(file, "utf8")).toContain("ctxsub_a.b");
});
