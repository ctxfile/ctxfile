import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";
import { captureToken, resetTokenForTests } from "../lib/token";
import type { PlaybookEntry } from "../lib/types";
import { Playbooks } from "./Playbooks";

const playbooks = (count: number): PlaybookEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    title: `Playbook ${index}`,
    prompt: `Do step ${index} for <feature>.`,
    provenance: "distilled:ollama:qwen3:8b",
    createdAt: new Date(Date.UTC(2026, 5, 1) - index * 60_000).toISOString(),
  }));

let calls: string[];
function open(entries: PlaybookEntry[]) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, { method = "GET" }: RequestInit = {}) => {
    calls.push(`${method} ${url}`);
    return new Response(JSON.stringify(method === "DELETE" ? { removed: true } : { entries }), { headers: { "Content-Type": "application/json" } });
  }));
  render(
    <ToastProvider>
      <Playbooks onServerGone={vi.fn()} />
    </ToastProvider>,
  );
}

describe("Playbooks", () => {
  beforeEach(() => {
    captureToken({ hash: "#token=t", pathname: "/", search: "" }, { replaceState: vi.fn() });
  });
  afterEach(() => {
    resetTokenForTests();
    vi.unstubAllGlobals();
  });

  it.each([
    [1, "1 distilled prompt. AI tools connected on this computer can offer it as a prompt."],
    [3, "3 distilled prompts. AI tools connected on this computer can offer them as prompts."],
    // The rest is still here to copy.
    [51, "51 distilled prompts. AI tools connected on this computer can offer the newest 50 as prompts."],
  ])("says where %i of them can be used", async (count, text) => {
    open(playbooks(count));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(count);
  });

  it("says who can make the first one", async () => {
    open([]);
    expect(await screen.findByText(/^Ask an agent that is connected on this computer to run distill_playbook/)).toBeInTheDocument();
  });

  it("filters, and removes one after asking", async () => {
    open(playbooks(3));
    fireEvent.change(await screen.findByRole("searchbox", { name: "Filter playbooks" }), { target: { value: "step 2" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /remove/i }));
    await waitFor(() => expect(screen.queryByText("Playbook 2")).toBeNull());
    expect(calls.at(-1)).toMatch(/^DELETE .*\/playbooks\/p2$/);
  });
});
