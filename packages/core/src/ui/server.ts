import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { loadOrCreateApprovalKey, presentTask, trustedApproverKeys, type ApprovalKey } from "../approval-keys.js";
import type { ResolvedConfig } from "../config.js";
import { filterScope } from "../engine/build.js";
import { CONTEXT_SCOPES, type ContextObject, type ContextScope } from "../engine/types.js";
import type { SnapshotService } from "../engine/service.js";
import { inspectLicenseKey } from "../license-inspect.js";
import { storeLicenseKey } from "../license-store.js";
import { extractJsonPayload, memoryImportPrompt, memoryInputSchema, withMemoryDefaults } from "../memory.js";
import type { ProModule, ProUiFeatures } from "../plugin.js";
import type { IngestStore } from "../storage/ingest-store.js";
import type { MemoryListScope, MemoryListStatus, MemoryStore } from "../storage/memory-store.js";
import { readTasksSwitch, writeTasksSwitch } from "../storage/task-store.js";
import {
  isOpenState,
  TASK_CAPABILITIES,
  taskContentHash,
  type HumanAction,
  type HumanContext,
  type TaskCapability,
  type TaskTransition,
  type TaskRecord,
} from "../tasks.js";
import { VERSION } from "../version.js";
import { memoryMap } from "./memory-map.js";
import { hostAllowed, tokenMatches } from "./security.js";
import { isWaitingOnYou, taskView, type TaskView } from "./task-view.js";

export const DEFAULT_UI_PORT = 4747;
const MAX_BODY_BYTES = 64 * 1024;
/** A pasted memory export can hold 100 entries of up to 1,000 chars each. */
const MAX_IMPORT_BODY_BYTES = 512 * 1024;
/** Task ids are `t_` + 20 lowercase hex characters (newTaskId). */
const TASK_ID = /^t_[0-9a-f]{20}$/;
const MAX_REASON_CHARS = 1_000;
const MAX_THREAD_CHARS = 200;
const NO_FEATURES: ProUiFeatures = { sessions: false, memory: false, consult: false, voice: false };
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";

export interface UiServerDeps {
  config: ResolvedConfig;
  service: SnapshotService;
  pro: ProModule | null;
  proActive: boolean;
  token: string;
  staticDir?: string;
  homedir?: string;
  /** Free imported memory (core, not Pro); null/absent when the store is off. */
  memory?: MemoryStore | null;
  /** Cross-agent tasks and the Phase 0 gate counters (the shared ingest
      store); null/absent when the store is off. */
  ingest?: UiIngestStore | null;
  /** Clock override for tests. */
  now?: () => number;
}

/** The slice of the ingest store the dashboard uses. */
export type UiIngestStore = Pick<IngestStore, "tasks" | "gateCounts" | "trustedApproverKeyIds" | "listClients" | "mapRows">;

export interface TaskCountsView {
  open: number;
  /** Agent proposals still in the proposed state. */
  proposals: number;
  awaitingApproval: number;
  /** Open tasks that need a decision from the user (effects and unapproved proposals). */
  waiting: number;
  finished: number;
}

export interface TaskListResponse {
  tasks: TaskView[];
  /** The global kill switch (`ctxfile tasks off`). */
  off: boolean;
  proposals: "ask" | "require_approval";
  counts: TaskCountsView;
  /** Titles of this project's threads (among those with tasks) frozen for tasks. */
  frozen_threads: string[];
}

/** A request body the task routes refuse; its message is written for people. */
class BodyError extends Error {}

/** Optional human-written reason: trimmed, at most 1,000 characters. */
function optionalReason(body: Record<string, unknown>): string | undefined {
  const reason = body["reason"];
  if (reason === undefined || reason === null) return undefined;
  if (typeof reason !== "string") throw new BodyError("reason must be a string");
  const trimmed = reason.trim();
  if (trimmed.length > MAX_REASON_CHARS) throw new BodyError(`reason is limited to ${MAX_REASON_CHARS} characters`);
  return trimmed === "" ? undefined : trimmed;
}

function optionalHash(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new BodyError(`${field} must be a 64-character hex hash`);
  return value;
}

