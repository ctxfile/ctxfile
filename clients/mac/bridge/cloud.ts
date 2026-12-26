import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
  enrollApprovalKey,
  fetchApproverKeyIds,
  HttpRelayStore,
  IngestStore,
  loadOrCreateApprovalKey,
  loadVaultConfig,
  parseSyncPayload,
  readBehaviorState,
  SyncClient,
  unlockVault,
  type SyncEntry,
  type VaultConfig,
} from "ctxfile";
import { z } from "zod";
import { sharedRoot } from "./unified.js";

const description = z.strictObject({
  vaultId: z.string().min(1),
  relayUrl: z.url(),
  mode: z.enum(["strict", "standard"]),
});
export const cloudRequests = [
  z.strictObject({ action: z.literal("vaultInfo") }),
  z.strictObject({
    action: z.literal("vaultSync"),
    vault: description,
    root: z.string().startsWith("/"),
    key: z.string().min(1).max(4096),
  }),
] as const;
type CloudRequest = z.infer<(typeof cloudRequests)[number]>;
export interface CloudResult {
  vault?: z.infer<typeof description>;
  pushed?: number;
  applied?: number;
  unreadable?: number;
  tooLarge?: number;
}

/**
 * What the vault gets from here, and what it may change here. Core itself keeps private threads on this Mac. On top of
 * that the desktop scope leaves out full provider transcripts.
 */
function shareable(entries: SyncEntry[]): SyncEntry[] {
  return entries.filter(({ payload }) => {
    const value = parseSyncPayload(payload);
    return value !== null && !(value.kind === "session" && value.transcript);
  });
}

/** Lets the user's other computers trust what is approved here, and the other way round. Without it, approved tasks go on waiting there. */
async function exchangeApprovers(config: VaultConfig, store: IngestStore, cache: string, transport: typeof fetch) {
  try {
    await enrollApprovalKey(config, loadOrCreateApprovalKey(cache), transport);
    const trusted = await fetchApproverKeyIds(config, transport);
    if (trusted) store.setTrustedApproverKeys(trusted);
  } catch {
    // Everything else can still be shared. The next synchronization tries again.
    console.error("Approval keys unavailable");
  }
}

export async function cloud(request: CloudRequest, cache: string): Promise<CloudResult> {
  const file = join(cache, "vault.json");
  const config = lstatSync(file, { throwIfNoEntry: false })?.isFile() ? loadVaultConfig(file) : null;
  if (!config) {
    if (request.action === "vaultInfo") return {};
    throw new Error("No vault");
  }
  const { vaultId, relayUrl, mode } = config;
  const vault = description.parse({ vaultId, relayUrl, mode });
  const url = new URL(relayUrl);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
  ) {
    throw new Error("Invalid relay");
  }
  if (request.action === "vaultInfo") return { vault };
  if (
    vaultId !== request.vault.vaultId ||
    mode !== request.vault.mode ||
    relayUrl !== request.vault.relayUrl ||
    readBehaviorState(cache).paused
  )
    throw new Error("Check vault");
  const path = sharedRoot(cache, request.root);
  const signal = AbortSignal.timeout(45000);
  const transport: typeof fetch = (target, init) => fetch(target, { ...init, signal, redirect: "error" });
  const verified: typeof fetch = async (target, init) => {
    const result = await transport(target, init);
    const meta = z.object({ vault_id: z.literal(vaultId), mode: z.literal(mode) });
    if (result.ok) meta.parse(await result.clone().json());
    return result;
  };
  const key = await unlockVault(config, request.key, verified);
  const store = new IngestStore(join(cache, "ingest.db"));
  try {
    await exchangeApprovers(config, store, cache, transport);
    const source = store.syncSource(path);
    const client = new SyncClient(
      { ...source, snapshot: async () => shareable(await source.snapshot()), apply: (entries) => source.apply(shareable(entries)) },
      new HttpRelayStore(relayUrl, config.token, { fetchImpl: transport, waits: false }),
      key,
    );
    return await client.sync();
  } finally {
    key.fill(0);
    store.close();
  }
}
