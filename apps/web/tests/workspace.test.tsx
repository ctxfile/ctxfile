import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Home from "../app/page";
import { DocsSidebar } from "../components/DocsSidebar";
import { CopyBlocks } from "../components/CopyBlocks";
import { ClientSetup } from "../components/ClientSetup";
import sitemap from "../app/sitemap";
import { macRelease } from "../lib/mac-release";

vi.mock("next/navigation", () => ({ usePathname: () => "/docs/threads" }));
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("replays both real leads locally, keeps the checkpoint and can reset", () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<Home />);
  const demo = within(screen.getByRole("figure", { name: "Juniper-482 handoff replay" }));
  expect(demo.getByText("41 testers")).toBeTruthy();
  expect(demo.getByText("ChatGPT", { exact: true })).toBeTruthy();
  expect(demo.getByText("Cedar Pulse")).toBeTruthy();
  fireEvent.click(demo.getByRole("button", { name: /Switch to Gemini/ }));
  expect(demo.getByText("48 testers")).toBeTruthy();
  expect(demo.getByText("Cedar Pulse")).toBeTruthy();
  expect(demo.getByText(/six full batches/i)).toBeTruthy();
  fireEvent.click(demo.getByRole("button", { name: "Replay from ChatGPT" }));
  expect(demo.getByText("41 testers")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it("offers working per-client setup and labels the version required by connect", () => {
  render(<Home />);
  const first = screen.getByRole("link", { name: "Set up Claude Code" });
  expect(first.getAttribute("href")).toBe("/docs/clients?tab=claude-code#manual");
  fireEvent.change(screen.getByLabelText("Start in"), { target: { value: "cursor" } });
  expect(screen.getByRole("link", { name: "Set up Cursor" }).getAttribute("href")).toBe(
    "/docs/clients?tab=cursor#manual",
  );
  expect(screen.getByText(/Guided setup requires ctxfile 0.7.0/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Explore Mac preview" }).getAttribute("href")).toBe("/mac");
});

it("finds named clients and topics across documentation, handles no matches and clears on Escape", () => {
  render(<DocsSidebar />);
  const search = screen.getByRole("searchbox", { name: "Filter documentation" });
  expect(screen.getByRole("link", { name: "Threads & handoff" }).getAttribute("aria-current")).toBe("page");
  fireEvent.change(search, { target: { value: "antigravity" } });
  expect(screen.getByRole("link", { name: "Provider sign-in" }).getAttribute("href")).toBe("/docs/providers");
  expect(screen.queryByText("Quickstart")).toBeNull();
  fireEvent.change(search, { target: { value: "missingword" } });
  expect(screen.getByRole("status").textContent).toContain("No matching");
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.getByText("Quickstart")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Browse docs" }));
  expect(screen.getByRole("button", { name: "Close docs" }).getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close docs" }));
  expect(screen.getByRole("button", { name: "Browse docs" }).getAttribute("aria-expanded")).toBe("false");
});

it("avoids double copy buttons and recovers when clipboard permissions are denied", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("sensitive")).mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(
    <article className="prose">
      <pre>ctxfile threads</pre>
      <ClientSetup />
      <CopyBlocks />
    </article>,
  );
  const button = screen.getByRole("button", { name: "Copy to clipboard" });
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe("Select text"));
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe("Copied"));
  expect(writeText).toHaveBeenLastCalledWith("ctxfile threads");
  expect(screen.queryByText("sensitive")).toBeNull();
});

it("indexes the preview, agent guides, and live test report", () => {
  const urls = sitemap().map((entry) => entry.url);
  for (const path of [
    "/mac",
    "/docs/mac",
    "/docs/providers",
    "/docs/lead",
    "/blog/switching-leads-chatgpt-gemini",
  ]) {
    expect(urls).toContain("https://ctxfile.dev" + path);
  }
});

it("calls the Mac app what it is: a free, open-source preview", async () => {
  const { default: MacPreview, metadata } = await import("../app/mac/page");
  render(<MacPreview />);
  const main = screen.getByRole("main");
  expect(within(main).getByText("Mac preview", { exact: true })).toBeTruthy();
  expect(main.textContent).toMatch(/Free and open source/);
  expect(metadata.description).toContain("Mac preview");
  expect(main.textContent).not.toMatch(/\bPro\b/);
  expect(within(main).getByRole("link", { name: "Build it from source" }).getAttribute("href")).toBe(
    "https://github.com/ctxfile/ctxfile/tree/main/clients/mac#build-from-source",
  );
});

