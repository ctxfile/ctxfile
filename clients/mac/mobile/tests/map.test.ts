/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryMap } from "../../shared/voice";
import { createRoom, renderMap, type Room } from "../src/map/renderer";
import { advanceMap, choose, createMapStage, family, gathered, mapCamera, nameMap, orbit, pick, presence, show, TALL, zoom, type MapStage } from "../src/map/stage";
import { place } from "../src/scene/camera";
import { createFrame } from "../src/scene/tools";
import { brightness, openGPU, pigment, takePicture } from "./support/gpu";

// The same memory the Mac is tested with, placed by the real engine.
const map = JSON.parse(readFileSync(join(__dirname, "../../Tests/Fixtures/memory-map.json"), "utf8")) as MemoryMap;
const [width, height] = [393, 852];

function find(title: string, stage: MapStage): number {
  const index = stage.map.points.findIndex((point) => point.title === title);
  expect(index).toBeGreaterThan(-1);
  return index;
}
function run(stage: MapStage, seconds = 4, aspect = width / height) {
  for (let count = 0; count < seconds * 60; count++) advanceMap(stage, 1 / 60, aspect, false);
}
function shown(aspect?: number, day = 0): MapStage {
  const stage = createMapStage(day);
  show(stage, map);
  run(stage, 4, aspect);
  return stage;
}
const at = (stage: MapStage, index: number) => place(mapCamera(stage), stage.places[index] ?? [0, 0, 0]);
const screen = (stage: MapStage) => ({ camera: mapCamera(stage), width, height });

