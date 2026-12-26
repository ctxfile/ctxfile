import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import sample from "../demo/memory-map.json";
import { captureToken, resetTokenForTests } from "../lib/token";
import type { MapPoint, MemoryMap } from "../lib/types";
import { MAP_POLL_MS, MapView, type MapViewProps } from "./MapView";

const full = sample as MemoryMap;
const [core] = full.points as [MapPoint];
const empty: MemoryMap = { points: [core], links: [], reach: 0.8, hidden: 0 };

/** jsdom has no pointer events yet. */
class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "mouse";
  }
}

let answer: () => Response;
let frames: FrameRequestCallback[];
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  answer = json(full);
  frames = [];
  captureToken({ hash: `#token=${"t".repeat(43)}`, pathname: "/", search: "" } as Location, { replaceState: () => undefined } as unknown as History);
  vi.stubGlobal("fetch", vi.fn((url: string) => (String(url).includes("/api/internal/map") ? Promise.resolve(answer()) : Promise.reject(new Error("no pictures here")))));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("PointerEvent", FakePointerEvent);
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  // Neither way of drawing works here, which has to be fine: everything is also in the list.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1100);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(780);
  HTMLElement.prototype.setPointerCapture = () => undefined;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetTokenForTests();
});

function open(props: Partial<MapViewProps> = {}) {
  const spies = { onNavigate: vi.fn(), onServerGone: vi.fn() };
  render(<MapView root="/Users/you/projects/acme-checkout" theme="dark" {...spies} {...props} />);
  return spies;
}
/** Lets the scene draw for a while. */
function draw(seconds: number): void {
  act(() => {
    for (let frame = 0; frame < seconds * 30; frame++) {
      clock += 1000 / 30;
      for (const next of frames.splice(0)) next(clock);
    }
  });
}
let clock = 1000;
const scene = () => screen.getByRole("application");
const card = (name: RegExp) => screen.findByRole("group", { name });
async function choose(title: string): Promise<void> {
  const list = await screen.findByRole("button", { name: "List" });
  await waitFor(() => expect(list).toBeEnabled()); // once the map is there
  fireEvent.click(list);
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${title}`) }));
}

describe("Map view", () => {
  it("says what is on the map, in words too", async () => {
    open();
    expect(await screen.findByRole("application", { name: /3 projects, 8 threads, .* 7 facts, 3 tasks, 6 agents/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "8 threads" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Drag to turn, scroll to zoom/)).toBeInTheDocument();
  });

  it("lists everything, and opens a choice with what it is tied to", async () => {
    open();
    await choose("Checkout webhooks");
    const details = await card(/Thread: Checkout webhooks/);
    expect(within(details).getByText("3 entries with Claude, Cursor, and ChatGPT")).toBeInTheDocument();
    expect(within(details).getByText(/^Last changed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Press list/ })).toBeNull();
    // The other end of each link is one click away.
    fireEvent.click(within(details).getByRole("button", { name: "acme-checkout" }));
    expect(await card(/Project: acme-checkout/)).toBeInTheDocument();
  });

  it("shows the rest of a long list of ties when asked", async () => {
    open();
    await choose("Checkout webhooks");
    const details = await card(/Thread/);
    const before = within(details).getAllByRole("listitem").length;
    fireEvent.click(within(details).getByRole("button", { name: /^Show \d+ more$/ }));
    expect(within(details).getAllByRole("listitem").length).toBeGreaterThan(before);
    expect(within(details).queryByRole("button", { name: /more$/ })).toBeNull();
  });

  it("moves the keyboard into the card, and back to the map with Escape or Close", async () => {
    open();
    await choose("Press list");
    const details = await card(/Press list/);
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    expect(details).toHaveFocus();
    fireEvent.keyDown(details, { key: "Escape" });
    expect(screen.queryByRole("group", { name: /Press list/ })).toBeNull();
    expect(scene()).toHaveFocus();
    await choose("Press list");
    fireEvent.click(within(await card(/Press list/)).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("group", { name: /Press list/ })).toBeNull();
  });

  it("searches titles and texts, and says when there is nothing", async () => {
    open();
    await screen.findByRole("button", { name: "8 threads" });
    const field = screen.getByRole("searchbox", { name: "Search memory" });
    fireEvent.change(field, { target: { value: "receipt" } });
    expect(screen.getByRole("button", { name: /Receipts go through a queue/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Press list/ })).toBeNull();
    fireEvent.change(field, { target: { value: "zzz" } });
    expect(screen.getByText("Nothing on the map matches that.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(field).toHaveValue("");
  });

  it("puts the results away with the button or Escape and keeps the words, until they change", async () => {
    open();
    await screen.findByRole("button", { name: "8 threads" });
    const field = screen.getByRole("searchbox", { name: "Search memory" });
    const list = screen.getByRole("button", { name: "List" });
    const result = () => screen.queryByRole("button", { name: /Receipts go through a queue/ });
    fireEvent.change(field, { target: { value: "receipt" } });
    expect(result()).toBeInTheDocument();
    fireEvent.click(list);
    expect(result()).toBeNull();
    expect(list).toHaveAttribute("aria-expanded", "false");
    expect(field).toHaveValue("receipt");
    fireEvent.click(list);
    expect(result()).toBeInTheDocument();
    expect(list).toHaveAttribute("aria-expanded", "true");

    result()!.focus();
    fireEvent.keyDown(result()!, { key: "Escape" });
    expect(result()).toBeNull();
    expect(list).toHaveFocus();
    expect(field).toHaveValue("receipt");
    fireEvent.change(field, { target: { value: "receipts" } });
    expect(result()).toBeInTheDocument();
  });

  it("hides and shows a kind", async () => {
    open();
    const threads = await screen.findByRole("button", { name: "8 threads" });
    fireEvent.click(threads);
    expect(threads).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.queryByRole("button", { name: /^Press list/ })).toBeNull();
    fireEvent.click(threads);
    expect(screen.getByRole("button", { name: /^Press list/ })).toBeInTheDocument();
  });

  it("opens facts in Memory and tasks in Tasks, but only for this project", async () => {
    const { onNavigate } = open();
    await choose("Founder building developer tools");
    fireEvent.click(within(await card(/Fact/)).getByRole("button", { name: "Open in Memory" }));
    const fact = full.points.find(({ title }) => title === "Founder building developer tools.");
    expect(onNavigate).toHaveBeenLastCalledWith("memory", Number(fact?.id.replace("fact:", "")));
    await choose("Push the replay-window fix");
    fireEvent.click(within(await card(/Task/)).getByRole("button", { name: "Open in Tasks" }));
    expect(onNavigate).toHaveBeenLastCalledWith("tasks");
    await choose("Launch day is 14 May");
    expect(within(await card(/Fact/)).queryByRole("button", { name: /^Open in/ })).toBeNull();
  });

  it("chooses what is clicked, clears on empty space, and doesn't mistake a drag for a click", async () => {
    open();
    await screen.findByRole("button", { name: "8 threads" });
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    draw(4);
    draw(1);
    const name = [...document.querySelectorAll<HTMLElement>(".map__name")].find((item) => item.textContent === "Claude");
    const [, x = 0, y = 0] = /translate\((.+?)px, (.+?)px\)/.exec(name?.style.transform ?? "")?.map(Number) ?? [];
    expect(x).toBeGreaterThan(0);
    // The icon is above its name.
    const spot = { clientX: x, clientY: y - 45, pointerId: 1, button: 0, pointerType: "mouse" };
    fireEvent.pointerMove(scene(), spot);
    expect(scene()).toHaveAttribute("data-over", "point");
    fireEvent.pointerDown(scene(), spot);
    fireEvent.pointerMove(scene(), { ...spot, clientX: x + 90 });
    fireEvent.pointerUp(scene(), { ...spot, clientX: x });
    expect(screen.queryByRole("group", { name: /Agent/ })).toBeNull();
    fireEvent.pointerMove(scene(), { ...spot, buttons: 0 });
    fireEvent.pointerDown(scene(), spot);
    fireEvent.pointerUp(scene(), spot);
    expect(await card(/Agent: Claude/)).toBeInTheDocument();
    fireEvent.pointerDown(scene(), { ...spot, clientX: 3, clientY: 777 });
    fireEvent.pointerUp(scene(), { ...spot, clientX: 3, clientY: 777 });
    expect(screen.queryByRole("group", { name: /Agent/ })).toBeNull();
  });

  it("opens nothing that is switched off", async () => {
    open();
    const agents = await screen.findByRole("button", { name: "6 agents" });
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    draw(4);
    draw(1);
    const name = [...document.querySelectorAll<HTMLElement>(".map__name")].find((item) => item.textContent === "Claude");
    const [, x = 0, y = 0] = /translate\((.+?)px, (.+?)px\)/.exec(name?.style.transform ?? "")?.map(Number) ?? [];
    const spot = { clientX: x, clientY: y - 45, pointerId: 1, button: 0, pointerType: "mouse" };
    fireEvent.click(agents);
    draw(2);
    fireEvent.pointerDown(scene(), spot);
    fireEvent.pointerUp(scene(), spot);
    expect(screen.queryByRole("group", { name: /Agent/ })).toBeNull();
  });

  it("closes the card of something that is switched off", async () => {
    open();
    await choose("Checkout webhooks");
    expect(await card(/Thread: Checkout webhooks/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "8 threads" }));
    expect(screen.queryByRole("group", { name: /Thread: Checkout webhooks/ })).toBeNull();
  });

  it("comes closer when two fingers spread, which is never a tap", async () => {
    open();
    await screen.findByRole("button", { name: "8 threads" });
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    draw(4);
    draw(1);
    const place = (title: string) => {
      const name = [...document.querySelectorAll<HTMLElement>(".map__name")].find((item) => item.textContent === title);
      return Number(/translate\((.+?)px/.exec(name?.style.transform ?? "")?.[1]);
    };
    const before = Math.abs(place("Claude") - 550);
    const finger = (pointerId: number, clientX: number) => ({ pointerId, clientX, clientY: 400, button: 0, pointerType: "touch" });
    fireEvent.pointerDown(scene(), finger(1, 500));
    fireEvent.pointerDown(scene(), finger(2, 600));
    fireEvent.pointerMove(scene(), finger(1, 494));
    fireEvent.pointerMove(scene(), finger(2, 606));
    fireEvent.pointerUp(scene(), finger(1, 494));
    fireEvent.pointerUp(scene(), finger(2, 606));
    draw(3);
    expect(Math.abs(place("Claude") - 550)).toBeGreaterThan(before * 1.04);
    expect(document.querySelector(".map__card")).toBeNull();
  });

  it("turns and zooms with the keyboard and the wheel, without scrolling the page", async () => {
    open();
    await screen.findByRole("button", { name: "8 threads" });
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "-"]) expect(fireEvent.keyDown(scene(), { key })).toBe(false);
    expect(fireEvent.keyDown(scene(), { key: "Tab" })).toBe(true);
    expect(fireEvent.wheel(scene(), { deltaY: 40 })).toBe(false);
  });

  it("invites a first save when nothing is there", async () => {
    answer = json(empty);
    const { onNavigate } = open();
    expect(await screen.findByRole("heading", { name: "Nothing is saved yet." })).toBeInTheDocument();
    // A session without a thread is saved too, but never gets here.
    expect(screen.getByText(/save its session to a named thread/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "List" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Open Memory" }));
    expect(onNavigate).toHaveBeenCalledWith("memory");
  });

  it("says plainly when memory can't be read, and tries again", async () => {
    answer = json({ error: "SqliteError: disk I/O error" }, 500);
    open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your saved memory couldn’t be read.");
    expect(document.body).not.toHaveTextContent(/Sqlite/);
    answer = json(full);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "8 threads" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a run without the store", async () => {
    answer = json({ error: "off" }, 503);
    open();
    expect(await screen.findByText("The map is unavailable in this run")).toBeInTheDocument();
  });

  it("reports a server that went away", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    const { onServerGone } = open();
    await waitFor(() => expect(onServerGone).toHaveBeenCalled());
  });

  it("picks up new memory while it is open, and keeps the choice", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    open();
    await choose("Press list");
    answer = json({ ...full, points: full.points.map((point) => (point.title === "Press list" ? { ...point, note: "2 entries with Muse" } : point)) });
    await act(async () => {
      vi.advanceTimersByTime(MAP_POLL_MS);
      await Promise.resolve();
    });
    expect(await within(await card(/Press list/)).findByText("2 entries with Muse")).toBeInTheDocument();
  });

  it("mentions what didn't fit", async () => {
    answer = json({ ...full, hidden: 1 });
    open();
    expect(await screen.findByText(/^1 older item isn’t shown\./)).toBeInTheDocument();
  });
});
