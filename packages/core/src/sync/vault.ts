import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SyncClient } from "./client.js";
import {
  fromBase64,
  generateRecoveryCode,
  generateSalt,
  normalizeRecoveryCode,
  toBase64,
  unwrapMasterKey,
  wrapMasterKey,
  zeroKey,
  type KdfParams,
} from "./crypto.js";
import { HttpRelayStore } from "./http-relay.js";
import { refusalOf } from "./refusal.js";
import type { IngestStore } from "../storage/ingest-store.js";

/**
 * The vault client (M2/M3 seam): create or join a vault on a relay, unlock it
 * with the passphrase, and sync the local store through it. Key design: the
 * blob key is a random data key; the passphrase (and a printed recovery code)
 * merely WRAP it, and the wraps live on the relay as vault metadata, so a new
 * device needs only the vault token plus the passphrase, and a passphrase
 * change is a re-wrap, never a re-encrypt of the world. In Standard mode the
 * data key is additionally enrolled with the relay's keyring for serve-time
 * decryption; in Strict mode it never leaves your devices.
 */

export interface VaultConfig {
  relayUrl: string;
  vaultId: string;
  name: string;
  mode: "standard" | "strict";
  /** Bearer token for this device; treat like a password. */
  token: string;
}

export interface VaultMeta {
  vault_id: string;
  name: string;
  mode: "standard" | "strict";
  salt_b64: string;
  kdf: { ops_limit: number; mem_limit: number };
  /** The wraps are for full device tokens only; a relay leaves them out for others. */
  wrapped_passphrase_b64?: string;
  /** Used by 'ctxfile vault recover'. */
  wrapped_recovery_b64?: string;
}

const LIMITED_TOKEN =
  "this token was made for limited use, and only a token with full access can open the vault; " +
  "the relay's operator makes one with 'ctxfile-relay tokens create' without --scopes";

/** Minimum vault passphrase length. Raised past a throwaway value because the
    KDF salt and parameters are stored as vault metadata: a weak passphrase is
    offline-bruteforceable by anyone who obtains that metadata. */
export const MIN_PASSPHRASE_LENGTH = 12;

export function assertPassphraseStrength(passphrase: string): void {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
  if (new Set(passphrase).size < 5) {
    throw new Error("vault passphrase is too repetitive; use a longer, more varied passphrase");
  }
}

export const DEFAULT_VAULT_CONFIG_PATH = path.join(os.homedir(), ".ctxfile", "vault.json");

export function loadVaultConfig(configPath = DEFAULT_VAULT_CONFIG_PATH): VaultConfig | null {
  if (!existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as VaultConfig;
    return parsed.relayUrl && parsed.vaultId && parsed.token ? parsed : null;
  } catch {
    return null;
  }
}

export function saveVaultConfig(config: VaultConfig, configPath = DEFAULT_VAULT_CONFIG_PATH): void {
  mkdirSync(path.dirname(configPath), { recursive: true });
  // The token opens the vault: nobody else may read it, not even before the
  // file is in place. A link stays, and what it points to is replaced.
  writePrivately(existsSync(configPath) ? realpathSync(configPath) : configPath, config);
}

function writePrivately(target: string, content: object): void {
  const draft = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(draft, target);
  } finally {
    rmSync(draft, { force: true });
  }
}

/** What is kept of a vault that is not finished: the word by which the relay
    knows that the next run is the same one, so that a broken connection does not
    cost the invite. It holds no key, token or invite. */
interface PendingVault {
  requestId: string;
  relayUrl: string;
  /** The run that is at work, if one is. */
  pid?: number;
  since?: number;
}

/** After this long a run is over, whatever program has its number by then. */
const LONGEST_RUN_MS = 10 * 60_000;

function readPending(file: string): PendingVault | null {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as Partial<PendingVault> | null;
    const { requestId, relayUrl, pid, since } = kept ?? {};
    return typeof requestId === "string" && typeof relayUrl === "string" ? { requestId, relayUrl, pid, since } : null;
  } catch {
    return null; // Missing or damaged: this run is the first.
  }
}

