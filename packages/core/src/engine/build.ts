import type { ResolvedConfig } from "../config.js";
import type { Connector, SnapshotHints, Summarizer } from "../connectors/types.js";
import { UserError } from "../user-error.js";
import { VERSION } from "../version.js";
import { estimateTokens, TokenBudget } from "./tokens.js";
import type { BuildEvent, ConnectorStatus, ContextObject, ContextScope } from "./types.js";

function emptyContext(config: ResolvedConfig): ContextObject {
  return {
    meta: {
      name: "ctxfile",
      version: VERSION,
      generatedAt: new Date().toISOString(),
      root: config.root,
      tokenBudget: config.tokenBudget,
      tokensUsed: 0,
      connectors: [],
    },
    plan: null,
    keyFiles: [],
    gitState: null,
    notionPages: [],
    sessionSummary: null,
  };
}

function mergePartial(ctx: ContextObject, partial: Partial<ContextObject>): void {
  if (partial.plan !== undefined && partial.plan !== null) ctx.plan = partial.plan;
  if (partial.keyFiles) ctx.keyFiles.push(...partial.keyFiles);
  if (partial.gitState !== undefined && partial.gitState !== null) ctx.gitState = partial.gitState;
  if (partial.notionPages) ctx.notionPages.push(...partial.notionPages);
  if (partial.sessions && partial.sessions.length > 0) {
    ctx.sessions = [...(ctx.sessions ?? []), ...partial.sessions];
  }
  if (partial.notes && partial.notes.length > 0) {
    ctx.notes = [...(ctx.notes ?? []), ...partial.notes];
  }
  if (partial.sessionSummary !== undefined && partial.sessionSummary !== null) {
    ctx.sessionSummary = partial.sessionSummary;
  }
}

/** What a snapshot says about a failure. Snapshots go to agents and into files, and a raw error can hold paths of this computer. */
function failure(name: string, error: unknown, plain: string): string {
  if (error instanceof UserError) return error.message;
  console.error(`ctxfile: ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  return plain;
}

export async function buildContext(
  config: ResolvedConfig,
  connectors: Connector[],
  summarizer: Summarizer | null,
  scope: ContextScope = "full",
  onEvent?: (event: BuildEvent) => void,
  hints?: SnapshotHints
): Promise<ContextObject> {
  // Listener bugs must never break a snapshot build.
  const emit = (event: BuildEvent): void => {
    try {
      onEvent?.(event);
    } catch {
      /* ignore */
    }
  };
  const ctx = emptyContext(config);
  const budget = new TokenBudget(config.tokenBudget);

  const run = async (connector: Connector): Promise<ConnectorStatus & { partial?: Partial<ContextObject> }> => {
    const started = Date.now();
    emit({ type: "connector:start", name: connector.name });
    if (!connector.isEnabled(config)) {
      const status: ConnectorStatus = { name: connector.name, status: "skipped", durationMs: Date.now() - started };
      emit({ type: "connector:done", connector: status });
      return status;
    }
    try {
      const partial = await connector.snapshot({ config, budget, hints });
      const status: ConnectorStatus = { name: connector.name, status: "ok", durationMs: Date.now() - started };
      emit({ type: "connector:done", connector: status });
      return { ...status, partial };
    } catch (error) {
      const status: ConnectorStatus = {
        name: connector.name,
        status: "error",
        error: failure(connector.name, error, "This couldn't be read."),
        durationMs: Date.now() - started,
      };
      emit({ type: "connector:done", connector: status });
      return status;
    }
  };

  const early = await Promise.all(connectors.map((connector) => (connector.first ? run(connector) : null)));
  for (const result of await Promise.all(connectors.map((connector, i) => early[i] ?? run(connector)))) {
    const { partial, ...status } = result;
    ctx.meta.connectors.push(status);
    if (partial) mergePartial(ctx, partial);
  }

  if (summarizer) {
    const started = Date.now();
    emit({ type: "connector:start", name: summarizer.name });
    if (!summarizer.isEnabled(config)) {
      const status: ConnectorStatus = { name: summarizer.name, status: "skipped", durationMs: 0 };
      ctx.meta.connectors.push(status);
      emit({ type: "connector:done", connector: status });
    } else {
      try {
        ctx.sessionSummary = await summarizer.summarize(ctx, config);
        const status: ConnectorStatus = { name: summarizer.name, status: "ok", durationMs: Date.now() - started };
        ctx.meta.connectors.push(status);
        emit({ type: "connector:done", connector: status });
      } catch (error) {
        const status: ConnectorStatus = {
          name: summarizer.name,
          status: "error",
          error: failure(summarizer.name, error, "This couldn't be made."),
          durationMs: Date.now() - started,
        };
        ctx.meta.connectors.push(status);
        emit({ type: "connector:done", connector: status });
      }
    }
  }

  ctx.meta.tokensUsed = estimateTokens(JSON.stringify(ctx));
  emit({ type: "tokens", tokensUsed: ctx.meta.tokensUsed, tokenBudget: config.tokenBudget });
  emit({ type: "done", generatedAt: ctx.meta.generatedAt });
  return filterScope(ctx, scope);
}

export function filterScope(ctx: ContextObject, scope: ContextScope): ContextObject {
  if (scope === "full") return ctx;
  return {
    meta: ctx.meta,
    plan: scope === "plan" ? ctx.plan : null,
    keyFiles: scope === "files" ? ctx.keyFiles : [],
    gitState: scope === "git" ? ctx.gitState : null,
    notionPages: scope === "files" ? ctx.notionPages : [],
    sessionSummary: null,
    ...(scope === "files" && ctx.notes !== undefined ? { notes: ctx.notes } : {}),
  };
}
