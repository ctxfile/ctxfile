import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { dashboardState, FRESH_CAPABILITIES } from "../test-state";
import type { CapabilityStatus, DashboardConfig, DashboardState } from "../lib/types";
import { Settings } from "./Settings";

function show(overrides: Partial<DashboardState> = {}) {
  const props = { onNavigate: vi.fn(), onSettingsAllowed: vi.fn(), onServerGone: vi.fn() };
  render(<Settings state={dashboardState(overrides)} {...props} />);
  return props;
}

const row = (name: string) => screen.getAllByText(name).map((found) => found.closest(".setting-row")).find((found) => found !== null)!;

describe("Settings", () => {
  it("says how every feature stands and what to do next, and nothing about a license", () => {
    show();
    const features = within(screen.getByRole("region", { name: "Features" }));
    expect(features.getByText(FRESH_CAPABILITIES.voice.detail)).toBeInTheDocument();
    expect(features.getAllByText("needs setup")).toHaveLength(3);
    expect(features.getByText("off")).toBeInTheDocument();
    expect(features.getByText("ready")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/licen[sc]e|\bpro\b|upgrade|activate|subscription/i);
  });

  it("counts what may leave this computer only once the user said yes", () => {
    const { config } = dashboardState();
    const wants = (status: CapabilityStatus): DashboardConfig => ({
      ...config,
      consult: { providers: [{ type: "anthropic", model: null, remote: true, status }] },
      ollama: { summarize: true, model: "m", baseUrl: "http://models.example", remote: true, status },
      notion: { configured: true, pageCount: 2, status },
      telemetry: { enabled: true, status },
    });
    const request = { hash: "a".repeat(64), asks: ["send this project's content to https://api.anthropic.com"], restart: false };
    const { rerender } = render(<Settings state={dashboardState({ config: wants("needs_ok"), permissions: { sessions: { tools: [], on: [] }, settings: { ...request, allowed: false } } })} onNavigate={vi.fn()} onSettingsAllowed={vi.fn()} onServerGone={vi.fn()} />);
    expect(screen.getByText("Fully local")).toBeInTheDocument();
    expect(screen.getByText("Connectors").closest("section")!.textContent).not.toContain("Consult");
    for (const name of ["Notion", "Ollama summarize", "Telemetry"]) expect(row(name)).toHaveTextContent("needs your OK");
    rerender(<Settings state={dashboardState({ config: wants("ready"), permissions: { sessions: { tools: [], on: [] }, settings: { ...request, allowed: true } } })} onNavigate={vi.fn()} onSettingsAllowed={vi.fn()} onServerGone={vi.fn()} />);
    expect(screen.getByText("Network calls enabled")).toBeInTheDocument();
    const gauge = within(screen.getByRole("region", { name: "Network activity" }));
    for (const label of ["Consult providers", "Ollama summarize", "Notion", "Telemetry"]) expect(gauge.getByText(label)).toBeInTheDocument();
    expect(gauge.getByText("4")).toBeInTheDocument();
    for (const name of ["Notion", "Ollama summarize", "Telemetry"]) expect(row(name)).toHaveTextContent(/on$/);
  });

  it("doesn't count what is set but can't be used yet", () => {
    const { config } = dashboardState();
    show({
      config: {
        ...config,
        notion: { configured: true, pageCount: 0, status: "missing" },
        consult: { providers: [{ type: "anthropic", model: null, remote: true, status: "missing" }] },
      },
    });
    expect(screen.getByText("Fully local")).toBeInTheDocument();
    expect(row("Notion")).toHaveTextContent("Name the pages to read under notion.pageIds in .ctxfile.json.");
    expect(row("Notion")).toHaveTextContent("needs setup");
  });

  it("asks for a Notion token where only the pages are named", () => {
    const { config } = dashboardState();
    show({ config: { ...config, notion: { configured: false, pageCount: 0, status: "missing" } } });
    expect(row("Notion")).toHaveTextContent("Set NOTION_TOKEN in the environment ctxfile starts in.");
  });

  it("doesn't count models that run on this computer", () => {
    const { config } = dashboardState();
    show({
      config: {
        ...config,
        ollama: { summarize: true, model: "m", baseUrl: "http://127.0.0.1:11434", remote: false, status: "ready" },
        consult: { providers: [{ type: "ollama", model: "m", remote: false, status: "ready" }] },
      },
    });
    expect(screen.getByText("Fully local")).toBeInTheDocument();
  });

  it("names only the models that are somewhere else", () => {
    const { config } = dashboardState();
    show({ config: { ...config, consult: { providers: [{ type: "ollama", model: "m", remote: false, status: "ready" }, { type: "anthropic", model: null, remote: true, status: "ready" }] } } });
    expect(screen.getByText("anthropic")).toBeInTheDocument();
  });

  it("says that ctxfile has to start again before it uses the data folder that was allowed", () => {
    const settings = { hash: "a".repeat(64), asks: ["keep ctxfile's data in /elsewhere"], allowed: true, restart: true };
    show({ permissions: { sessions: { tools: [], on: [] }, settings } });
    expect(screen.getByRole("status")).toHaveTextContent("Restart ctxfile");
  });

  it("opens the page of a feature", () => {
    const { onNavigate } = show();
    fireEvent.click(screen.getByRole("button", { name: /^Sessions/ }));
    expect(onNavigate).toHaveBeenCalledWith("sessions");
  });

  it("asks for the user's OK for what the project's settings name, until they gave it", () => {
    const settings = { hash: "a".repeat(64), asks: ["run the program ./whisper"], allowed: false, restart: false };
    show({ permissions: { sessions: { tools: [], on: [] }, settings } });
    expect(screen.getByText("run the program ./whisper")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow for this project" })).toBeInTheDocument();
  });

  it("doesn't ask again once it is allowed", () => {
    const settings = { hash: "a".repeat(64), asks: ["run the program ./whisper"], allowed: true, restart: false };
    show({ permissions: { sessions: { tools: [], on: [] }, settings } });
    expect(screen.queryByRole("button", { name: "Allow for this project" })).not.toBeInTheDocument();
  });

  it("counts what may leave this computer", () => {
    show();
    expect(screen.getByText("Fully local")).toBeInTheDocument();
  });
});
