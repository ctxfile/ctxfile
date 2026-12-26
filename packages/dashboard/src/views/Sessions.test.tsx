import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, ApiError, ServerGoneError } from "../lib/api";
import type { ContextObject, SessionDigest } from "../lib/types";
import { SESSION_TOOLS } from "../test-state";
import { Sessions } from "./Sessions";

const digest = (source: string, text: string): SessionDigest => ({
  source,
  sessionId: `${source}-1234567`,
  startedAt: "2026-07-10T09:00:00Z",
  lastActiveAt: "2026-07-10T10:00:00Z",
  turnCount: 4,
  digest: text,
});
const context = (sessions: SessionDigest[]) => ({ sessions, sessionSummary: null }) as unknown as ContextObject;

function show(on: string[]) {
  const props = { access: { tools: SESSION_TOOLS, on }, onAccessChanged: vi.fn(), onServerGone: vi.fn() };
  const { rerender } = render(<Sessions {...props} />);
  /** The state came again, with other tools on. */
  const nowOn = (tools: string[]): void => rerender(<Sessions {...props} access={{ tools: SESSION_TOOLS, on: tools }} />);
  return { ...props, nowOn };
}

describe("Sessions", () => {
  beforeEach(() => {
    vi.spyOn(api, "context").mockResolvedValue(context([]));
    vi.spyOn(api, "setSessionTools").mockImplementation(({ on }) => Promise.resolve({ on }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("reads no chats until the user picks the tools", async () => {
    const { onAccessChanged } = show([]);
    const pick = await screen.findByRole("button", { name: "Read these chats" });
    expect(screen.getByRole("checkbox", { name: "Claude Code" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Cursor" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Aider" }));
    expect(api.setSessionTools).not.toHaveBeenCalled();
    fireEvent.click(pick);
    await waitFor(() => expect(onAccessChanged).toHaveBeenCalledOnce());
    expect(api.setSessionTools).toHaveBeenCalledWith({ on: ["claude-code", "codex"], off: ["cursor", "aider"] });
    await waitFor(() => expect(api.context).toHaveBeenCalledTimes(2));
  });

  it("can't read the chats of no tool at all", async () => {
    show([]);
    const pick = await screen.findByRole("button", { name: "Read these chats" });
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    expect(pick).toBeDisabled();
  });

  it("still shows sessions that were saved on purpose while reading is off", async () => {
    vi.mocked(api.context).mockResolvedValue(context([digest("chatgpt", "Saved from a chat.")]));
    show([]);
    expect(await screen.findByText("Saved from a chat.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read these chats" })).toBeInTheDocument();
  });

  it("lists sessions, filters them by tool and by words", async () => {
    vi.mocked(api.context).mockResolvedValue(context([digest("codex", "Fixed the cache."), digest("cursor", "Wrote the docs.")]));
    show(["cursor", "codex"]);
    expect(await screen.findByText("Fixed the cache.")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("group", { name: "Filter by source" })).getByRole("button", { name: /cursor/ }));
    expect(screen.queryByText("Fixed the cache.")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search sessions" }), { target: { value: "nothing like it" } });
    expect(screen.getByText("No sessions match")).toBeInTheDocument();
  });

  it("changes the tools later, or turns reading off altogether", async () => {
    const { onAccessChanged } = show(["codex"]);
    fireEvent.click(await screen.findByRole("button", { name: "Choose tools" }));
    const sheet = within(screen.getByRole("dialog", { name: "Whose chats may ctxfile read?" }));
    expect(sheet.getByRole("checkbox", { name: "Claude Code" })).not.toBeChecked();
    fireEvent.click(sheet.getByRole("checkbox", { name: "Codex" }));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.setSessionTools).toHaveBeenCalledWith({ on: [], off: ["codex"] });
    // Once to show how it stands when the choice opens, and once when it is saved.
    expect(onAccessChanged).toHaveBeenCalledTimes(2);
  });

  it("saves only what the user changed, and says when something else changed meanwhile", async () => {
    const { nowOn } = show(["codex", "aider"]);
    fireEvent.click(await screen.findByRole("button", { name: "Choose tools" }));
    const box = (name: string) => within(screen.getByRole("dialog")).getByRole("checkbox", { name });
    fireEvent.click(box("Cursor"));
    // Aider was turned off in a terminal: the open choice shows it, and keeps the user's own tick.
    nowOn(["codex"]);
    expect(box("Aider")).not.toBeChecked();
    expect(box("Cursor")).toBeChecked();
    // Codex goes too, too late for the page to know.
    vi.mocked(api.setSessionTools).mockResolvedValue({ on: ["cursor"] });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved. It was changed elsewhere too: ctxfile now reads the chats of Cursor.")).toBeInTheDocument();
    expect(api.setSessionTools).toHaveBeenCalledWith({ on: ["cursor"], off: [] });
  });

  it("takes back a tick without sending it", async () => {
    show(["codex"]);
    fireEvent.click(await screen.findByRole("button", { name: "Choose tools" }));
    const sheet = within(screen.getByRole("dialog"));
    for (let clicks = 0; clicks < 2; clicks += 1) fireEvent.click(sheet.getByRole("checkbox", { name: "Codex" }));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.setSessionTools).toHaveBeenCalledWith({ on: [], off: [] }));
  });

  it("never keeps showing the chats of a tool that was turned off", async () => {
    const saved = digest("chatgpt", "Saved from a chat.");
    vi.mocked(api.context).mockResolvedValue({ ...context([digest("codex", "Fixed the cache."), digest("cursor", "Wrote the docs."), saved]), sessionSummary: "Cache and docs." });
    const { nowOn } = show(["cursor", "codex"]);
    expect(await screen.findByText("Fixed the cache.")).toBeInTheDocument();

    let answer: (value: ContextObject) => void = () => {};
    vi.mocked(api.context).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    nowOn(["cursor"]);
    expect(screen.queryByText("Fixed the cache.")).not.toBeInTheDocument();
    expect(screen.queryByText("Cache and docs.")).not.toBeInTheDocument();
    answer(context([digest("cursor", "Wrote the docs."), saved]));
    expect(await screen.findByText("Wrote the docs.")).toBeInTheDocument();
    expect(screen.getByText("Saved from a chat.")).toBeInTheDocument();

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.context).mockRejectedValue(new ApiError(500, "SQLITE_BUSY"));
    nowOn([]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the sessions. Try again.");
    expect(screen.queryByText("Wrote the docs.")).not.toBeInTheDocument();
  });

  it("keeps an open choice while the chats are read again", async () => {
    const { nowOn } = show(["codex"]);
    fireEvent.click(await screen.findByRole("button", { name: "Choose tools" }));
    vi.mocked(api.context).mockReturnValue(new Promise(() => {}));
    nowOn(["codex", "cursor"]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText("No sessions captured yet")).not.toBeInTheDocument();
  });

  it("shows every session again once the tool it was filtered by is gone", async () => {
    vi.mocked(api.context).mockResolvedValue(context([digest("codex", "Fixed the cache."), digest("cursor", "Wrote the docs.")]));
    const { nowOn } = show(["cursor", "codex"]);
    fireEvent.click(within(await screen.findByRole("group", { name: "Filter by source" })).getByRole("button", { name: /codex/ }));
    expect(screen.queryByText("Wrote the docs.")).not.toBeInTheDocument();
    vi.mocked(api.context).mockResolvedValue(context([digest("cursor", "Wrote the docs.")]));
    nowOn(["cursor"]);
    expect(await screen.findByText("Wrote the docs.")).toBeInTheDocument();
    expect(screen.queryByText("No sessions match")).not.toBeInTheDocument();
  });

  it("shows no raw error, and reports a server that is gone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.context).mockRejectedValue(new ApiError(500, "SQLITE_CORRUPT /home/x"));
    show(["codex"]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the sessions. Try again.");
    vi.mocked(api.setSessionTools).mockRejectedValue(new ServerGoneError());
    const { onServerGone } = show([]);
    fireEvent.click((await screen.findAllByRole("button", { name: "Read these chats" }))[0]!);
    await waitFor(() => expect(onServerGone).toHaveBeenCalled());
  });
});