describe("movement", () => {
  it("lets everything travel from the core to its place", () => {
    const stage = createMapStage();
    show(stage, map);
    expect(stage.places.every(([x, y, z]) => !x && !y && !z)).toBe(true);
    expect(gathered(stage)).toBe(0);
    run(stage, 0.7);
    expect(stage.lights[0]).toBeGreaterThan(0.5);
    expect(stage.lights.at(-1)).toBeLessThan(0.1);
    run(stage, 4);
    stage.places.forEach((spot, index) => spot.forEach((value, axis) => expect(value).toBeCloseTo(map.points[index]?.place[axis] ?? 9, 2)));
    expect(Math.min(...stage.lights)).toBeGreaterThan(0.95);
  });
  it("simply shows everything with reduced motion", () => {
    const stage = createMapStage();
    show(stage, map);
    advanceMap(stage, 1 / 60, 0.46, true);
    stage.places.forEach((spot, index) => expect(spot).toEqual(map.points[index]?.place));
    expect(gathered(stage)).toBe(1);
    // A choice is simply in front, without walking there.
    const thread = find("Checkout redesign", stage);
    choose(stage, thread);
    advanceMap(stage, 1 / 60, 0.46, true);
    const camera = mapCamera(stage);
    expect(at(stage, thread).x).toBeCloseTo(0.5, 1);
    expect(at(stage, thread).y).toBeCloseTo(0.5, 1);
    for (let count = 0; count < 1200; count++) advanceMap(stage, 1 / 60, 0.46, true);
    expect(mapCamera(stage)).toEqual(camera);
  });
  it.each([[393 / 852], [360 / 800], [820 / 1180], [852 / 393]])("fits the whole map in a screen of shape %f", (aspect) => {
    const stage = shown(aspect);
    stage.places.forEach((_, index) => {
      const { x, y } = at(stage, index);
      expect(x).toBeGreaterThan(0.01);
      expect(x).toBeLessThan(0.99);
      expect(y).toBeGreaterThan(0.01);
      expect(y).toBeLessThan(0.99);
    });
  });
  it("lights up what belongs to a choice and puts it in the free part of the screen", () => {
    const stage = shown();
    const thread = find("Checkout redesign", stage);
    choose(stage, thread);
    run(stage);
    for (const title of ["storefront", "Pay first, sign up after", "Check the totals on a slow phone", "Claude", "ChatGPT"]) {
      expect(stage.lights[find(title, stage)]).toBeGreaterThan(0.95);
    }
    for (const title of ["field-app", "Offline maps", "Launch is on 3 March"]) expect(stage.lights[find(title, stage)]).toBeLessThan(0.2);
    expect(at(stage, thread).x).toBeCloseTo(0.5, 1);
    expect(at(stage, thread).y).toBeCloseTo(0.5, 1);
    stage.covered = [0, 0.4];
    run(stage);
    expect(at(stage, thread).y).toBeCloseTo(0.3, 1);
    choose(stage, 0);
    expect(stage.chosen).toBeUndefined();
    choose(stage, 9_999);
    expect(stage.chosen).toBeUndefined();
    run(stage);
    expect(Math.min(...stage.lights)).toBeGreaterThan(0.95);
  });
  it("takes what is switched off away completely, and brings it back", () => {
    const stage = shown();
    const threads = map.points.flatMap(({ kind }, index) => (kind === "thread" ? [index] : []));
    const spots = threads.map((index) => at(stage, index));
    stage.hidden = map.points.map(({ kind }) => kind === "thread");
    run(stage);
    for (const index of threads) {
      expect(stage.lights[index]).toBeLessThan(0.001);
      expect(presence(stage, index)).toBeLessThan(0.01);
    }
    for (const { x, y } of spots) expect(threads).not.toContain(pick(stage, x * width, y * height, screen(stage), 24));
    for (const { from, to, light } of stage.links) if (threads.includes(from) || threads.includes(to)) expect(light).toBeLessThan(0.001);
    // A choice that ties to them doesn't show them either.
    choose(stage, find("storefront", stage));
    run(stage, 2);
    for (const index of threads) expect(stage.lights[index]).toBeLessThan(0.001);
    expect(nameMap(stage, { ...screen(stage), elapsed: 1, most: 14 }).some(({ index }) => threads.includes(index))).toBe(false);
    choose(stage, undefined);
    stage.hidden = undefined;
    run(stage);
    for (const index of threads) expect(stage.lights[index]).toBeGreaterThan(0.95);
  });
  it("never goes under the water, upside down or out of reach", () => {
    const stage = shown();
    const far = mapCamera(stage).distance;
    for (let count = 0; count < 50; count++) zoom(stage, 0.5);
    run(stage, 2);
    expect(mapCamera(stage).distance).toBeGreaterThan(1);
    for (let count = 0; count < 50; count++) {
      zoom(stage, 2);
      orbit(stage, 0.3, -1);
    }
    run(stage, 2);
    expect(mapCamera(stage).distance).toBeLessThan(far * 2);
    expect(mapCamera(stage).eye[1]).toBeGreaterThan(-1);
    orbit(stage, 0, 50);
    run(stage, 2);
    expect(mapCamera(stage).up[1]).toBeGreaterThan(0.1);
  });
  it("finds what a finger touches", () => {
    const stage = shown();
    for (const title of ["Claude", "Gemini", "storefront"]) {
      const wanted = find(title, stage);
      const { x, y } = at(stage, wanted);
      const hit = pick(stage, x * width, y * height, screen(stage), 24);
      expect(family(stage, wanted)[hit ?? -1]).toBe(true);
    }
    // Threads close to a project don't take the tap away from it.
    for (const [index, { kind }] of map.points.entries()) {
      if (kind !== "project") continue;
      const { x, y } = at(stage, index);
      const hit = map.points[pick(stage, x * width, y * height, screen(stage), 24) ?? -1];
      const near = hit && hit.kind !== "project" ? at(stage, map.points.indexOf(hit)) : undefined;
      if (near) expect(Math.hypot((near.x - x) * width, (near.y - y) * height)).toBeLessThan(12);
    }
    expect(pick(stage, 4, height - 4, screen(stage), 24)).toBeUndefined();
    const claude = find("Claude", stage);
    choose(stage, claude);
    run(stage);
    const { x, y } = at(stage, claude);
    expect(pick(stage, x * width, y * height, screen(stage), 24)).toBe(claude);
  });
  it("never lets names cover each other", () => {
    const stage = shown();
    let names = nameMap(stage, { ...screen(stage), elapsed: 1, most: 14 });
    for (let count = 0; count < 60; count++) names = nameMap(stage, { ...screen(stage), elapsed: 1 / 60, most: 14 });
    const titles = names.map(({ index }) => map.points[index]?.title);
    expect(titles).toEqual(expect.arrayContaining(["storefront", "Claude", "Grok"]));
    expect(titles).not.toContain("Every project");
    expect(titles).not.toContain("Drop the address step");
    const clear = names.filter(({ light }) => light > 0.9);
    clear.forEach((a, place) => clear.slice(place + 1).forEach((b) => expect(Math.abs(a.y - b.y) >= 17.9 || Math.abs(a.x - b.x) > 30).toBe(true)));
    choose(stage, find("Checkout redesign", stage));
    run(stage);
    for (let count = 0; count < 60; count++) names = nameMap(stage, { ...screen(stage), elapsed: 1 / 60, most: 14 });
    const decisions = names.filter(({ index, light }) => map.points[index]?.kind === "decision" && light > 0.5);
    expect(decisions.length).toBeGreaterThan(1);
  });
  it("grows new memory out of where it belongs, and survives broken links", () => {
    const stage = shown();
    const kept = find("Checkout redesign", stage);
    choose(stage, kept);
    run(stage, 3);
    const [core, ...rest] = map.points;
    const home = map.points[kept];
    if (!core || !home) throw new Error("The sample is empty");
    const fresh = { id: "decision:new", kind: "decision" as const, title: "New", note: "", place: [home.place[0] + 0.2, home.place[1], home.place[2]] as [number, number, number], size: 0.036 };
    show(stage, { ...map, points: [core, fresh, ...rest], links: [[kept + 1, 1], [0, 999]] });
    expect(stage.chosen).toBe(kept + 1);
    expect(stage.places[1]?.[0]).toBeCloseTo(home.place[0], 1);
    expect(stage.lights[1]).toBe(0);
    expect(stage.links).toHaveLength(1);
    run(stage, 3);
    expect(stage.places[1]?.[0]).toBeCloseTo(home.place[0] + 0.2, 2);
    show(stage, { points: [], links: [], reach: 1, hidden: 0 });
    run(stage, 0.2);
    expect(stage.chosen).toBeUndefined();
    expect(nameMap(stage, { ...screen(stage), elapsed: 1, most: 14 })).toEqual([]);
  });
});