function isAtWork({ pid, since }: PendingVault): boolean {
  if (typeof pid !== "number" || typeof since !== "number" || Math.abs(Date.now() - since) > LONGEST_RUN_MS) return false;
  try {
    process.kill(pid, 0); // Signal 0 only asks whether it is there.
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Does the work of one run, under the same word as the run before when that one did not get to its end. */
async function asOneRequest<T>(configPath: string, relayUrl: string, work: (requestId: string) => Promise<T>): Promise<T> {
  const file = `${configPath}.pending`;
  const before = readPending(file);
  if (before && isAtWork(before)) throw new Error("another 'ctxfile vault create' is running; wait until it is done");
  const requestId = before?.relayUrl === relayUrl ? before.requestId : randomBytes(24).toString("hex");
  mkdirSync(path.dirname(file), { recursive: true });
  writePrivately(file, { requestId, relayUrl, pid: process.pid, since: Date.now() } satisfies PendingVault);
  let done = false;
  try {
    const result = await work(requestId);
    done = true;
    return result;
  } finally {
    if (done) rmSync(file, { force: true });
    else writePrivately(file, { requestId, relayUrl } satisfies PendingVault);
  }
}

/** Waits for the relay. That the connection failed is said in words a person can act on. */
async function reach<T>(relayUrl: string, answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error(`the relay at ${relayUrl} could not be reached, or the connection broke; check the address and run the same command again`, { cause: error });
  }
}

async function relayRequest(
  fetchImpl: typeof fetch,
  relayUrl: string,
  route: string,
  init: RequestInit & { token?: string } = {}
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const response = await reach(relayUrl, fetchImpl(`${relayUrl.replace(/\/+$/, "")}${route}`, { ...init, headers }));
  if (!response.ok) throw await refusalOf(response, route);
  return response;
}

export interface CreateVaultOptions {
  relayUrl: string;
  name: string;
  mode: "standard" | "strict";
  passphrase: string;
  kdf?: KdfParams;
  /** The operator's one-time code, for a relay that is not open to everyone. */
  invite?: string;
  configPath?: string;
  fetchImpl?: typeof fetch;
}

/** Creates a vault. With an invite, a run that broke off is finished by the
    next one: the relay then puts a new vault in place of the one nobody used. */
export async function createVault(options: CreateVaultOptions): Promise<{ config: VaultConfig; recoveryCode: string }> {
  assertPassphraseStrength(options.passphrase);
  if (!options.invite) return requestVault(options);
  return asOneRequest(options.configPath ?? DEFAULT_VAULT_CONFIG_PATH, options.relayUrl, (requestId) => requestVault(options, requestId));
}

async function requestVault(options: CreateVaultOptions, requestId?: string): Promise<{ config: VaultConfig; recoveryCode: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const salt = await generateSalt();
  // Buffer is a Uint8Array; copy into a plain one for libsodium friendliness.
  const dataKey = new Uint8Array(randomBytes(32));
  const wrappedPassphrase = await wrapMasterKey(dataKey, options.passphrase, salt, options.kdf);
  const recoveryCode = await generateRecoveryCode();
  // Wrap under the normalized recovery secret so retyping (any case/dashing)
  // still unwraps during recovery.
  const wrappedRecovery = await wrapMasterKey(dataKey, normalizeRecoveryCode(recoveryCode), salt, options.kdf);

  const createResponse = await relayRequest(fetchImpl, options.relayUrl, "/v1/vaults", {
    method: "POST",
    token: options.invite,
    body: JSON.stringify({
      name: options.name,
      mode: options.mode,
      salt_b64: await toBase64(salt),
      kdf: options.kdf ? { ops_limit: options.kdf.opsLimit, mem_limit: options.kdf.memLimit } : undefined,
      wrapped_passphrase_b64: await toBase64(wrappedPassphrase),
      wrapped_recovery_b64: await toBase64(wrappedRecovery),
      request_id: requestId,
    }),
  });
  const created = await reach(options.relayUrl, createResponse.json() as Promise<{ vault_id: string; token: string }>);

  if (options.mode === "standard") {
    // The one moment the data key transits (over TLS in production): the
    // relay wraps it with its keyring immediately and stores only the wrap.
    await relayRequest(fetchImpl, options.relayUrl, "/v1/vaults/enroll-key", {
      method: "POST",
      token: created.token,
      body: JSON.stringify({ data_key_b64: await toBase64(dataKey) }),
    });
  }

  const config: VaultConfig = {
    relayUrl: options.relayUrl,
    vaultId: created.vault_id,
    name: options.name,
    mode: options.mode,
    token: created.token,
  };
  saveVaultConfig(config, options.configPath);
  return { config, recoveryCode };
}

export interface JoinVaultOptions {
  relayUrl: string;
  token: string;
  passphrase: string;
  configPath?: string;
  fetchImpl?: typeof fetch;
}

/** Second device: vault token + passphrase is all it takes; the salt and the
    wrapped key come down from the relay. */
export async function joinVault(options: JoinVaultOptions): Promise<VaultConfig> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const meta = await fetchVaultMeta(fetchImpl, options.relayUrl, options.token);
  // Unwrapping proves the passphrase before we persist anything.
  await unlockWithMeta(meta, options.passphrase);
  const config: VaultConfig = {
    relayUrl: options.relayUrl,
    vaultId: meta.vault_id,
    name: meta.name,
    mode: meta.mode,
    token: options.token,
  };
  saveVaultConfig(config, options.configPath);
  return config;
}

