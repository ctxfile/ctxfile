import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { dashboardState, FRESH_CAPABILITIES } from "../test-state";
import type { DashboardState } from "../lib/types";
import { Settings } from "./Settings";

function show(overrides: Partial<DashboardState> = {}) {
  const props = { onNavigate: vi.fn(), onSettingsAllowed: vi.fn(), onServerGone: vi.fn() };
  render(<Settings state={dashboardState(overrides)} {...props} />);
  return props;
}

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
    const wants = { ...config, consult: { providers: [{ type: "anthropic", model: null }] }, ollama: { summarize: true, model: "m", baseUrl: "http://models.example" } };
    const request = { hash: "a".repeat(64), asks: ["send this project's content to https://api.anthropic.com"] };
    const { rerender } = render(<Settings state={dashboardState({ config: wants, permissions: { sessions: { tools: [], on: [] }, settings: { ...request, allowed: false } } })} onNavigate={vi.fn()} onSettingsAllowed={vi.fn()} onServerGone={vi.fn()} />);
    expect(screen.getByText("Fully local")).toBeInTheDocument();
    expect(screen.getByText("Connectors").closest("section")!.textContent).not.toContain("Consult");
    rerender(<Settings state={dashboardState({ config: wants, permissions: { sessions: { tools: [], on: [] }, settings: { ...request, allowed: true } } })} onNavigate={vi.fn()} onSettingsAllowed={vi.fn()} onServerGone={vi.fn()} />);
    expect(screen.getByText("Network calls enabled")).toBeInTheDocument();
    expect(screen.getByText("Consult providers")).toBeInTheDocument();
  });

  it("opens the page of a feature", () => {
    const { onNavigate } = show();
    fireEvent.click(screen.getByRole("button", { name: /^Sessions/ }));
    expect(onNavigate).toHaveBeenCalledWith("sessions");
  });

  it("asks for the user's OK for what the project's settings name, until they gave it", () => {
    const settings = { hash: "a".repeat(64), asks: ["run the program ./whisper"], allowed: false };
    show({ permissions: { sessions: { tools: [], on: [] }, settings } });
    expect(screen.getByText("run the program ./whisper")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow for this project" })).toBeInTheDocument();
  });

  it("doesn't ask again once it is allowed", () => {
    const settings = { hash: "a".repeat(64), asks: ["run the program ./whisper"], allowed: true };
    show({ permissions: { sessions: { tools: [], on: [] }, settings } });
    expect(screen.queryByRole("button", { name: "Allow for this project" })).not.toBeInTheDocument();
  });

  it("counts what may leave this computer", () => {
    show();
    expect(screen.getByText("Fully local")).toBeInTheDocument();
  });
});
