import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
  HttpRelayStore,
  IngestStore,
  loadVaultConfig,
  parseSyncPayload,
  readBehaviorState,
  SyncClient,
  unlockVault,
  type SyncEntry,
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

// The desktop scope deliberately excludes full provider transcripts and private threads.
function publicEntries(entries: SyncEntry[], store: IngestStore, path: string) {
  const parsed = entries.map((entry) => ({ entry, value: parseSyncPayload(entry.payload) }));
  const hidden = new Set<string>();
  for (const { value } of parsed) {
    if (value?.kind === "thread" && value.private) hidden.add(value.title.toLowerCase());
  }
  return parsed.flatMap(({ entry, value }) => {
    if (!value) return [];
    if (value.kind === "memory") return [entry];
    if (value.kind === "session" && value.transcript) return [];
    const thread =
      value.kind === "session"
        ? value.thread_title
        : value.kind === "thread"
          ? value.title
          : z.object({ thread: z.string() }).safeParse(value).data?.thread;
    if (typeof thread !== "string" || hidden.has(thread.toLowerCase()) || store.threadIsPrivate(path, thread))
      return [];
    return [entry];
  });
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
    const source = store.syncSource(path);
    const client = new SyncClient(
      {
        ...source,
        snapshot: async () => publicEntries(await source.snapshot(), store, path),
        apply: (entries) => source.apply(publicEntries(entries, store, path)),
      },
      new HttpRelayStore(relayUrl, config.token, { fetchImpl: transport }),
      key,
    );
    return await client.sync();
  } finally {
    key.fill(0);
    store.close();
  }
}
