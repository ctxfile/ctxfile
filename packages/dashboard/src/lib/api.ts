import { getToken } from "./token";
import type {
  ApiIssue,
  ContextObject,
  ContextScope,
  DashboardState,
  ConnectedClients,
  HandoffStats,
  ImportedMemoryList,
  MemoryMap,
  MemoryEntry,
  MemoryImportSummary,
  MemoryPromptMode,
  MemoryScope,
  PlaybookEntry,
  SnapshotJob,
  TaskCapability,
  TaskList,
  TaskListState,
  TaskView,
} from "./types";

/** Non-2xx response from the API. */
export class ApiError extends Error {
  readonly status: number;
  /** Field-level problems on a 400 (e.g. a memory import that fails the schema). */
  readonly issues: ApiIssue[];

  constructor(status: number, message: string, issues: ApiIssue[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
  }
}

function parseIssues(value: unknown): ApiIssue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is ApiIssue =>
      typeof v === "object" && v !== null && typeof (v as ApiIssue).path === "string" && typeof (v as ApiIssue).message === "string"
  );
}

/** Network-level failure: the local server is gone (or was never reachable). */
export class ServerGoneError extends Error {
  constructor() {
    super("ctxfile server unreachable");
    this.name = "ServerGoneError";
  }
}

/** What to tell the user: the server's own words when they are meant for people (409, 503), else `fallback`. */
export function userMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && (err.status === 409 || err.status === 503)) return err.message;
  console.error("ctxfile ui:", err);
  return fallback;
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  return { Authorization: `Bearer ${getToken() ?? ""}`, ...extra };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: authHeaders(init?.headers as Record<string, string> | undefined),
    });
  } catch {
    throw new ServerGoneError();
  }
  if (!res.ok) {
    let body: { error?: unknown; issues?: unknown } = {};
    try {
      body = (await res.json()) as { error?: unknown; issues?: unknown };
    } catch {
      // non-JSON error body; fall through to the generic message
    }
    throw new ApiError(
      res.status,
      typeof body.error === "string" ? body.error : `request failed (${res.status})`,
      parseIssues(body.issues)
    );
  }
  return (await res.json()) as T;
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

const taskPath = (id: string, action: string): string => `/api/internal/tasks/${encodeURIComponent(id)}/${action}`;

/** Drops an empty or missing reason so the server applies its default. */
function withReason(reason: string | undefined): { reason?: string } {
  const trimmed = reason?.trim() ?? "";
  return trimmed === "" ? {} : { reason: trimmed };
}

export const api = {
  state: (): Promise<DashboardState> => request("/api/internal/state"),

  context: (scope: ContextScope): Promise<ContextObject> =>
    request(`/api/internal/context?scope=${scope}`),

  snapshot: (): Promise<SnapshotJob> => request("/api/internal/snapshot", { method: "POST" }),

  memory: (): Promise<{ entries: MemoryEntry[] }> => request("/api/internal/memory"),
  map: (): Promise<MemoryMap> => request("/api/internal/map"),
  playbooks: (): Promise<{ entries: PlaybookEntry[] }> => request("/api/internal/playbooks"),
  rmPlaybook: (id: string): Promise<{ removed: boolean }> =>
    request(`/api/internal/playbooks/${encodeURIComponent(id)}`, { method: "DELETE" }),

  forget: (id: string): Promise<{ forgotten: boolean }> =>
    request(`/api/internal/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),

  memories: (): Promise<ImportedMemoryList> => request("/api/internal/memories"),

  memoryPrompt: (scope: MemoryScope, mode: MemoryPromptMode): Promise<{ prompt: string }> =>
    request(`/api/internal/memories/prompt?scope=${scope}&mode=${mode}`),

  importMemory: (text: string): Promise<MemoryImportSummary> =>
    request("/api/internal/memories/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }),

  approveMemory: (id: number): Promise<{ approved: boolean }> =>
    request(`/api/internal/memories/${id}/approve`, { method: "POST" }),

  approveAllMemories: (): Promise<{ approved: number }> =>
    request("/api/internal/memories/approve-all", { method: "POST" }),

  rejectMemory: (id: number): Promise<{ rejected: boolean }> =>
    request(`/api/internal/memories/${id}`, { method: "DELETE" }),

  tasks: (state: TaskListState): Promise<TaskList> => request(`/api/internal/tasks?state=${state}`),

  /** Approves exactly the content the person saw (content_hash) and grants
      exactly the capabilities they ticked. */
  approveTask: (id: string, granted: TaskCapability[], contentHash: string): Promise<{ task: TaskView }> =>
    postJson(taskPath(id, "approve"), { granted, content_hash: contentHash }),

  rejectTask: (id: string, reason?: string): Promise<{ task: TaskView }> => postJson(taskPath(id, "reject"), withReason(reason)),

  cancelTask: (id: string, reason?: string): Promise<{ task: TaskView }> => postJson(taskPath(id, "cancel"), withReason(reason)),

  /** Decides the one effect the task is waiting on (effect_hash binds it). */
  decideEffect: (id: string, decision: "approve" | "deny", effectHash: string, reason?: string): Promise<{ task: TaskView }> =>
    postJson(taskPath(id, "effect"), { decision, effect_hash: effectHash, ...(decision === "deny" ? withReason(reason) : {}) }),

  freezeThread: (thread: string, frozen: boolean): Promise<{ thread: string; frozen: boolean; canceled: number }> =>
    postJson("/api/internal/tasks/freeze", { thread, frozen }),

  setTasksOff: (off: boolean): Promise<{ off: boolean }> => postJson("/api/internal/tasks/switch", { off }),

  handoffStats: (): Promise<HandoffStats> => request("/api/internal/handoff-stats"),
  connectedClients: (): Promise<ConnectedClients> => request("/api/internal/clients"),

  /** Whose chats ctxfile may read about this project; an empty list turns it off. */
  /** Turns the named tools on or off and leaves the others alone. The answer is every tool that is on then. */
  setSessionTools: (change: { on: string[]; off: string[] }): Promise<{ on: string[] }> => postJson("/api/internal/permissions/sessions", change),

  /** Allows what this project's settings name, exactly as the person saw it (hash). */
  allowSettings: (hash: string): Promise<{ allowed: boolean }> => postJson("/api/internal/permissions/settings", { hash }),
};
