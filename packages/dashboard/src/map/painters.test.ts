import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sample from "../demo/memory-map.json";
import type { MemoryMap } from "../lib/types";
import { cutOut, flatPainter } from "./flat";
import { ICON } from "./look";
import { advanceMap, choose, createMapStage, mapCamera, show } from "./stage";

const map = sample as MemoryMap;

/** A canvas context that notes what it was asked to draw. */
function fakeContext(): { context: CanvasRenderingContext2D; calls: Map<string, unknown[][]> } {
  const calls = new Map<string, unknown[][]>();
  const values: Record<string, unknown> = {};
  const context = new Proxy(values, {
    get: (target, name: string) => {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        calls.set(name, [...(calls.get(name) ?? []), args]);
        if (name.endsWith("Gradient")) return { addColorStop: () => undefined };
        if (name === "getImageData") return { data: new Uint8ClampedArray(ICON * ICON * 8) };
        return undefined;
      };
    },
  });
  return { context: context as unknown as CanvasRenderingContext2D, calls };
}
const canvasWith = (context: unknown): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  vi.spyOn(canvas, "getContext").mockReturnValue(context as null);
  return canvas;
};

let problems: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  problems = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => fakeContext().context as unknown as null);
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("picture"))));
  vi.stubGlobal("createImageBitmap", vi.fn(() => Promise.resolve({ width: ICON * 2, height: ICON })));
  vi.stubGlobal("ImageData", class {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function chosenStage() {
  const stage = createMapStage();
  show(stage, map);
  for (let frame = 0; frame < 240; frame++) advanceMap(stage, 1 / 60, 1.5, false);
  choose(stage, map.points.findIndex(({ title }) => title === "Checkout webhooks"));
  for (let frame = 0; frame < 120; frame++) advanceMap(stage, 1 / 60, 1.5, false);
  return stage;
}

describe("map on a plain canvas", () => {
  it("draws icons, links and grains without a graphics card", async () => {
    const { context, calls } = fakeContext();
    const canvas = canvasWith(context);
    const painter = await flatPainter(canvas);
    painter?.resize(1200, 800);
    expect([canvas.width, canvas.height]).toEqual([1200, 800]);
    const stage = chosenStage();
    painter?.paint(stage, mapCamera(stage), 1);
    expect(calls.get("quadraticCurveTo")?.length).toBeGreaterThan(20);
    // Icons are the only pictures that cover more than a grain.
    const large = calls.get("drawImage")?.filter(([, , , width]) => Number(width) > 40) ?? [];
    expect(large.length).toBeGreaterThanOrEqual(3);
    const numbers = [...calls.values()].flat(2).filter((value) => typeof value === "number");
    expect(numbers.every(Number.isFinite)).toBe(true);
  });

  it("still draws the map when the icons can't be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("", { status: 404 }))));
    const { context, calls } = fakeContext();
    const painter = await flatPainter(canvasWith(context));
    painter?.resize(900, 600);
    const stage = chosenStage();
    painter?.paint(stage, mapCamera(stage), 2);
    expect(calls.get("quadraticCurveTo")?.length).toBeGreaterThan(20);
    expect(problems).toHaveBeenCalledOnce();
  });

  it("gives up quietly where there is no canvas at all", async () => {
    expect(await flatPainter(canvasWith(null))).toBeUndefined();
  });

  it("cuts an icon out along its outline", () => {
    const pixels = new Uint8ClampedArray(ICON * ICON * 8);
    const code = (far: number) => Math.round(((far + 2) / 4) * 65535);
    // The first spot is well inside the icon and the second well outside it.
    [-0.5, 0.5].forEach((far, x) => {
      pixels.set([200, 100, 50, 255], x * 4);
      pixels.set([code(far) >> 8, code(far) & 255, 0, 255], (x + ICON) * 4);
    });
    const cut = cutOut(pixels);
    expect([...cut.slice(0, 4)]).toEqual([200, 100, 50, 255]);
    expect(cut[7]).toBe(0);
  });
});

describe("choosing how to draw", () => {
  const openWith = async (gpu: unknown) => {
    vi.stubGlobal("navigator", { gpu });
    const { openStudio } = await import("./gpu");
    return openStudio();
  };
  it("uses the plain canvas when the browser has no WebGPU", async () => {
    expect(await openWith(undefined)).toBeUndefined();
    expect(problems).not.toHaveBeenCalled();
  });
  it("uses the plain canvas without a graphics card, or with a pretend one", async () => {
    expect(await openWith({ requestAdapter: () => Promise.resolve(null) })).toBeUndefined();
    vi.resetModules();
    const requestDevice = vi.fn();
    expect(await openWith({ requestAdapter: () => Promise.resolve({ info: { isFallbackAdapter: true }, requestDevice }) })).toBeUndefined();
    expect(requestDevice).not.toHaveBeenCalled();
  });
  it("uses the plain canvas when the graphics card refuses, and notes why", async () => {
    const adapter = { info: { isFallbackAdapter: false }, requestDevice: () => Promise.reject(new Error("too old")) };
    expect(await openWith({ requestAdapter: () => Promise.resolve(adapter) })).toBeUndefined();
    expect(problems).toHaveBeenCalledOnce();
  });
});