describe("pictures", () => {
  let room: Room;
  let problems: string[];
  beforeAll(async () => {
    const gpu = await openGPU();
    problems = gpu.problems;
    room = createRoom(gpu.tools);
  });
  afterAll(() => room.device.destroy());

  async function draw(stage: MapStage, name: string) {
    const density = 2;
    const [across, down] = [width * density, height * density];
    const frame = createFrame(room, across, down, down / (2 * TALL));
    const camera = mapCamera(stage);
    const near = await takePicture(room.device, across, down, (target) => renderMap(room, frame, target, stage, camera, density), { name, day: stage.day > 0.5 });
    return (title: string, reach = 14) => {
      const { x, y } = at(stage, title ? find(title, stage) : 0);
      return near(x * across, y * down, reach);
    };
  }
  it("draws memory, and brings out what is chosen", async () => {
    const stage = shown();
    const all = await draw(stage, "map-overview");
    const [claude, core] = [all("Claude"), all("")];
    expect(claude[0]).toBeGreaterThan(claude[2] * 1.4);
    expect(core[0]).toBeGreaterThan(core[2]);
    expect(brightness(all("storefront"))).toBeGreaterThan(80);
    choose(stage, find("Checkout redesign", stage));
    stage.covered = [0, 0.4];
    run(stage);
    const chosen = await draw(stage, "map-thread");
    expect(brightness(chosen("Checkout redesign"))).toBeGreaterThan(110);
    const stone = chosen("Drop the address step", 6);
    expect(stone[2]).toBeGreaterThan(stone[0]);
    choose(stage, find("Claude", stage));
    run(stage);
    const agent = await draw(stage, "map-agent");
    expect(brightness(agent("Claude"))).toBeGreaterThan(brightness(agent("Muse")) + 30);
    expect(problems).toEqual([]);
  });
  it("draws the same memory by day, as pigment on a light page", async () => {
    const stage = shown(undefined, 1);
    const all = await draw(stage, "map-day");
    const claude = all("Claude");
    expect(claude[0]).toBeGreaterThan(claude[2] * 1.3);
    for (const title of ["Claude", "Grok", "storefront"]) expect(pigment(all(title))).toBeGreaterThan(90);
    // The Grok icon is white, which nobody could see here.
    expect(brightness(all("Grok"))).toBeLessThan(130);
    choose(stage, find("Checkout redesign", stage));
    stage.covered = [0, 0.4];
    run(stage);
    const chosen = await draw(stage, "map-day-thread");
    expect(pigment(chosen("Checkout redesign"))).toBeGreaterThan(90);
    expect(problems).toEqual([]);
  });
  it("draws an empty memory without a complaint", async () => {
    const stage = createMapStage();
    show(stage, { points: map.points.slice(0, 1), links: [], reach: 0.8, hidden: 0 });
    run(stage);
    expect(brightness((await draw(stage, "map-empty"))(""))).toBeGreaterThan(80);
    expect(problems).toEqual([]);
  });
});
