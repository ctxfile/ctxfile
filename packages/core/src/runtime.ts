import path from "node:path";
import type { ResolvedConfig } from "./config.js";
import { fileConnector } from "./connectors/file.js";
import { gitConnector } from "./connectors/git.js";
import { createNotionConnector } from "./connectors/notion.js";
import { createOllamaSummarizer } from "./connectors/ollama.js";
import type { Connector, Summarizer } from "./connectors/types.js";
import { createSessionConnectors } from "./connectors/sessions/index.js";
import { createVaultConnectors } from "./connectors/vault.js";
import { createSnapshotService, type SnapshotService } from "./engine/service.js";
import { getOrCreateKey } from "./memory/keychain.js";
import { openEncryptedStores, type EncryptedStores } from "./memory/stores.js";
import { SnapshotCache } from "./storage/cache.js";
import { IngestStore } from "./storage/ingest-store.js";

export interface RuntimeOptions {
  /** Pass null to disable snapshot caching (e.g. in tests). */
  cache?: SnapshotCache | null;
  connectors?: Connector[];
  summarizer?: Summarizer | null;
  /** Store for agent-reported sessions; pass null to disable (tests). */
  ingest?: IngestStore | null;
  /** False leaves out the chats of other tools whatever the user allowed: they never go out over HTTP. */
  sessions?: boolean;
  /** Encrypted memory and playbooks; opened on first use. */
  stores?: EncryptedStores;
  /** Where the user's permissions are kept (tests). */
  homedir?: string;
}

export interface Runtime {
  connectors: Connector[];
  summarizer: Summarizer | null;
  cache: SnapshotCache | null;
  ingest: IngestStore | null;
  service: SnapshotService;
  stores: EncryptedStores;
}

export function createRuntime(config: ResolvedConfig, options: RuntimeOptions = {}): Runtime {
  const connectors = options.connectors ?? [
    fileConnector,
    gitConnector,
    createNotionConnector({ homedir: options.homedir }),
    ...createVaultConnectors(config, options.homedir),
    ...(options.sessions === false ? [] : createSessionConnectors(options.homedir)),
  ];
  const summarizer = options.summarizer === undefined ? createOllamaSummarizer({ homedir: options.homedir }) : options.summarizer;
  const cache =
    options.cache === undefined ? new SnapshotCache(path.join(config.cacheDir, "cache.db")) : options.cache;
  // Follows the cache switch: cache: null (tests) implies no ingest store
  // either, so hermetic runs never touch ~/.ctxfile.
  const ingest =
    options.ingest !== undefined
      ? options.ingest
      : options.cache === null
        ? null
        : new IngestStore(path.join(config.cacheDir, "ingest.db"));
  const service = createSnapshotService(config, { cache, connectors, summarizer, ingest, homedir: options.homedir });
  const stores = options.stores ?? openEncryptedStores(config.cacheDir, (request) => getOrCreateKey({ ...request, homedir: options.homedir }));
  return { connectors, summarizer, cache, ingest, service, stores };
}
