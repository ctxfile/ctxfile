import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sample from "../demo/memory-map.json";
import type { MemoryMap } from "../lib/types";
import type { V3 } from "./camera";
import { cutOut, flatPainter, pigment } from "./flat";
import { FLOATS, gpuPainter, type Studio } from "./gpu";
import { ICON, tints } from "./look";
import { advanceMap, choose, createMapStage, mapCamera, show } from "./stage";

const map = sample as MemoryMap;

/** A canvas context that notes what it was asked to draw. */
function fakeContext(): { context: CanvasRenderingContext2D; calls: Map<string, unknown[][]>; layers: Set<string>; strengths: number[] } {
  const calls = new Map<string, unknown[][]>();
  const layers = new Set<string>();
  const strengths: number[] = [];
  const values: Record<string, unknown> = {};
  const context = new Proxy(values, {
    get: (target, name: string) => {
      if (name in target) return target[name];
      return (...args: unknown[]) => {
        calls.set(name, [...(calls.get(name) ?? []), args]);
        if (name.endsWith("Gradient")) return { addColorStop: () => undefined };
        if (name === "getImageData") return { data: new Uint8ClampedArray(ICON * ICON * 8) };
        // How strongly each of these is drawn, and whether it adds light or covers what is behind it.
        if (name === "drawImage" || name === "stroke") {
          layers.add(String(values["globalCompositeOperation"]));
          strengths.push(Number(values["globalAlpha"]));
        }
        return undefined;
      };
    },
  });
  return { context: context as unknown as CanvasRenderingContext2D, calls, layers, strengths };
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

function chosenStage(day = 0) {
  const stage = createMapStage(day);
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

  it("draws no icon of an agent that is switched off", async () => {
    const { context, calls } = fakeContext();
    const painter = await flatPainter(canvasWith(context));
    painter?.resize(1200, 800);
    const stage = chosenStage();
    stage.hidden = map.points.map(({ kind }) => kind === "agent");
    for (let frame = 0; frame < 120; frame++) advanceMap(stage, 1 / 60, 1.5, false);
    calls.clear();
    painter?.paint(stage, mapCamera(stage), 1);
    // Icons are drawn from a canvas of their own size, unlike the small pictures of light.
    const large = calls.get("drawImage")?.filter(([picture]) => (picture as HTMLCanvasElement).width === ICON) ?? [];
    expect(large).toHaveLength(0);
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

  it("adds light at night and covers the page with ink by day, fading through nothing on the way", async () => {
    const paint = async (day: number) => {
      const fake = fakeContext();
      const painter = await flatPainter(canvasWith(fake.context));
      painter?.resize(1200, 800);
      const stage = chosenStage(day);
      painter?.paint(stage, mapCamera(stage), 1);
      return fake;
    };
    const [night, turning, noon] = [await paint(0), await paint(0.5), await paint(1)];
    expect([...night.layers].sort()).toEqual(["lighter", "source-over"]);
    expect([...noon.layers]).toEqual(["source-over"]);
    expect(Math.max(...night.strengths)).toBeGreaterThan(0.9);
    expect(Math.max(...noon.strengths)).toBeGreaterThan(0.9);
    // Light turns into ink where neither can be seen, so nothing jumps.
    expect(Math.max(...turning.strengths)).toBe(0);
  });

  it("makes ink that stands out from the day sky and keeps its own color", () => {
    const lightness = ([red, green, blue]: V3) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const sky = 0.8;
    for (const tint of Object.values(tints)) expect((sky + 0.05) / (lightness(pigment(tint)) + 0.05)).toBeGreaterThan(1.8);
    const [red, green, blue] = pigment(tints.decision);
    expect(blue).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(red);
    expect(pigment([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("draws white marks in black by day, and leaves every other color alone", () => {
    const pixels = new Uint8ClampedArray(ICON * ICON * 8);
    pixels.set([255, 255, 255, 255], 0);
    pixels.set([217, 119, 87, 255], 4);
    expect([...cutOut(pixels, true).slice(0, 3)]).toEqual([24, 24, 24]);
    expect([...cutOut(pixels, true).slice(4, 7)]).toEqual([217, 119, 87]);
    expect([...cutOut(pixels).slice(0, 3)]).toEqual([255, 255, 255]);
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

describe("map on the graphics card", () => {
  /** Stands in for anything the card makes: every part of it can be used, called, and used again. */
  const anything = (): unknown => new Proxy(() => undefined, { get: (_, name) => (name === Symbol.iterator ? undefined : name === "maxTextureDimension2D" ? 8192 : anything()), apply: () => anything() });

  it("tells the scene and the final grade how much it is day", () => {
    vi.stubGlobal("GPUTextureUsage", {});
    vi.stubGlobal("GPUBufferUsage", {});
    const written: { at: number; numbers: Float32Array }[] = [];
    const queue = { writeBuffer: (_: unknown, at: number, numbers: Float32Array) => written.push({ at, numbers }), submit: () => undefined };
    const device = new Proxy({ queue }, { get: (target, name) => (name === "queue" ? target.queue : (anything() as Record<string | symbol, unknown>)[name]) });
    const studio = new Proxy({ device }, { get: (target, name) => (name === "device" ? target.device : anything()) }) as unknown as Studio;
    const painter = gpuPainter(studio, canvasWith(anything()));
    painter?.resize(1200, 800);
    const stage = chosenStage(0.75);
    written.length = 0;
    painter?.paint(stage, mapCamera(stage), 1);
    const scenes = written.filter(({ numbers }) => numbers.length === FLOATS);
    expect(scenes.map(({ numbers }) => numbers[38])).toEqual([0.75, 0.75]);
    // Two filters look different by day: what glows, and the grade.
    const filters = written.filter(({ at, numbers }) => at === 12 && numbers.length === 1);
    expect(filters.length).toBeGreaterThanOrEqual(2);
    expect(filters.every(({ numbers }) => numbers[0] === 0.75)).toBe(true);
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
