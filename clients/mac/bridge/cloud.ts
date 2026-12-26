import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
  deriveBlobId,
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
  type RelayStore,
  type SessionSyncPayload,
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
}

interface Shared {
  entry: SyncEntry;
  /** Sent only if the vault already has the record of this name, because it would tell something new otherwise. */
  after?: string;
}

/** A removed session: which one it was, and nothing of what was in it. */
function removal(entry: SyncEntry, session: SessionSyncPayload): SyncEntry {
  const rest: SessionSyncPayload = {
    ...session,
    summary: "",
    key_decisions: [],
    files_touched: [],
    open_items: [],
    thread_title: null,
    continues_from: null,
    state: null,
    gotchas: [],
    artifacts: [],
    suggested_first_prompt: null,
    transcript: null,
  };
  return { ...entry, payload: new TextEncoder().encode(JSON.stringify(rest)) };
}

// The desktop scope deliberately excludes full provider transcripts and what is in private threads.
// The mark itself goes along, or the user's other computers would go on sharing a thread that became private.
// So do its freeze, and that something was removed.
function publicEntries(entries: SyncEntry[], store: IngestStore, path: string): Shared[] {
  const known = new Set(store.listThreads(path).map(({ title }) => title.toLowerCase()));
  const parsed = entries.map((entry) => ({ entry, value: parseSyncPayload(entry.payload) }));
  // Private threads that aren't here, whose mark is all there is to go by.
  const hidden = new Set(parsed.flatMap(({ value }) => (value?.kind === "thread" && value.private && !known.has(value.title.toLowerCase()) ? [value.title.toLowerCase()] : [])));
  return parsed.flatMap(({ entry, value }): Shared[] => {
    if (!value) return [];
    const itself = { entry, after: entry.naturalId };
    // A rule that waits for approval may have been given in a private thread. The store doesn't keep in which.
    if (value.kind === "memory") return [value.scope === "project" && value.status === "pending" ? itself : { entry }];
    if (value.kind === "session" && value.deleted) return [{ ...itself, entry: removal(entry, value) }];
    if (value.kind === "session" && value.transcript) return [];
    if (value.kind === "session" && value.thread_title === null) return [{ entry }];
    const thread = value.kind === "thread" ? value.title : value.kind === "session" ? value.thread_title : value.thread;
    if (typeof thread !== "string" || hidden.has(thread.toLowerCase())) return [];
    if (value.kind === "thread") return [value.private ? itself : { entry }];
    if (!store.threadIsPrivate(path, thread)) return [{ entry }];
    return value.kind === "task_freeze" ? [{ entry, after: "thread:" + thread.toLowerCase() }] : [];
  });
}

/** Sends some records only if the vault already has another one, or an earlier version of the same. */
function discreet(relay: RelayStore, after: ReadonlyMap<string, string>): RelayStore {
  const kept = new Set<string>();
  return {
    async list() {
      const all = await relay.list();
      for (const { id } of all) kept.add(id);
      return all;
    },
    get: (id) => relay.get(id),
    async put(id, ...rest) {
      const needed = after.get(id);
      return needed !== undefined && !kept.has(needed) ? false : relay.put(id, ...rest);
    },
  };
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
    const after = new Map<string, string>();
    const client = new SyncClient(
      {
        ...source,
        async snapshot() {
          const shared = publicEntries(await source.snapshot(), store, path);
          after.clear();
          for (const { entry, after: needed } of shared) {
            if (needed) after.set(await deriveBlobId(key, entry.naturalId), await deriveBlobId(key, needed));
          }
          return shared.map(({ entry }) => entry);
        },
        async apply(entries) {
          const isThread = ({ payload }: SyncEntry) => parseSyncPayload(payload)?.kind === "thread";
          const wanted = () => publicEntries(entries, store, path).map(({ entry }) => entry);
          // Threads first: whether one is private here decides about what is in it.
          const threads = await source.apply(wanted().filter(isThread));
          return threads + (await source.apply(wanted().filter((entry) => !isThread(entry))));
        },
      },
      discreet(new HttpRelayStore(relayUrl, config.token, { fetchImpl: transport }), after),
      key,
    );
    return await client.sync();
  } finally {
    key.fill(0);
    store.close();
  }
}