export interface RecoverVaultOptions {
  relayUrl: string;
  token: string;
  recoveryCode: string;
  newPassphrase: string;
  configPath?: string;
  fetchImpl?: typeof fetch;
}

/** Reset a lost passphrase with the printed recovery code. The data key is
    recovered from the recovery wrap, then re-wrapped under the new passphrase
    and a freshly rotated recovery code — nothing is re-encrypted. Requires a
    device token (the recovery code replaces the passphrase factor, not the
    device factor). Returns the new recovery code; the old one stops working. */
export async function recoverVault(options: RecoverVaultOptions): Promise<{ config: VaultConfig; recoveryCode: string }> {
  assertPassphraseStrength(options.newPassphrase);
  const fetchImpl = options.fetchImpl ?? fetch;
  const meta = await fetchVaultMeta(fetchImpl, options.relayUrl, options.token);
  if (!meta.wrapped_recovery_b64) throw new Error(LIMITED_TOKEN);
  const salt = await fromBase64(meta.salt_b64);
  const kdf: KdfParams | undefined = meta.kdf ? { opsLimit: meta.kdf.ops_limit, memLimit: meta.kdf.mem_limit } : undefined;
  const recoveryWrap = await fromBase64(meta.wrapped_recovery_b64);
  let dataKey: Uint8Array;
  try {
    dataKey = await unwrapMasterKey(recoveryWrap, normalizeRecoveryCode(options.recoveryCode), salt, kdf);
  } catch {
    // Vaults created before recovery-code normalization wrapped with the raw
    // (dashed) code; fall back to it before giving up. A successful recovery
    // below re-wraps in the normalized format, migrating the vault.
    try {
      dataKey = await unwrapMasterKey(recoveryWrap, options.recoveryCode.trim(), salt, kdf);
    } catch {
      throw new Error("recovery code incorrect (or vault metadata corrupted)");
    }
  }
  try {
    const newRecovery = await generateRecoveryCode();
    const wrappedPassphrase = await wrapMasterKey(dataKey, options.newPassphrase, salt, kdf);
    const wrappedRecovery = await wrapMasterKey(dataKey, normalizeRecoveryCode(newRecovery), salt, kdf);
    await relayRequest(fetchImpl, options.relayUrl, "/v1/vaults/rewrap", {
      method: "POST",
      token: options.token,
      body: JSON.stringify({
        wrapped_passphrase_b64: await toBase64(wrappedPassphrase),
        wrapped_recovery_b64: await toBase64(wrappedRecovery),
      }),
    });
    const config: VaultConfig = {
      relayUrl: options.relayUrl,
      vaultId: meta.vault_id,
      name: meta.name,
      mode: meta.mode,
      token: options.token,
    };
    saveVaultConfig(config, options.configPath);
    return { config, recoveryCode: newRecovery };
  } finally {
    await zeroKey(dataKey);
  }
}

