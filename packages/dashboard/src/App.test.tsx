import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "./App";
import { installMockServer } from "./demo/mockServer";
import { VIEWS } from "./lib/views";
import { captureToken, resetTokenForTests } from "./lib/token";

describe("App with the demo's answers", () => {
  beforeEach(() => {
    window.location.hash = "";
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in tests"))));
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    // jsdom has no layout, so nothing to scroll either.
    Element.prototype.scrollIntoView = () => undefined;
    installMockServer();
    captureToken({ hash: `#token=${"t".repeat(43)}`, pathname: "/", search: "" } as Location, { replaceState: () => undefined } as unknown as History);
  });
  afterEach(() => {
    resetTokenForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens the map with the 0 key and shows the sample memory", async () => {
    render(<App demo />);
    fireEvent.keyDown(document.body, { key: "0" });
    expect(await screen.findByRole("button", { name: "8 threads" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/map");
    // Keys that switch pages stay quiet while someone is typing.
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search memory" }), { key: "1" });
    expect(window.location.hash).toBe("#/map");
    fireEvent.keyDown(document.body, { key: "9" });
    expect(window.location.hash).toBe("#/tasks");
  });

  it("opens a fact from the map at its place in Memory, and Memory from the top the next time", async () => {
    render(<App demo />);
    fireEvent.keyDown(document.body, { key: "0" });
    await screen.findByRole("button", { name: "8 threads" });
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.click(screen.getByRole("button", { name: /^Founder building developer tools/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open in Memory" }));
    expect(window.location.hash).toBe("#/memory");
    const fact = () => screen.findByText(/^Founder building developer tools/);
    await waitFor(async () => expect((await fact()).closest("li")).toHaveFocus());
    fireEvent.keyDown(document.body, { key: "8" });
    fireEvent.keyDown(document.body, { key: "4" });
    expect((await fact()).closest("li")).not.toHaveFocus();
  });

  it("opens every page with its key, and none of them is locked or for sale", async () => {
    render(<App demo />);
    await screen.findByRole("heading", { level: 1 });
    for (const view of VIEWS) {
      fireEvent.keyDown(document.body, { key: view.shortcut });
      expect(window.location.hash).toBe(`#/${view.id}`);
      expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/licen[sc]e key|see pro|upgrade|subscription/i);
    }
  });

  it("answers a question in the demo", async () => {
    window.location.hash = "#/consult";
    render(<App demo />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Consult question" }), { target: { value: "What is risky?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("replay window", {}, { timeout: 5000 })).toBeInTheDocument();
  });
});
