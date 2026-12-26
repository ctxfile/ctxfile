import { statSync } from "node:fs";
import os from "node:os";
import type { ResolvedConfig } from "../config.js";
import { tokenizeTitle } from "../connectors/vault-frontmatter.js";
import type { Connector, SnapshotHints, Summarizer } from "../connectors/types.js";
import { mergeIngestedSessions } from "../ingest.js";
import { permissionsPath, settingsAllowed } from "../permissions.js";
import type { SnapshotCache } from "../storage/cache.js";
import type { IngestStore } from "../storage/ingest-store.js";
import { UserError } from "../user-error.js";
import { VERSION } from "../version.js";
import { buildContext, filterScope } from "./build.js";
import type { BuildEvent, ContextObject, ContextScope } from "./types.js";

/**
 * Another one after every answer the user saved, also with an older ctxfile.
 * Comparing what is allowed would miss a yes given and taken back in between.
 */
function answersStamp(homedir = os.homedir()): string {
  try {
    // Each answer is a new file, put in place of the last.
    const { ino, ctimeNs } = statSync(permissionsPath(homedir), { bigint: true });
    return `${ino}.${ctimeNs}`;
  } catch {
    return "none";
  }
}

export interface SnapshotService {
  /** A private thread is in no snapshot. A rule the user stated there and then
      approved is, unless `withPrivate` is false. */
  getContext(scope?: ContextScope, options?: { withPrivate?: boolean }): Promise<ContextObject>;
  rebuild(onEvent?: (event: BuildEvent) => void): Promise<ContextObject>;
  /** Fresh cache hit only (cacheMaxAgeMs), scope-filtered; null means a rebuild is needed. */
  getCached(scope?: ContextScope): ContextObject | null;
  latestCached(): ContextObject | null;
  recentSnapshots(limit?: number): { createdAt: number; tokensUsed: number }[];
}

/** How often a snapshot is made again because what the user allows changed in the meantime. */
const MAX_BUILDS = 3;

