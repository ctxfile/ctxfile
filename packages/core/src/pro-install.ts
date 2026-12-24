import { spawn } from "node:child_process";
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Fetches the closed Pro add-on for a paying subscriber. Core stays free of Pro
// code: this downloads a signed tarball, only when the user runs
// `ctxfile activate` or `ctxfile pro install`, and lets npm install it into
// ~/.ctxfile/pro, where loadProModule() finds it.

const DEFAULT_ENDPOINT = "https://ctxfile-fulfillment.fly.dev/pro/download";
const PACKAGE_MANIFEST_KIND = "ctxfile-pro-package";
const TARBALL = "ctxfile-pro.tgz";

/** ctxfile's public signing key (Ed25519). The private half never ships anywhere. */
const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAy1LKNHAojbshh9sZp5Olgg7FXKHf8wsJGz9GgTE6Teg=
-----END PUBLIC KEY-----
`;

export type RunNpm = (args: string[], cwd: string) => Promise<void>;

export interface InstallProOptions {
  homedir?: string;
  endpoint?: string;
  publicKeyPem?: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  runNpm?: RunNpm;
}

export function proInstallDir(homedir = os.homedir()): string {
  return path.join(homedir, ".ctxfile", "pro");
}

function packageDir(root: string): string {
  return path.join(root, "node_modules", "@ctxfile", "pro");
}

/** Entry file of the Pro build installed under ~/.ctxfile/pro, or null. */
export function installedProEntry(homedir = os.homedir()): string | null {
  const entry = path.join(packageDir(proInstallDir(homedir)), "dist", "index.js");
  return existsSync(entry) ? entry : null;
}

export function installedProVersion(homedir = os.homedir()): string | null {
  try {
    const raw = readFileSync(path.join(packageDir(proInstallDir(homedir)), "package.json"), "utf8");
    const { version } = JSON.parse(raw) as { version?: unknown };
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

/** The activated subscription credential, or null (nothing activated, or a plain license key). */
export function readActivatedCredential(homedir = os.homedir()): string | null {
  try {
    const token = readFileSync(path.join(homedir, ".ctxfile", "license.key"), "utf8").trim();
    return token.startsWith("ctxsub_") ? token : null;
  } catch {
    return null;
  }
}

/** Throws unless the manifest is ours and describes exactly this tarball. Returns the version. */
export function verifyProPackage(manifest: string, tarball: Buffer, publicKeyPem = PUBLIC_KEY_PEM): string {
  const [payloadPart, signaturePart, ...rest] = manifest.split(".");
  if (!payloadPart || !signaturePart || rest.length > 0) throw new Error("malformed Pro package manifest");
  const payload = Buffer.from(payloadPart, "base64url");
  if (!edVerify(null, payload, createPublicKey(publicKeyPem), Buffer.from(signaturePart, "base64url"))) {
    throw new Error("the Pro package is not signed by ctxfile; nothing was installed");
  }
  const { kind, version, sha256 } = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  // The same key signs licenses, so a valid signature alone is not enough.
  if (kind !== PACKAGE_MANIFEST_KIND || typeof version !== "string") throw new Error("malformed Pro package manifest");
  if (createHash("sha256").update(tarball).digest("hex") !== sha256) {
    throw new Error("the Pro package does not match its signed checksum; nothing was installed");
  }
  return version;
}

const runNpmInstall: RunNpm = (args, cwd) =>
  new Promise((resolve, reject) => {
    // npm is a .cmd shim on Windows, which only starts through a shell. The
    // arguments are constants, so there is nothing to quote. Output goes to stderr.
    const child = spawn("npm", args, { cwd, stdio: ["ignore", 2, 2], shell: process.platform === "win32" });
    child.once("error", (error) => reject(new Error(`could not run npm (it comes with Node.js): ${error.message}`)));
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`npm install failed (exit ${code})`))));
  });

async function refusal(res: Response): Promise<string> {
  if (res.status === 401) return "the server did not accept this activation code; check it against your ctxfile Pro email";
  if (res.status === 402) return "this subscription is not active; renew at https://ctxfile.dev/pricing";
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  const detail = typeof body?.error === "string" ? `: ${body.error}` : "";
  return `the download server answered ${res.status}${detail}; try again later or write to support@ctxfile.dev`;
}

/**
 * Downloads, verifies, and installs Pro for an active subscription. Built in a
 * staging folder and swapped in at the end, so a failure leaves any earlier
 * install working.
 */
export async function installPro(credential: string, opts: InstallProOptions = {}): Promise<{ version: string; dir: string }> {
  const dir = proInstallDir(opts.homedir);
  const endpoint = opts.endpoint ?? (process.env.CTXFILE_PRO_ENDPOINT?.trim() || DEFAULT_ENDPOINT);
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new Error(`could not reach the Pro download server: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!res.ok) throw new Error(await refusal(res));
  const body = (await res.json().catch(() => null)) as { manifest?: unknown; tarball?: unknown } | null;
  if (typeof body?.manifest !== "string" || typeof body.tarball !== "string") {
    throw new Error("unexpected answer from the Pro download server");
  }
  const tarball = Buffer.from(body.tarball, "base64");
  const version = verifyProPackage(body.manifest, tarball, opts.publicKeyPem);

  mkdirSync(path.dirname(dir), { recursive: true });
  const staging = mkdtempSync(`${dir}-staging-`);
  const previous = `${staging}-previous`;
  try {
    writeFileSync(path.join(staging, "package.json"), `${JSON.stringify({ name: "ctxfile-pro-install", private: true })}\n`);
    writeFileSync(path.join(staging, TARBALL), tarball);
    // --prefix and --global=false: npx and npm scripts leak their own settings through the environment.
    await (opts.runNpm ?? runNpmInstall)(
      ["install", `./${TARBALL}`, "--prefix", ".", "--global=false", "--omit=dev", "--no-audit", "--no-fund"],
      staging
    );
    if (!existsSync(path.join(packageDir(staging), "dist", "index.js"))) throw new Error("npm finished but Pro is not there");
    if (existsSync(dir)) renameSync(dir, previous);
    try {
      renameSync(staging, dir);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, dir);
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(previous, { recursive: true, force: true });
  }
  return { version, dir };
}