/** Granted capabilities: absent means the model's default (requested minus
    side effects); present must name only known capabilities. Whether each was
    requested is the model's check, so the CLI and dashboard refuse alike. */
function optionalGranted(body: Record<string, unknown>): TaskCapability[] | undefined {
  const granted = body["granted"];
  if (granted === undefined || granted === null) return undefined;
  if (!Array.isArray(granted) || granted.length > TASK_CAPABILITIES.length * 2) {
    throw new BodyError("granted must be an array of capabilities");
  }
  const out: TaskCapability[] = [];
  for (const cap of granted) {
    if (typeof cap !== "string" || !(TASK_CAPABILITIES as readonly string[]).includes(cap)) {
      throw new BodyError(`unknown capability ${JSON.stringify(cap)}; use one of ${TASK_CAPABILITIES.join(", ")}`);
    }
    out.push(cap as TaskCapability);
  }
  return out;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

/** Everything /state serves is a summary; secret VALUES (tokens, keys) never appear. */
function buildState(deps: UiServerDeps): unknown {
  const { config, service, pro, proActive } = deps;
  const latest = service.latestCached();
  return {
    version: VERSION,
    root: config.root,
    license: {
      installed: pro !== null,
      active: proActive,
      status: pro?.licenseStatus() ?? null,
      features: (proActive && pro?.ui?.features()) || NO_FEATURES,
      licenseInfo: proActive ? (pro?.ui?.licenseInfo?.() ?? null) : null,
    },
    config: {
      tokenBudget: config.tokenBudget,
      maxFileTokens: config.maxFileTokens,
      cacheMaxAgeMs: config.cacheMaxAgeMs,
      include: config.include,
      exclude: config.exclude,
      notion: { configured: config.notion.token !== null, pageCount: config.notion.pageIds.length },
      ollama: { summarize: config.ollama.summarize, model: config.ollama.model, baseUrl: config.ollama.baseUrl },
      consult: { providers: config.consult.providers.map((p) => ({ type: p.type, model: p.model ?? null })) },
      voice: { configured: config.voice.whisperPath !== null && config.voice.modelPath !== null },
      telemetry: { enabled: config.telemetry.enabled },
    },
    latest: latest
      ? {
          generatedAt: latest.meta.generatedAt,
          tokensUsed: latest.meta.tokensUsed,
          tokenBudget: latest.meta.tokenBudget,
          connectors: latest.meta.connectors,
        }
      : null,
    recent: service.recentSnapshots(20),
  };
}

function proGate(
  deps: UiServerDeps,
  feature: keyof ProUiFeatures,
  res: ServerResponse
): NonNullable<ProModule["ui"]> | null {
  const ui = deps.proActive ? deps.pro?.ui : undefined;
  if (!ui || !ui.features()[feature]) {
    sendJson(res, 403, { error: "pro feature not available", feature, licensed: false });
    return null;
  }
  return ui;
}

export function createUiServer(deps: UiServerDeps): Server {
  const clock = deps.now ?? Date.now;
  /** This device's approval key, loaded (or minted) on the first decision. */
  let approvalKey: ApprovalKey | null = null;

  const server = createHttpServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      console.error(`ctxfile ui: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = (server.address() as AddressInfo | null)?.port ?? 0;
    if (!hostAllowed(req.headers.host, port)) {
      sendJson(res, 403, { error: "forbidden host" });
      return;
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    if (url.pathname.startsWith("/api/internal/")) {
      const auth = req.headers.authorization;
      const provided = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
      if (!tokenMatches(deps.token, provided)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      await handleApi(req, res, url);
      return;
    }

    handleStatic(req, res, url);
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const route = `${req.method ?? "GET"} ${url.pathname}`;

    if (route === "GET /api/internal/state") {
      sendJson(res, 200, buildState(deps));
      return;
    }

    if (route === "GET /api/internal/context") {
      const scope = (url.searchParams.get("scope") ?? "full") as ContextScope;
      if (!CONTEXT_SCOPES.includes(scope)) {
        sendJson(res, 400, { error: `invalid scope "${scope}"` });
        return;
      }
      // Join the shared single-flight rebuild so a cold /context can never run
      // a second build concurrently with POST /snapshot.
      const cached = deps.service.getCached(scope);
      sendJson(res, 200, cached ?? filterScope(await rebuildShared(), scope));
      return;
    }

    if (route === "GET /api/internal/license") {
      sendJson(res, 200, {
        installed: deps.pro !== null,
        active: deps.proActive,
        status: deps.pro?.licenseStatus() ?? null,
        features: (deps.proActive && deps.pro?.ui?.features()) || NO_FEATURES,
        licenseInfo: deps.proActive ? (deps.pro?.ui?.licenseInfo?.() ?? null) : null,
      });
      return;
    }

    if (route === "POST /api/internal/license") {
      let key: unknown;
      try {
        key = (await readJsonBody(req) as { key?: unknown }).key;
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "invalid body" });
        return;
      }
      if (typeof key !== "string" || key.length === 0) {
        sendJson(res, 400, { error: "body must be {\"key\": string}" });
        return;
      }
      const inspection = inspectLicenseKey(key);
      if (!inspection.ok) {
        sendJson(res, 400, { error: `refusing to store license: ${inspection.detail}` });
        return;
      }
      try {
        const { detail } = storeLicenseKey(key, deps.homedir);
        const next = deps.pro === null ? "; to download Pro, run in a terminal: ctxfile pro install" : "";
        sendJson(res, 200, { stored: true, detail: `${detail}${next}`, restartRequired: true });
      } catch (error) {
        console.error(
          `ctxfile ui: failed to store license key: ${error instanceof Error ? error.message : String(error)}`
        );
        sendJson(res, 500, { error: "failed to store license" });
      }
      return;
    }

    if (url.pathname === "/api/internal/memories" || url.pathname.startsWith("/api/internal/memories/")) {
      await handleMemories(req, res, url);
      return;
    }

    if (url.pathname === "/api/internal/tasks" || url.pathname.startsWith("/api/internal/tasks/")) {
      await handleTasks(req, res, url);
      return;
    }

    if (route === "GET /api/internal/handoff-stats") {
      const store = deps.ingest ?? null;
      if (!store) sendJson(res, 503, { error: "Handoff stats are unavailable in this run (the local store is off)." });
      else sendJson(res, 200, store.gateCounts(clock()));
      return;
    }

    if (route === "GET /api/internal/clients") {
      const store = deps.ingest ?? null;
      if (!store) sendJson(res, 503, { error: "The connected-agents list is unavailable in this run (the local store is off)." });
      else sendJson(res, 200, { clients: store.listClients(deps.config.root) });
      return;
    }

    if (route === "GET /api/internal/map") {
      const store = deps.ingest ?? null;
      if (!store) sendJson(res, 503, { error: "The map is unavailable in this run (the local store is off)." });
      else {
        const now = clock();
        sendJson(res, 200, memoryMap(store.mapRows(now, presenter(store)), { cacheDir: deps.config.cacheDir, homedir: deps.homedir ?? os.homedir(), now }));
      }
      return;
    }

    if (route === "GET /api/internal/playbooks") {
      const ui = proGate(deps, "memory", res);
      if (ui) {
        if (!ui.listPlaybooks) {
          sendJson(res, 200, { entries: [] });
          return;
        }
        sendJson(res, 200, { entries: await ui.listPlaybooks() });
      }
      return;
    }

    if ((req.method ?? "") === "DELETE" && url.pathname.startsWith("/api/internal/playbooks/")) {
      const ui = proGate(deps, "memory", res);
      if (ui) {
        let id: string;
        try {
          id = decodeURIComponent(url.pathname.slice("/api/internal/playbooks/".length));
        } catch {
          sendJson(res, 400, { error: "bad path" });
          return;
        }
        if (id.includes("/")) {
          sendJson(res, 400, { error: "bad path" });
          return;
        }
        sendJson(res, 200, { removed: ui.removePlaybook ? await ui.removePlaybook(id) : false });
      }
      return;
    }

    if (route === "GET /api/internal/memory") {
      const ui = proGate(deps, "memory", res);
      if (ui) sendJson(res, 200, { entries: await ui.listMemory() });
      return;
    }

    if ((req.method ?? "") === "DELETE" && url.pathname.startsWith("/api/internal/memory/")) {
      const ui = proGate(deps, "memory", res);
      if (ui) {
        let id: string;
        try {
          id = decodeURIComponent(url.pathname.slice("/api/internal/memory/".length));
        } catch {
          sendJson(res, 400, { error: "bad path" });
          return;
        }
        // Pro memory ids are opaque and never contain "/"; reject defensively.
        if (id.includes("/")) {
          sendJson(res, 400, { error: "bad path" });
          return;
        }
        sendJson(res, 200, { forgotten: await ui.forgetMemory(id) });
      }
      return;
    }

    if (route === "POST /api/internal/consult") {
      const ui = proGate(deps, "consult", res);
      if (!ui) return;
      if (!ui.consult) {
        sendJson(res, 501, { error: "consult UI streaming not implemented by this pro version" });
        return;
      }
      // SSE streaming over the POST response; writeSse arrives in Task 7.
      await streamConsult(req, res, ui);
      return;
    }

    // POST /api/internal/snapshot and GET /api/internal/events are added in Task 7.
    if (await handleSnapshotRoutes(req, res, url)) return;

    sendJson(res, 404, { error: "not found" });
  }

  // --- SSE hub -------------------------------------------------------------
  const sseClients = new Set<ServerResponse>();

  function openSse(res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    res.write(":ok\n\n");
    sseClients.add(res);
    res.on("close", () => sseClients.delete(res));
    res.on("error", () => sseClients.delete(res));
  }

  function broadcast(eventName: string, data: unknown): void {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  // --- single-flight snapshot runner ----------------------------------------
  // Shared by POST /snapshot and cold GET /context so at most one rebuild runs.
  let inflight: Promise<ContextObject> | null = null;
  let jobCounter = 0;

  function rebuildShared(): Promise<ContextObject> {
    if (!inflight) {
      inflight = Promise.resolve()
        .then(() => deps.service.rebuild((event) => broadcast(event.type, event)))
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  function startSnapshotJob(): { jobId: number; alreadyRunning: boolean } {
    if (inflight) return { jobId: jobCounter, alreadyRunning: true };
    jobCounter += 1;
    const jobId = jobCounter;
    rebuildShared().catch((error: unknown) => {
      broadcast("error", { message: error instanceof Error ? error.message : String(error) });
    });
    return { jobId, alreadyRunning: false };
  }

  async function handleSnapshotRoutes(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const route = `${req.method ?? "GET"} ${url.pathname}`;
    if (route === "POST /api/internal/snapshot") {
      sendJson(res, 202, startSnapshotJob());
      return true;
    }
    if (route === "GET /api/internal/events") {
      openSse(res);
      return true;
    }
    return false;
  }

  /** Free imported memory: list, prompt, paste-import, approve, reject. */
  async function handleMemories(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const store = deps.memory ?? null;
    const root = deps.config.root;
    const method = req.method ?? "GET";
    const sub = url.pathname.slice("/api/internal/memories".length);

    if (method === "GET" && sub === "/prompt") {
      const scope = url.searchParams.get("scope") === "project" ? "project" : "global";
      const mode = url.searchParams.get("mode") === "paste" ? "paste" : "mcp";
      sendJson(res, 200, { prompt: memoryImportPrompt({ scope, mode, projectName: path.basename(root) }) });
      return;
    }
    if (!store) {
      if (method === "GET" && sub === "") sendJson(res, 200, { available: false, entries: [], pending: 0 });
      else sendJson(res, 503, { error: "memory store unavailable in this run" });
      return;
    }
    if (method === "GET" && sub === "") {
      const scopeParam = url.searchParams.get("scope");
      const statusParam = url.searchParams.get("status");
      const scope: MemoryListScope = scopeParam === "global" || scopeParam === "project" ? scopeParam : "all";
      const status: MemoryListStatus = statusParam === "pending" || statusParam === "active" ? statusParam : "all";
      sendJson(res, 200, { available: true, entries: store.list(root, { scope, status }), pending: store.pendingCount(root) });
      return;
    }
    if (method === "POST" && sub === "/import") {
      let raw: unknown;
      try {
        const body = (await readJsonBody(req, MAX_IMPORT_BODY_BYTES)) as { text?: unknown; harness?: unknown };
        raw = typeof body.text === "string" ? extractJsonPayload(body.text) : body;
      } catch {
        sendJson(res, 400, { error: "Could not read that export. Paste the ```json block the assistant produced." });
        return;
      }
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        sendJson(res, 400, { error: "The export must be a JSON object." });
        return;
      }
      const parsed = memoryInputSchema.safeParse(withMemoryDefaults(raw as Record<string, unknown>, "dashboard"));
      if (!parsed.success) {
        sendJson(res, 400, {
          error: "The export does not match the memory schema.",
          issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })),
        });
        return;
      }
      const result = store.import(root, parsed.data);
      sendJson(res, 200, { ...result, complete: parsed.data.complete, scope: parsed.data.scope });
      return;
    }
    if (method === "POST" && sub === "/approve-all") {
      sendJson(res, 200, { approved: store.approveAllPending(root) });
      return;
    }
    const match = /^\/(\d{1,12})(\/approve)?$/.exec(sub);
    const id = match ? Number(match[1]) : NaN;
    if (match && method === "POST" && match[2] === "/approve") {
      sendJson(res, 200, { approved: store.approve(root, id) });
      return;
    }
    if (match && method === "DELETE" && match[2] === undefined) {
      sendJson(res, 200, { rejected: store.reject(root, id) });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  }

  // --- cross-agent tasks (free, core) ---------------------------------------
  // The human half of the task state machine. Every decision is signed with
  // this device's approval key, exactly like `ctxfile tasks` on a terminal.
  // The MCP server runs in another process; both share the SQLite file, so
  // the dashboard polls GET /tasks instead of listening for events.

  function humanContext(now: number): HumanContext {
    approvalKey ??= loadOrCreateApprovalKey(deps.config.cacheDir);
    return { now, via: "dashboard", signer: { key_id: approvalKey.keyId, public_key: approvalKey.publicKey, sign: approvalKey.sign } };
  }

  /** Approvals count only when they verify against this device's key or one
      its vault enrolled (learned at the last sync). */
  function presenter(store: UiIngestStore): (task: TaskRecord) => TaskRecord {
    const trusted = trustedApproverKeys(deps.config.cacheDir, store.trustedApproverKeyIds());
    return (task) => presentTask(task, trusted);
  }

  function buildTaskList(store: UiIngestStore, all: boolean, now: number): TaskListResponse {
    const root = deps.config.root;
    const every = store.tasks.list(root, now).map(presenter(store));
    const frozenByThread = new Map<string, boolean>();
    const frozen = (thread: string): boolean => {
      const key = thread.toLowerCase();
      let value = frozenByThread.get(key);
      if (value === undefined) {
        value = store.tasks.isFrozen(root, thread);
        frozenByThread.set(key, value);
      }
      return value;
    };
    const frozenThreads = new Map<string, string>();
    for (const task of every) if (frozen(task.thread)) frozenThreads.set(task.thread.toLowerCase(), task.thread);
    const open = every.filter((t) => isOpenState(t.state));
    return {
      tasks: every.filter((t) => all || isOpenState(t.state)).map((t) => taskView(t, now, frozen(t.thread))),
      off: readTasksSwitch(deps.config.cacheDir).off,
      proposals: deps.config.tasks.proposals,
      counts: {
        open: open.length,
        proposals: open.filter((t) => t.state === "proposed").length,
        awaitingApproval: open.filter((t) => t.state === "awaiting_approval").length,
        waiting: open.filter((t) => isWaitingOnYou(t, now)).length,
        finished: every.length - open.length,
      },
      frozen_threads: [...frozenThreads.values()],
    };
  }

  function sendTransition(
    res: ServerResponse,
    store: UiIngestStore,
    result: TaskTransition | { ok: false; code: "not_found"; error: string },
    now: number
  ): void {
    if (result.ok) {
      sendJson(res, 200, { task: taskView(presenter(store)(result.task), now, store.tasks.isFrozen(deps.config.root, result.task.thread)) });
      return;
    }
    const status =
      result.code === "not_found" ? 404 : result.code === "invalid_input" ? 400 : result.code === "forbidden" ? 403 : 409;
    sendJson(res, status, { error: result.error, code: result.code });
  }

  async function readObjectBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      throw new BodyError(error instanceof Error && error.message === "request body too large" ? error.message : "body must be JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BodyError("body must be a JSON object");
    return body as Record<string, unknown>;
  }

  async function handleTasks(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const store = deps.ingest ?? null;
    if (!store) {
      sendJson(res, 503, { error: "Tasks are unavailable in this run (the local store is off)." });
      return;
    }
    try {
      await routeTasks(req, res, url, store);
    } catch (error) {
      if (!(error instanceof BodyError)) throw error;
      sendJson(res, 400, { error: error.message });
    }
  }

  async function routeTasks(req: IncomingMessage, res: ServerResponse, url: URL, store: UiIngestStore): Promise<void> {
    const root = deps.config.root;
    const method = req.method ?? "GET";
    const sub = url.pathname.slice("/api/internal/tasks".length);
    const now = clock();

    if (method === "GET" && sub === "") {
      const state = url.searchParams.get("state") ?? "open";
      if (state !== "open" && state !== "all") {
        sendJson(res, 400, { error: 'state must be "open" or "all"' });
        return;
      }
      sendJson(res, 200, buildTaskList(store, state === "all", now));
      return;
    }

    if (method === "POST" && sub === "/switch") {
      const body = await readObjectBody(req);
      const off = body["off"];
      if (typeof off !== "boolean") throw new BodyError('body must be {"off": boolean}');
      writeTasksSwitch(deps.config.cacheDir, { off, at: new Date(now).toISOString() });
      sendJson(res, 200, { off });
      return;
    }

    if (method === "POST" && sub === "/freeze") {
      const body = await readObjectBody(req);
      const thread = typeof body["thread"] === "string" ? body["thread"].trim() : "";
      const frozen = body["frozen"];
      if (thread === "" || thread.length > MAX_THREAD_CHARS || typeof frozen !== "boolean") {
        throw new BodyError('body must be {"thread": string, "frozen": boolean}');
      }
      const canceled = store.tasks.freezeThread(root, thread, frozen, humanContext(now));
      if (canceled === null) {
        sendJson(res, 404, { error: `no thread "${thread}" in this project` });
        return;
      }
      sendJson(res, 200, { thread, frozen, canceled });
      return;
    }

    const match = /^\/([^/]+)\/(approve|reject|cancel|effect)$/.exec(sub);
    if (!match || method !== "POST") {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const id = match[1] ?? "";
    if (!TASK_ID.test(id)) {
      sendJson(res, 400, { error: "invalid task id" });
      return;
    }
    const body = await readObjectBody(req);
    const stored = store.tasks.get(root, id, now);
    const current = stored ? presenter(store)(stored) : null;
    if (!current) {
      sendJson(res, 404, { error: `no task ${id} in this project`, code: "not_found" });
      return;
    }

    let action: HumanAction;
    switch (match[2]) {
      case "approve": {
        const granted = optionalGranted(body);
        // Approve what the person saw: a task whose content changed since the
        // dashboard loaded it (say, replaced by a sync) must be reviewed again.
        const seen = optionalHash(body, "content_hash");
        if (seen !== undefined && seen !== taskContentHash(current)) {
          sendJson(res, 409, { error: "This task changed since you opened it. Review it again before approving.", code: "conflict" });
          return;
        }
        // The model re-checks the hash inside its transaction, so a change
        // that lands between this check and the write is refused too.
        const expectedContentHash = seen ?? taskContentHash(current);
        action = granted === undefined ? { kind: "approve", expectedContentHash } : { kind: "approve", granted, expectedContentHash };
        break;
      }
      case "reject":
        action = { kind: "reject", reason: optionalReason(body) };
        break;
      case "cancel":
        action = { kind: "cancel", reason: optionalReason(body) };
        break;
      default: {
        const decision = body["decision"];
        if (decision !== "approve" && decision !== "deny") throw new BodyError('decision must be "approve" or "deny"');
        const seen = optionalHash(body, "effect_hash");
        if (seen !== undefined && current.pending_effect !== null && seen !== current.pending_effect.effect_hash) {
          sendJson(res, 409, { error: "The effect this task is waiting on changed since you opened it. Review it again.", code: "conflict" });
          return;
        }
        const expectedEffectHash = seen ?? current.pending_effect?.effect_hash;
        action =
          decision === "approve"
            ? { kind: "approve_effect", expectedEffectHash }
            : { kind: "deny_effect", reason: optionalReason(body), expectedEffectHash };
      }
    }
    sendTransition(res, store, store.tasks.humanAction(root, id, action, humanContext(now)), now);
  }

  async function streamConsult(req: IncomingMessage, res: ServerResponse, ui: NonNullable<ProModule["ui"]>): Promise<void> {
    let question: unknown;
    try {
      question = (await readJsonBody(req) as { question?: unknown }).question;
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : "invalid body" });
      return;
    }
    if (typeof question !== "string" || question.length === 0) {
      sendJson(res, 400, { error: "body must be {\"question\": string}" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      await ui.consult!(question, (event) => {
        try {
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
        } catch {
          // client gone; ignore
        }
      });
    } catch (error) {
      try {
        res.write(`event: error\ndata: ${JSON.stringify({ message: error instanceof Error ? error.message : String(error) })}\n\n`);
      } catch {
        // client gone; ignore
      }
    }
    res.end();
  }

  function handleStatic(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if ((req.method ?? "GET") !== "GET") {
      sendJson(res, 405, { error: "method not allowed" });
      return;
    }
    if (!deps.staticDir) {
      sendJson(res, 404, { error: "dashboard assets not built — run the dashboard build (Plan 3)" });
      return;
    }
    const staticRoot = path.resolve(deps.staticDir);
    // decodeURIComponent defeats %2f-encoded traversal; resolve then prefix-check defeats the rest.
    let requested: string;
    try {
      requested = decodeURIComponent(url.pathname);
    } catch {
      sendJson(res, 400, { error: "bad path" });
      return;
    }
    let filePath = path.resolve(staticRoot, "." + path.posix.normalize("/" + requested));
    if (filePath !== staticRoot && !filePath.startsWith(staticRoot + path.sep)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      const ext = path.extname(filePath);
      if (ext && ext !== ".html") {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      filePath = path.join(staticRoot, "index.html"); // SPA fallback
      if (!existsSync(filePath)) {
        sendJson(res, 404, { error: "dashboard assets not built — run the dashboard build (Plan 3)" });
        return;
      }
    }
    // Resolve symlinks before streaming: the prefix check above only validates filePath's own
    // path, not where a symlink inside staticDir might point. Compare against the resolved root
    // (not staticRoot) — on macOS, tmpdir paths are themselves symlinks (/var -> /private/var),
    // so comparing against the unresolved root would reject legitimate files.
    let realPath: string;
    let realRoot: string;
    try {
      realPath = realpathSync(filePath);
      realRoot = realpathSync(staticRoot);
    } catch {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    if (realPath !== realRoot && !realPath.startsWith(realRoot + path.sep)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    const ext = path.extname(filePath);
    const headers: Record<string, string> = {
      "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    };
    if (ext === ".html") headers["Content-Security-Policy"] = CSP;
    res.writeHead(200, headers);
    createReadStream(realPath).pipe(res);
  }

  return server;
}

export async function listenOnAvailablePort(server: Server, startPort: number, attempts = 10): Promise<number> {
  // startPort 0 = OS-assigned ephemeral port (tests); a single attempt suffices.
  const ports = startPort === 0 ? [0] : Array.from({ length: attempts }, (_, i) => startPort + i);
  for (const port of ports) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException): void => {
          server.removeListener("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.removeListener("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });
      return (server.address() as AddressInfo).port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error(`no free port in ${startPort}-${startPort + attempts - 1}; pass --port to choose another range`);
}
