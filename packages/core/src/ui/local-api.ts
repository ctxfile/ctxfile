import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { capabilities } from "../capabilities.js";
import type { ResolvedConfig } from "../config.js";
import type { Provider } from "../consult/providers.js";
import { consultProject } from "../local-tools.js";
import type { EncryptedStores } from "../memory/stores.js";
import { agreedDataDir, allowSettings, changeSessionSources, SESSION_SOURCES, sessionSources, wholeAllowed, wholeRequest } from "../permissions.js";
import { UserError } from "../user-error.js";
import { openEventStream, readJsonBody, sendJson } from "./http.js";

/**
 * The dashboard's side of what stays on this computer: encrypted memory,
 * playbooks, asking other models, and what the user allows. Whoever holds the
 * dashboard's token is the user, as for approving tasks.
 */

export interface LocalApiDeps {
  config: ResolvedConfig;
  /** Absent when the stores are off in this run. */
  stores?: EncryptedStores | null;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
  /** Replaces the models from the settings (tests). */
  providers?: () => Provider[];
}

const sources = z.array(z.enum(SESSION_SOURCES));
/** With `off`, only the named tools change. `on` alone is the whole list, as pages from before `off` send it. */
const sessionsBody = z.object({ on: sources, off: sources.optional() });
const settingsBody = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) });
const consultBody = z.object({ question: z.string().trim().min(1) });

/** How each feature stands and what the user allowed, for GET /state. */
export function localState({ config, homedir, env }: LocalApiDeps): Record<string, unknown> {
  const request = wholeRequest(config);
  const allowed = wholeAllowed(config, homedir);
  // A running ctxfile keeps the data folder it started with.
  const restart = allowed && ![null, config.cacheDir].includes(agreedDataDir(config, homedir));
  return {
    capabilities: capabilities(config, { homedir, env }),
    permissions: {
      sessions: { tools: SESSION_SOURCES, on: sessionSources(config.root, homedir) },
      settings: request && { ...request, allowed, restart },
    },
  };
}

/** The id after `prefix`, or null when it can't be one: ids never hold a slash. */
function idAfter(pathname: string, prefix: string): string | null {
  try {
    const id = decodeURIComponent(pathname.slice(prefix.length));
    return id === "" || id.includes("/") ? null : id;
  } catch {
    return null;
  }
}

async function readBody<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.safeParse(await readJsonBody(req)).data ?? null;
  } catch {
    return null; // not JSON, or too large
  }
}

/** Answers a request for one of these features; false when it is for something else. */
export async function handleLocalApi(deps: LocalApiDeps, req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  try {
    return await route(deps, req, res, pathname);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    sendJson(res, 409, { error: error.message });
    return true;
  }
}

async function route(deps: LocalApiDeps, req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  const { config, homedir } = deps;
  const path = pathname.slice("/api/internal/".length);
  const called = `${req.method ?? "GET"} ${path}`;

  if (called === "POST permissions/sessions") {
    const body = await readBody(req, sessionsBody);
    if (!body) sendJson(res, 400, { error: "Choose from the tools in the list." });
    else {
      const { on, off = SESSION_SOURCES } = body;
      sendJson(res, 200, { on: changeSessionSources(config.root, { on, off }, homedir) });
    }
    return true;
  }
  if (called === "POST permissions/settings") {
    const body = await readBody(req, settingsBody);
    if (!body) sendJson(res, 400, { error: "Reload the page and look at the settings again." });
    else {
      allowSettings(config, body.hash, homedir);
      sendJson(res, 200, { allowed: true });
    }
    return true;
  }

  const kind = /^(memory|playbooks|consult)(\/|$)/.exec(path)?.[1];
  if (!kind) return false;
  const stores = deps.stores ?? null;
  if (!stores) {
    sendJson(res, 503, { error: "This is unavailable in this run (the local stores are off)." });
    return true;
  }

  if (called === "GET memory") {
    const memory = await stores.savedMemory();
    // All of them: an entry the user can't see is one they can't check or forget.
    const entries = memory?.agentIds().flatMap((agentId) => memory.recall(agentId, "", Number.POSITIVE_INFINITY)) ?? [];
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    sendJson(res, 200, {
      entries: entries.map(({ id, agentId, content, createdAt, provenance }) => ({ id, agentId, content, createdAt, provenance })),
    });
    return true;
  }
  if (called === "GET playbooks") {
    sendJson(res, 200, { entries: (await stores.savedPlaybooks())?.list() ?? [] });
    return true;
  }
  if (called === "POST consult") {
    await streamConsult(deps, req, res);
    return true;
  }
  if (req.method === "DELETE" && kind !== "consult") {
    const id = idAfter(pathname, `/api/internal/${kind}/`);
    if (id === null) sendJson(res, 400, { error: "bad path" });
    else if (kind === "memory") sendJson(res, 200, { forgotten: (await stores.savedMemory())?.forget(id) ?? false });
    else sendJson(res, 200, { removed: (await stores.savedPlaybooks())?.remove(id) ?? false });
    return true;
  }
  return false;
}

async function streamConsult(deps: LocalApiDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req, consultBody);
  if (!body) {
    sendJson(res, 400, { error: "Write a question first." });
    return;
  }
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const send = openEventStream(res);
  try {
    const { answers, diff } = await consultProject(deps.config, deps, {
      question: body.question,
      signal: gone.signal,
      onStart: (names) => names.forEach((provider) => send("provider:start", { provider })),
      onAnswer: ({ provider, answer, error }) => send("provider:answer", { provider, answer, error: error ?? null }),
    });
    send("diff", { diff, answers });
    send("done", {});
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`ctxfile ui: consult failed: ${error instanceof Error ? error.message : String(error)}`);
    send("error", { message: error instanceof UserError ? error.message : "The models could not be asked. Try again." });
  }
  res.end();
}
