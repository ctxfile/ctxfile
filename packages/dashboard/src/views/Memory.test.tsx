import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, ApiError, ServerGoneError } from "../lib/api";
import { Memory } from "./Memory";
import { Playbooks } from "./Playbooks";

const LOCKED = "ctxfile can't reach the key in your keychain. Unlock it and try again.";
const CREATED = "2026-07-09T10:00:00Z";

describe("the encrypted stores", () => {
  beforeEach(() => {
    vi.spyOn(api, "memories").mockResolvedValue({ available: false, entries: [], pending: 0 });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("doesn't promise a keychain, which not every computer has", async () => {
    vi.spyOn(api, "memory").mockResolvedValue({ entries: [] });
    render(<Memory onServerGone={() => {}} />);
    expect(await screen.findByText(/key in your keychain, or in a file only you can read where there is none/)).toBeInTheDocument();
  });

  it("lists what agents remember, and forgets an entry after asking", async () => {
    vi.spyOn(api, "memory").mockResolvedValue({ entries: [{ id: "m1", agentId: "codex", content: "Small commits.", createdAt: CREATED, provenance: "mcp" }] });
    const forget = vi.spyOn(api, "forget").mockResolvedValue({ forgotten: true });
    render(<Memory onServerGone={vi.fn()} />);
    expect(await screen.findByText("Small commits.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget memory entry from codex" }));
    expect(forget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(screen.queryByText("Small commits.")).not.toBeInTheDocument());
    expect(forget).toHaveBeenCalledWith("m1");
  });

  it("lists playbooks, copies nothing by itself, and removes one after asking", async () => {
    vi.spyOn(api, "playbooks").mockResolvedValue({ entries: [{ id: "p1", title: "Ship it", prompt: "Test <feature>.", createdAt: CREATED, provenance: "distilled" }] });
    const remove = vi.spyOn(api, "rmPlaybook").mockResolvedValue({ removed: true });
    render(<Playbooks onServerGone={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove playbook Ship it" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByText("No playbooks yet")).toBeInTheDocument());
    expect(remove).toHaveBeenCalledWith("p1");
  });

  it.each([
    ["memory", () => render(<Memory onServerGone={vi.fn()} />), "Could not load agent memory. Try again."],
    ["playbooks", () => render(<Playbooks onServerGone={vi.fn()} />), "Could not load the playbooks. Try again."],
  ] as const)("says that the keychain is locked, and nothing about other errors (%s)", async (name, show, fallback) => {
    const load = vi.spyOn(api, name).mockRejectedValue(new ApiError(409, LOCKED));
    const { unmount } = show();
    expect(await screen.findByText(LOCKED)).toBeInTheDocument();
    unmount();
    load.mockRejectedValue(new ApiError(500, "SQLITE_CORRUPT /home/x"));
    show();
    expect(await screen.findByText(fallback)).toBeInTheDocument();
  });

  it("reports a server that is gone", async () => {
    vi.spyOn(api, "playbooks").mockRejectedValue(new ServerGoneError());
    const onServerGone = vi.fn();
    render(<Playbooks onServerGone={onServerGone} />);
    await waitFor(() => expect(onServerGone).toHaveBeenCalled());
  });
});
