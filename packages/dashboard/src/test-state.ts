import type { Capabilities, DashboardState } from "./lib/types";

/** A dashboard state for tests: a fresh project where nothing is set up. */
export const FRESH_CAPABILITIES: Capabilities = {
  sessions: { status: "off", detail: "ctxfile reads the chats of your other tools only after you turn it on." },
  memory: { status: "ready", detail: "Encrypted on this computer." },
  playbooks: { status: "missing", detail: "Add a model under consult.providers in .ctxfile.json." },
  consult: { status: "missing", detail: "Add a model under consult.providers in .ctxfile.json." },
  voice: { status: "missing", detail: "Install whisper.cpp to turn voice notes into text on this computer." },
};

export const SESSION_TOOLS = ["claude-code", "cursor", "codex", "aider"];

export function dashboardState(overrides: Partial<DashboardState> = {}): DashboardState {
  return {
    version: "0.4.1",
    root: "/Users/dev/projects/ctxfile",
    capabilities: FRESH_CAPABILITIES,
    permissions: { sessions: { tools: SESSION_TOOLS, on: [] }, settings: null },
    config: {
      tokenBudget: 50_000,
      maxFileTokens: 2_000,
      cacheMaxAgeMs: 60_000,
      include: [],
      exclude: [],
      notion: { configured: false, pageCount: 0, status: "off" },
      ollama: { summarize: false, model: null, baseUrl: "http://127.0.0.1:11434", remote: false, status: "off" },
      consult: { providers: [] },
      voice: { configured: false },
      telemetry: { enabled: false, status: "off" },
    },
    latest: null,
    recent: [],
    ...overrides,
  };
}
