import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sample from "../demo/memory-map.json";
import type { MemoryMap } from "../lib/types";
import { flatPainter } from "./flat";
import { gpuPainter, openStudio, type Studio } from "./gpu";
import type { Painter } from "./look";
import { MapScene } from "./MapScene";

vi.mock("./gpu", () => ({ openStudio: vi.fn(), gpuPainter: vi.fn() }));
vi.mock("./flat", () => ({ flatPainter: vi.fn() }));

const map = sample as MemoryMap;
const days: number[] = [];
const painter = (): Painter => ({ limit: 4096, resize: vi.fn(), paint: ({ day }) => days.push(day), close: vi.fn() });
let frames: FrameRequestCallback[] = [];
let clock = 1000;

beforeEach(() => {
  days.length = 0;
  frames = [];
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.mocked(flatPainter).mockImplementation(() => Promise.resolve(painter()));
  vi.mocked(gpuPainter).mockImplementation(painter);
  vi.mocked(openStudio).mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const scene = (day: boolean, still = false) => <MapScene map={map} card={false} still={still} day={day} label="Map" onChoose={() => undefined} />;
const opened = () => act(async () => Promise.resolve());
function draw(count: number): void {
  act(() => {
    for (let frame = 0; frame < count; frame++) {
      clock += 1000 / 60 + 1;
      for (const next of frames.splice(0)) next(clock);
    }
  });
}

describe("Map scene", () => {
  it("opens in the theme's own light and turns when the theme does", async () => {
    const { rerender } = render(scene(false));
    await opened();
    draw(3);
    expect(new Set(days)).toEqual(new Set([0]));
    days.length = 0;
    rerender(scene(true));
    draw(60);
    expect(days[0]).toBeGreaterThan(0);
    expect(days[0]).toBeLessThan(0.5);
    expect(days.at(-1)).toBe(1);
  });

  it("starts by day in the light theme, and changes at once with reduced motion", async () => {
    const { rerender } = render(scene(true, true));
    await opened();
    draw(4);
    expect(new Set(days)).toEqual(new Set([1]));
    days.length = 0;
    rerender(scene(false, true));
    draw(4);
    expect(new Set(days)).toEqual(new Set([0]));
  });

  it("draws nothing more with reduced motion until something changes", async () => {
    // React shows the names after a picture, and that needs another one.
    const settle = () => [10, 10, 10].forEach(draw);
    const { rerender } = render(scene(false, true));
    await opened();
    settle();
    expect(days.length).toBeGreaterThan(0);
    expect(frames).toHaveLength(0);
    days.length = 0;
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    settle();
    expect(days.length).toBeGreaterThan(0);
    expect(frames).toHaveLength(0);
    days.length = 0;
    rerender(scene(true, true));
    settle();
    expect(days.at(-1)).toBe(1);
    expect(frames).toHaveLength(0);
    rerender(scene(true, false));
    settle();
    expect(frames.length).toBeGreaterThan(0);
  });

  it("starts over when the graphics card is taken away, and leaves nothing waiting for that once it is closed", async () => {
    let lose = () => {};
    const lost = new Promise<void>((resolve) => (lose = resolve));
    const waits = vi.spyOn(lost, "then");
    vi.mocked(openStudio).mockResolvedValue({ device: { lost } } as unknown as Studio);
    for (let visit = 0; visit < 3; visit += 1) {
      const { unmount } = render(scene(false));
      await opened();
      unmount();
    }
    render(scene(false));
    await opened();
    expect(gpuPainter).toHaveBeenCalledTimes(4);
    // A promise never lets go of what waits for it, and with it every closed map.
    expect(waits).toHaveBeenCalledTimes(1);

    vi.mocked(openStudio).mockResolvedValue({ device: { lost: new Promise(() => undefined) } } as unknown as Studio);
    lose();
    await opened();
    await opened();
    expect(gpuPainter).toHaveBeenCalledTimes(5);
  });

  it("opens the canvas only once when it is started twice, so the first can't close what the second draws on", async () => {
    vi.mocked(openStudio).mockResolvedValue({ device: { lost: new Promise(() => undefined) } } as unknown as Studio);
    render(<StrictMode>{scene(false)}</StrictMode>);
    await opened();
    draw(3);
    expect(openStudio).toHaveBeenCalledTimes(2);
    expect(gpuPainter).toHaveBeenCalledTimes(1);
    expect(days.length).toBeGreaterThan(0);
  });
});
