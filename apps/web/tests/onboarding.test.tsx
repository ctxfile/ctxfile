import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Home from "../app/page";
import Pricing from "../app/pricing/page";
import { CopyCommand } from "../components/CopyCommand";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const write = vi.fn<(value: string) => Promise<void>>();
const events = vi.fn();
beforeEach(() => {
  window.plausible = events;
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
  write.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks(); vi.unstubAllGlobals();
  delete window.plausible;
});
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("developer onboarding", () => {
  it("shows what the next agent recovered and lets the visitor replay the example", () => {
    render(<Home />);
    click("Resume in Codex");
    expect(screen.getByText(/continue_thread\(/).textContent).toContain("Checkout retries");
    expect(screen.getByText(/one charge/i)).toBeTruthy();
    expect(events).toHaveBeenCalledWith("Demo opened", { props: { from: "handoff" } });
    click("Replay handoff");
    expect(screen.getByRole("button", { name: "Resume in Codex" })).toBeTruthy();
    expect(screen.queryByText(/one charge/i)).toBeNull();
  });

  it.each([
    ["Claude Code", "Codex", "claude-code codex"],
    ["Cursor", "Claude Code", "cursor claude-code"],
    ["Codex", "Cursor", "codex cursor"],
    ["Gemini CLI", "Codex", "gemini codex"],
    ["VS Code", "OpenCode", "vscode opencode"],
    ["OpenCode", "VS Code", "opencode vscode"],
  ])("connects only %s and %s and copies two prompts for the same thread", async (from, to, ids) => {
    render(<Home />);
    fireEvent.change(screen.getByLabelText("Start in"), { target: { value: ids.split(" ")[0] } });
    fireEvent.change(screen.getByLabelText("Continue in"), { target: { value: ids.split(" ")[1] } });
    click("Copy setup command");
    await waitFor(() => expect(events).toHaveBeenCalledWith("Setup command copied", { props: { pair: ids } }));
    expect(write).toHaveBeenCalledWith("npx -y ctxfile@latest connect " + ids);
    click("Copy save prompt for " + from);
    click("Copy resume prompt for " + to);
    await waitFor(() => expect(events).toHaveBeenCalledTimes(3));
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/save_session.*First handoff/));
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/continue_thread.*First handoff/));
  });

  it("avoids duplicate clients and clears feedback when switching", async () => {
    render(<Home />);
    click("Copy setup command");
    await screen.findByText(/copied/i);
    fireEvent.change(screen.getByLabelText("Start in"), { target: { value: "codex" } });
    expect((screen.getByLabelText("Continue in") as HTMLSelectElement).value).toBe("claude-code");
    expect(screen.queryByText(/copied/i)).toBeNull();
    fireEvent.change(screen.getByLabelText("Continue in"), { target: { value: "codex" } });
    expect((screen.getByLabelText("Start in") as HTMLSelectElement).value).toBe("claude-code");
  });

  it("offers manual copy when blocked and records only successful retries", async () => {
    write.mockRejectedValueOnce(new Error("private detail"));
    render(<Home />);
    click("Copy demo command");
    await screen.findByText(/select the text/i);
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(events).not.toHaveBeenCalled();
    click("Copy demo command");
    await screen.findByText(/copied/i);
    expect(write).toHaveBeenCalledWith("npx -y ctxfile@latest demo");
    expect(events).toHaveBeenCalledTimes(1);
  });

  it("disables repeated clicks while copying and offers a direct client report", async () => {
    let finish!: () => void;
    write.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    render(<Home />);
    const copy = screen.getByRole("button", { name: "Copy demo command" });
    fireEvent.click(copy);
    expect(copy.hasAttribute("disabled")).toBe(true);
    fireEvent.click(copy);
    expect(write).toHaveBeenCalledTimes(1);
    expect(events).not.toHaveBeenCalled();
    finish();
    await screen.findByText("Copied");
    expect(copy.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("link", { name: "Report an issue" }).getAttribute("href")).toContain("harness_report.yml");
  });

  it("keeps existing command blocks usable without analytics", async () => {
    render(<CopyCommand command="ctxfile ui" />);
    click("Copy install command");
    await screen.findByText(/copied/i);
    expect(write).toHaveBeenCalledWith("ctxfile ui");
    expect(events).not.toHaveBeenCalled();
  });

  it("tracks checkout intent by plan without sending the checkout URL", () => {
    render(<Pricing />);
    const link = screen.getByRole("link", { name: "Get Pro via Polar" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(events).toHaveBeenCalledWith("Pricing CTA", { props: { plan: "Pro" } });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/buy.polar.sh\//);
  });

  it("offers a waitlist, not a checkout, for hosted Sync", () => {
    render(<Pricing />);
    expect(screen.queryByRole("link", { name: "Get Sync via Polar" })).toBeNull();
    expect(screen.getByRole("link", { name: "Join the Sync waitlist" }).getAttribute("href")).toMatch(/^mailto:/);
  });
});