export function createSnapshotService(
  config: ResolvedConfig,
  deps: {
    cache: SnapshotCache | null;
    connectors: Connector[];
    summarizer: Summarizer | null;
    /** Agent-reported sessions merged into every snapshot (parser wins on id). */
    ingest?: IngestStore | null;
    /** Where the user's permissions are kept (tests). */
    homedir?: string;
  }
): SnapshotService {
  const { cache, connectors, summarizer } = deps;
  const ingest = deps.ingest ?? null;
  // Config fields that change snapshot output — a change invalidates the cache.
  // Read on every use: the user can turn a tool's chats on or off meanwhile,
  // and a snapshot that has them must not be served once they are off.
  const staticFingerprint = (): string => JSON.stringify({
    // An older version may have let in what this one leaves out.
    version: VERSION,
    tokenBudget: config.tokenBudget,
    maxFileTokens: config.maxFileTokens,
    include: config.include,
    exclude: config.exclude,
    notionPageIds: config.notion.pageIds,
    ollama: config.ollama.summarize ? config.ollama.model : null,
    connectors: connectors.filter((c) => c.isEnabled(config)).map((c) => c.name),
    vaults: config.vaults,
    // So what the user just allowed shows at once.
    allowed: settingsAllowed(config, deps.homedir),
    // And what they just made private no longer does.
    private: privateSessionIds(),
  });

  /** Null when that can't be told. Then a snapshot is made without any chats, and none that has some is used again. */
  function privateSessionIds(): string[] | null {
    try {
      return ingest?.privateSessionIds(config.root) ?? [];
    } catch (error) {
      console.error("ctxfile: can't tell which threads are private, so all chats are left out:", error);
      return null;
    }
  }

  /** Thread-relevance hints (spec §5): titles+tags of the 5 most-recently-
      active non-private threads. Tags are empty until a write path ships;
      titles carry the signal today. Never fails a snapshot. Arrays are
      sorted so a same-set reorder of threads (no actual relevance change)
      does not change the fingerprint — selection is set-based, not
      order-sensitive. */
  function computeHints(): SnapshotHints | undefined {
    if (!ingest) return undefined;
    try {
      const threads = ingest
        .listThreads(config.root)
        .filter((t) => !t.private)
        .slice(0, 5);
      const threadTags = [...new Set(threads.flatMap((t) => t.tags.map((tag) => tag.toLowerCase())))].sort();
      const threadTitleTokens = [...new Set(threads.flatMap((t) => tokenizeTitle(t.title)))].sort();
      if (threadTags.length === 0 && threadTitleTokens.length === 0) return undefined;
      return { threadTags, threadTitleTokens };
    } catch {
      return undefined;
    }
  }

  /** Hints participate in cache identity: a thread change must re-rank notes,
      not serve the stale selection (panel finding). But when no vaults are
      configured nothing ever consumes hints, so gate them out entirely —
      otherwise thread churn alone (with zero snapshot-visible effect) still
      invalidates every cached snapshot. Keeping the same `{ staticFingerprint,
      hints }` shape (hints: null) means downstream prefix matching (see
      `latestCached`) only ever has to reason about one string shape. */
  function fingerprintFor(hints: SnapshotHints | undefined): string {
    const effectiveHints = config.vaults.length === 0 ? null : hints ?? null;
    return JSON.stringify({ staticFingerprint: staticFingerprint(), hints: effectiveHints });
  }

  async function rebuildWith(hints: SnapshotHints | undefined, onEvent?: (event: BuildEvent) => void): Promise<ContextObject> {
    for (let tries = 0; tries < MAX_BUILDS; tries += 1) {
      const answers = answersStamp(deps.homedir);
      const fingerprint = fingerprintFor(hints);
      const built = await buildContext(config, connectors, summarizer, "full", onEvent, hints);
      // The user took back or gave a yes while it was made, so it may hold what is no longer allowed.
      if (answersStamp(deps.homedir) !== answers || fingerprintFor(hints) !== fingerprint) continue;
      const ctx = withIngested(built);
      cache?.save(config.root, ctx, fingerprint);
      return ctx;
    }
    throw new UserError("This project's settings keep changing. Try again in a moment.");
  }

  function withIngested(ctx: ContextObject): ContextObject {
    if (!ingest) return ctx;
    // A private thread is in no snapshot, however its chats are read.
    const isPrivate = privateSessionIds();
    if (isPrivate === null) return { ...ctx, sessions: undefined };
    const hidden = new Set(isPrivate);
    const chats = ctx.sessions?.filter(({ sessionId }) => !hidden.has(sessionId));
    try {
      return { ...ctx, sessions: mergeIngestedSessions(chats, ingest.listPublic(config.root)) };
    } catch (error) {
      // A broken ingest store must never fail a snapshot.
      console.error("ctxfile: the saved sessions can't be read:", error);
      return { ...ctx, sessions: chats };
    }
  }

  async function rebuild(onEvent?: (event: BuildEvent) => void): Promise<ContextObject> {
    return rebuildWith(computeHints(), onEvent);
  }

  /** Memory is attached after the cache, never stored in it: an approval or
      import must show on the very next call, not after cacheMaxAgeMs. */
  function withMemory(ctx: ContextObject, scope: ContextScope, withPrivate = true): ContextObject {
    if (scope !== "full" || !ingest) return ctx;
    try {
      const memory = ingest.memory.contextMemory(config.root, withPrivate);
      return memory ? { ...ctx, memory } : ctx;
    } catch {
      // A broken memory table must never fail a snapshot.
      return ctx;
    }
  }

  return {
    rebuild,
    async getContext(scope: ContextScope = "full", { withPrivate = true } = {}): Promise<ContextObject> {
      // Compute hints once and reuse for both the lookup and a possible
      // rebuild — computeHints() re-queries the ingest store, so doing it
      // twice per miss was a redundant query on every cache miss.
      const hints = computeHints();
      const cached = cache?.latest(config.root, config.cacheMaxAgeMs, fingerprintFor(hints));
      if (cached) return withMemory(filterScope(cached, scope), scope, withPrivate);
      return withMemory(filterScope(await rebuildWith(hints), scope), scope, withPrivate);
    },
    getCached(scope: ContextScope = "full"): ContextObject | null {
      const cached = cache?.latest(config.root, config.cacheMaxAgeMs, fingerprintFor(computeHints()));
      return cached ? withMemory(filterScope(cached, scope), scope) : null;
    },
    latestCached(): ContextObject | null {
      if (!cache) return null;
      // "Any age, latest snapshot" (dashboard /state) must survive thread
      // churn even though the exact fingerprint (which folds in hints)
      // changes on every ingest. Match on the static-config prefix only, so
      // any hints variant of the current config still resolves.
      const fpPrefix = `{"staticFingerprint":${JSON.stringify(staticFingerprint())}`;
      return cache.latestByPrefix(config.root, Number.POSITIVE_INFINITY, fpPrefix);
    },
    recentSnapshots(limit = 20): { createdAt: number; tokensUsed: number }[] {
      return cache?.recent(config.root, limit) ?? [];
    },
  };
}