it("keeps an unpublished installer off the homepage and links a configured release to its exact tag", () => {
  try {
    vi.stubEnv("NEXT_PUBLIC_MAC_DMG_URL", "");
    vi.stubEnv("NEXT_PUBLIC_MAC_SHA256", "");
    const view = render(<Home />);
    expect(screen.queryByRole("link", { name: "Download for Mac" })).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_MAC_SHA256", "f".repeat(64));
    for (const wrong of [
      "https://github.com.example.org/ctxfile/ctxfile/releases/download/mac-v0.4.0/ctxfile.dmg",
      "https://github.com/someone/ctxfile/releases/download/mac-v0.4.0/ctxfile.dmg",
      "https://github.com/ctxfile/ctxfile/releases/download/v0.8.0/ctxfile.dmg",
    ]) {
      vi.stubEnv("NEXT_PUBLIC_MAC_DMG_URL", wrong);
      view.rerender(<Home />);
      expect(screen.queryByRole("link", { name: "Download for Mac" })).toBeNull();
    }
    const url = "https://github.com/ctxfile/ctxfile/releases/download/mac-v0.4.0/ctxfile.dmg";
    vi.stubEnv("NEXT_PUBLIC_MAC_DMG_URL", url);
    vi.stubEnv("NEXT_PUBLIC_MAC_SHA256", "invalid");
    view.rerender(<Home />);
    expect(screen.queryByRole("link", { name: "Download for Mac" })).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_MAC_SHA256", "f".repeat(64));
    view.rerender(<Home />);
    expect(screen.getByRole("link", { name: "Download for Mac" }).getAttribute("href")).toBe(url);
    expect(screen.getAllByRole("link", { name: "Mac app" }).map((link) => link.getAttribute("href"))).toEqual(
      ["/mac", "/mac"],
    );
    expect(macRelease()?.source).toBe("https://github.com/ctxfile/ctxfile/tree/mac-v0.4.0/clients/mac");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("offers a configured Mac release on its page, with its checksum and exact source, instead of the preview", async () => {
  const release = "https://github.com/ctxfile/ctxfile/releases/download/mac-v0.4.0/ctxfile.dmg";
  try {
    vi.stubEnv("NEXT_PUBLIC_MAC_DMG_URL", release);
    vi.stubEnv("NEXT_PUBLIC_MAC_SHA256", "f".repeat(64));
    const { default: MacPage } = await import("../app/mac/page");
    render(<MacPage />);
    const main = within(screen.getByRole("main"));
    expect(main.getByRole("link", { name: "Download for Mac" }).getAttribute("href")).toBe(release);
    expect(main.getByText("f".repeat(64))).toBeTruthy();
    expect(main.getByRole("link", { name: "Source code" }).getAttribute("href")).toBe(
      "https://github.com/ctxfile/ctxfile/tree/mac-v0.4.0/clients/mac",
    );
    expect(main.queryByText("Mac preview", { exact: true })).toBeNull();
    expect(main.queryByRole("link", { name: "Build it from source" })).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("uses same-origin first-party artwork for the five provider sign-ins", async () => {
  const { default: Providers } = await import("../app/docs/providers/page");
  render(<Providers />);
  for (const name of ["ChatGPT", "Claude", "Gemini", "Grok", "Muse"]) {
    const row = screen.getByRole("rowheader", { name });
    expect(row.querySelector("img")?.getAttribute("src")).toBe(
      "/providers/" + name.toLowerCase() + (name === "Muse" ? ".svg" : ".png"),
    );
    expect(row.querySelector("img")?.getAttribute("alt")).toBe("");
  }
});

it("helps someone who still arrives from the old checkout, and keeps the page out of search", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const { default: Welcome, metadata } = await import("../app/welcome/page");
  render(<Welcome />);
  expect(screen.getByRole("heading", { level: 1, name: "You have everything" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Copy install command" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("npm install -g ctxfile@latest"));
  fireEvent.click(screen.getByRole("button", { name: "Copy cleanup command" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("ctxfile cleanup"));
  expect(screen.getByRole("link", { name: "support@ctxfile.dev" }).getAttribute("href")).toBe(
    "mailto:support@ctxfile.dev",
  );
  expect(metadata.robots).toEqual({ index: false });
  expect(sitemap().map((entry) => entry.url)).not.toContain("https://ctxfile.dev/welcome");
});

it("switches the illustrated lead locally without starting a session or losing the pause setting", () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<Home />);
  const scene = screen.getByRole("group", { name: "Choose a lead in the animation" });
  const controls = within(scene);
  expect(controls.getByRole("button", { pressed: true }).getAttribute("aria-label")).toBe("ChatGPT leads");
  fireEvent.click(controls.getByRole("button", { name: "Pause animation" }));
  for (const name of ["Claude", "Gemini", "Grok", "ChatGPT"]) {
    const agent = controls.getByRole("button", { name: name + " leads" });
    fireEvent.click(agent);
    expect(controls.getByRole("button", { pressed: true })).toBe(agent);
    expect(scene.dataset.paused).toBe("true");
  }
  fireEvent.click(controls.getByRole("button", { name: "Play animation" }));
  expect(scene.dataset.paused).toBe("false");
  expect(request).not.toHaveBeenCalled();
  const replay = screen.getByRole("link", { name: "See a handoff" });
  expect(replay.getAttribute("href")).toBe("#replay");
  expect(document.querySelector("#replay .lead-replay")).toBeTruthy();
});

it("stops offscreen motion, resumes in view and cleans up the observer", () => {
  const disconnect = vi.fn();
  const observe = vi.fn();
  let visibility: (visible: boolean) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(onChange: (entries: Pick<IntersectionObserverEntry, "isIntersecting">[]) => void) {
      visibility = (visible) => onChange([{ isIntersecting: visible }]);
    }
    observe = observe;
    disconnect = disconnect;
  });
  const view = render(<Home />);
  const scene = screen.getByRole("group", { name: "Choose a lead in the animation" });
  expect(observe).toHaveBeenCalledWith(scene);
  visibility!(false);
  expect(scene.hasAttribute("data-offscreen")).toBe(true);
  visibility!(true);
  expect(scene.hasAttribute("data-offscreen")).toBe(false);
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});