export async function fetchVaultMeta(fetchImpl: typeof fetch, relayUrl: string, token: string): Promise<VaultMeta> {
  const response = await relayRequest(fetchImpl, relayUrl, "/v1/vaults/me", { token });
  return reach(relayUrl, response.json() as Promise<VaultMeta>);
}

async function unlockWithMeta(meta: VaultMeta, passphrase: string): Promise<Uint8Array> {
  if (!meta.wrapped_passphrase_b64) throw new Error(LIMITED_TOKEN);
  const salt = await fromBase64(meta.salt_b64);
  const wrapped = await fromBase64(meta.wrapped_passphrase_b64);
  const kdf: KdfParams | undefined = meta.kdf ? { opsLimit: meta.kdf.ops_limit, memLimit: meta.kdf.mem_limit } : undefined;
  try {
    return await unwrapMasterKey(wrapped, passphrase, salt, kdf);
  } catch {
    throw new Error("wrong vault passphrase (or corrupted vault metadata)");
  }
}

export async function unlockVault(config: VaultConfig, passphrase: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const meta = await fetchVaultMeta(fetchImpl, config.relayUrl, config.token);
  return unlockWithMeta(meta, passphrase);
}

/** Enrolls this device's approval public key with the vault, so the relay
    can tell real approvals (signed on one of the user's devices) from
    anything else before it wakes an agent. Idempotent. Returns false when
    the relay predates approver keys (404) instead of failing the sync. */
export async function enrollApprovalKey(
  config: VaultConfig,
  key: { keyId: string; publicKey: string },
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const response = await fetchImpl(`${config.relayUrl.replace(/\/+$/, "")}/v1/vaults/approver-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.token}` },
    body: JSON.stringify({ key_id: key.keyId, public_key_b64: key.publicKey }),
  });
  if (response.status === 404) return false;
  if (!response.ok) throw await refusalOf(response, "/v1/vaults/approver-keys");
  return true;
}

/** Key ids of the approval keys the vault's devices enrolled. A device trusts
    approvals signed by these (and by its own key) and no others. Returns null
    when the relay predates approver keys. */
export async function fetchApproverKeyIds(config: VaultConfig, fetchImpl: typeof fetch = fetch): Promise<string[] | null> {
  const response = await fetchImpl(`${config.relayUrl.replace(/\/+$/, "")}/v1/vaults/approver-keys`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw await refusalOf(response, "/v1/vaults/approver-keys");
  const body = (await response.json()) as { keys?: { key_id?: unknown }[] };
  return (body.keys ?? []).map((k) => k.key_id).filter((id): id is string => typeof id === "string");
}

/** Deletes the vault on its relay: every blob, key wrap, token, grant and
    push target goes, for every device. Local data on this machine is not
    touched. Needs a full device token. Returns false when the relay predates
    vault deletion (404 or 405). */
export async function deleteVault(config: VaultConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await fetchImpl(`${config.relayUrl.replace(/\/+$/, "")}/v1/vaults/me`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${config.token}`, "x-ctxfile-confirm-delete": config.vaultId },
  });
  if (response.status === 404 || response.status === 405) return false;
  if (!response.ok) throw await refusalOf(response, "/v1/vaults/me");
  return true;
}

/** Everything wired: unlock, point the local store at the relay, sync. */
export async function openVaultSync(
  config: VaultConfig,
  passphrase: string,
  store: IngestStore,
  root: string,
  fetchImpl: typeof fetch = fetch
): Promise<SyncClient> {
  const key = await unlockVault(config, passphrase, fetchImpl);
  return new SyncClient(store.syncSource(root), new HttpRelayStore(config.relayUrl, config.token, { fetchImpl }), key);
}
