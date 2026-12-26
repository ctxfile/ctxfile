import { describe, expect, it } from "vitest";
import sample from "../demo/memory-map.json";
import type { MemoryMap } from "../lib/types";
import { place } from "./camera";
import { itemNumbers, linkNumbers } from "./gpu";
import { count, createPace } from "./pace";
import { advanceMap, choose, createMapStage, daylight, family, gathered, mapCamera, type MapStage, nameMap, orbit, pick, presence, show, zoom } from "./stage";

const map = sample as MemoryMap;
const [width, height] = [1120, 800];

function find(title: string, stage: MapStage): number {
  const index = stage.map.points.findIndex((point) => point.title === title);
  expect(index).toBeGreaterThan(-1);
  return index;
}
function run(stage: MapStage, seconds = 4, aspect = width / height): void {
  for (let frame = 0; frame < seconds * 60; frame++) advanceMap(stage, 1 / 60, aspect, false);
}
function shown(aspect?: number): MapStage {
  const stage = createMapStage();
  show(stage, map);
  run(stage, 4, aspect);
  return stage;
}
const at = (stage: MapStage, index: number) => place(mapCamera(stage), stage.places[index] ?? [0, 0, 0]);
const screen = (stage: MapStage) => ({ camera: mapCamera(stage), width, height });

describe("map: movement", () => {
  it("lets everything travel from the core to its place", () => {
    const stage = createMapStage();
    show(stage, map);
    expect(stage.places.every(([x, y, z]) => !x && !y && !z)).toBe(true);
    expect(gathered(stage)).toBe(0);
    run(stage, 5);
    stage.places.forEach((spot, index) => spot.forEach((value, axis) => expect(value).toBeCloseTo(map.points[index]?.place[axis] ?? 9, 2)));
    expect(Math.min(...stage.lights)).toBeGreaterThan(0.95);
  });

  it("simply shows everything with reduced motion", () => {
    const stage = createMapStage();
    show(stage, map);
    advanceMap(stage, 1 / 60, 1.4, true);
    stage.places.forEach((spot, index) => expect(spot).toEqual(map.points[index]?.place));
    expect(gathered(stage)).toBe(1);
  });

  it("stands still with reduced motion, and goes straight to a choice", () => {
    const stage = createMapStage();
    show(stage, map);
    const wait = (frames: number) => {
      for (let frame = 0; frame < frames; frame++) advanceMap(stage, 1 / 31, 1.4, true);
      return structuredClone({ camera: mapCamera(stage), places: stage.places, lights: stage.lights, links: stage.links, time: stage.time, ring: stage.ring });
    };
    const first = wait(1);
    expect(first.lights).toEqual(map.points.map(() => 1));
    expect(wait(300)).toEqual(first);
    choose(stage, find("Checkout webhooks", stage));
    const there = wait(1);
    expect(there.camera).not.toEqual(first.camera);
    expect(wait(60)).toEqual(there);
  });

  it("takes what is switched off away completely, and brings it back", () => {
    const stage = shown();
    const spots = map.points.map((_, index) => at(stage, index));
    const threads = map.points.flatMap(({ kind }, index) => (kind === "thread" ? [index] : []));
    stage.hidden = map.points.map(({ kind }) => kind === "thread");
    run(stage);
    for (const index of threads) {
      expect(stage.lights[index]).toBeLessThan(0.001);
      expect(presence(stage, index)).toBeLessThan(0.01);
      const { x, y } = spots[index]!;
      expect(threads).not.toContain(pick(stage, x * width, y * height, screen(stage), 24));
    }
    for (const { from, to, light } of stage.links) if (threads.includes(from) || threads.includes(to)) expect(light).toBeLessThan(0.001);
    choose(stage, find("acme-checkout", stage));
    run(stage, 2);
    expect(stage.lights[find("Checkout webhooks", stage)]).toBeLessThan(0.001);
    expect(nameMap(stage, { ...screen(stage), elapsed: 1, most: 22 }).some(({ index }) => threads.includes(index))).toBe(false);
    choose(stage, undefined);
    stage.hidden = undefined;
    run(stage);
    expect(stage.lights[threads[0]!]).toBeGreaterThan(0.95);
  });

  it("can't be asked for something at the moment it is switched off", () => {
    const stage = shown();
    const thread = find("Checkout webhooks", stage);
    const { x, y } = at(stage, thread);
    stage.hidden = map.points.map(({ kind }) => kind === "thread");
    expect(pick(stage, x * width, y * height, screen(stage))).not.toBe(thread);
  });

  it.each([[1120 / 800], [1680 / 780], [390 / 700], [640 / 900]])("fits the whole map in a view of shape %f", (aspect) => {
    const stage = shown(aspect);
    stage.places.forEach((_, index) => {
      const { x, y } = at(stage, index);
      for (const value of [x, y]) {
        expect(value).toBeGreaterThan(0.01);
        expect(value).toBeLessThan(0.99);
      }
    });
  });

  it("lights up what belongs to a choice and keeps it clear of the card", () => {
    const stage = shown();
    const thread = find("Checkout webhooks", stage);
    choose(stage, thread);
    run(stage);
    for (const title of ["acme-checkout", "Reject webhooks older than five minutes", "Push the replay-window fix", "Claude", "Cursor"]) {
      expect(stage.lights[find(title, stage)]).toBeGreaterThan(0.95);
    }
    for (const title of ["acme-website", "Press list"]) expect(stage.lights[find(title, stage)]).toBeLessThan(0.2);
    expect(at(stage, thread).x).toBeCloseTo(0.5, 1);
    stage.covered = [0.36, 0];
    run(stage);
    expect(at(stage, thread).x).toBeCloseTo(0.32, 1);
    stage.covered = [0, 0.46];
    run(stage);
    expect(at(stage, thread).y).toBeCloseTo(0.27, 1);
    choose(stage, 0);
    expect(stage.chosen).toBeUndefined();
    choose(stage, 9_999);
    expect(stage.chosen).toBeUndefined();
  });

  it("turns from night to day in about half a second, and at once when nothing should move", () => {
    let day = 0;
    const steps: number[] = [];
    for (let frame = 0; frame < 60; frame++) {
      day = daylight(day, 1, 1 / 60, false);
      steps.push(day);
    }
    expect(steps[5]).toBeLessThan(0.6);
    expect(steps[30]).toBeGreaterThan(0.95);
    expect(steps.every((step, index) => index === 0 || step >= (steps[index - 1] ?? 0))).toBe(true);
    expect(day).toBe(1);
    expect(daylight(0, 1, 1 / 60, true)).toBe(1);
    // After a while in the background there is nothing to turn from.
    expect(daylight(1, 0, 3, false)).toBe(0);
  });

  it("never goes under the water, upside down or out of reach", () => {
    const stage = shown();
    const far = mapCamera(stage).distance;
    for (let turn = 0; turn < 50; turn++) zoom(stage, 0.5);
    run(stage, 2);
    expect(mapCamera(stage).distance).toBeGreaterThan(1);
    for (let turn = 0; turn < 50; turn++) {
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

  it("finds what a pointer or a finger is on", () => {
    const stage = shown();
    for (const title of ["Claude", "Gemini", "acme-website"]) {
      const wanted = find(title, stage);
      const { x, y } = at(stage, wanted);
      for (const reach of [13, 24]) expect(family(stage, wanted)[pick(stage, x * width, y * height, screen(stage), reach) ?? -1]).toBe(true);
    }
    expect(pick(stage, 4, height - 4, screen(stage))).toBeUndefined();
  });

  it("never lets names cover each other", () => {
    const stage = shown();
    let names = nameMap(stage, { ...screen(stage), elapsed: 1, most: 22 });
    for (let frame = 0; frame < 60; frame++) names = nameMap(stage, { ...screen(stage), elapsed: 1 / 60, most: 22 });
    const titles = names.map(({ index }) => map.points[index]?.title);
    expect(titles).toEqual(expect.arrayContaining(["acme-checkout", "Claude", "Cursor"]));
    expect(titles).not.toContain("Every project");
    const clear = names.filter(({ light }) => light > 0.9);
    clear.forEach((a, index) => clear.slice(index + 1).forEach((b) => expect(Math.abs(a.y - b.y) >= 17.9 || Math.abs(a.x - b.x) > 30).toBe(true)));
  });

  it("grows new memory out of where it belongs, keeps the choice, and survives broken links", () => {
    const stage = shown();
    const kept = find("Checkout webhooks", stage);
    choose(stage, kept);
    run(stage, 3);
    const [core, ...rest] = map.points;
    const home = map.points[kept];
    if (core === undefined || home === undefined) throw new Error("the sample is empty");
    const fresh = { ...home, id: "decision:new", kind: "decision" as const, title: "New", place: [home.place[0] + 0.2, home.place[1], home.place[2]] as [number, number, number] };
    show(stage, { ...map, points: [core, fresh, ...rest], links: [[kept + 1, 1], [0, 999]] });
    expect(stage.chosen).toBe(kept + 1);
    expect(stage.places[1]?.[0]).toBeCloseTo(home.place[0], 1);
    expect(stage.lights[1]).toBe(0);
    expect(stage.links).toHaveLength(1);
    show(stage, { points: [], links: [], reach: 1, hidden: 0 });
    run(stage, 0.2);
    expect(stage.chosen).toBeUndefined();
    expect(nameMap(stage, { ...screen(stage), elapsed: 1, most: 22 })).toEqual([]);
  });
});

describe("map: new memory while someone looks around", () => {
  /** The same map a little later: one entry more in a thread. */
  const later: MemoryMap = { ...map, points: map.points.map((point) => (point.title === "Press list" ? { ...point, note: "9 entries" } : point)) };
  const looks = ({ zoom, touched, held, wanted: { yaw, pitch }, view, ring, names }: MapStage) => structuredClone({ zoom, touched, held, yaw, pitch, view, ring, names });

  it.each([["nothing", undefined], ["a thread", "Checkout webhooks"]])("leaves the view alone with %s chosen", (_, title) => {
    const stage = shown();
    if (title !== undefined) choose(stage, find(title, stage));
    run(stage, 2);
    orbit(stage, 1.2, 0.3);
    zoom(stage, 0.5);
    run(stage, 1);
    nameMap(stage, { ...screen(stage), elapsed: 1, most: 22 });
    const before = looks(stage);
    const lit = [...stage.related];
    show(stage, later);
    expect(looks(stage)).toEqual(before);
    expect(stage.chosen === undefined ? undefined : stage.map.points[stage.chosen]?.title).toBe(title);
    expect(stage.related).toEqual(lit);
  });

  it("lights up what is new around the choice", () => {
    const stage = shown();
    const kept = find("Checkout webhooks", stage);
    choose(stage, kept);
    zoom(stage, 0.5);
    const fresh = { ...map.points[kept]!, id: "decision:new", kind: "decision" as const, title: "New" };
    show(stage, { ...map, points: [...map.points, fresh], links: [...map.links, [kept, map.points.length]] });
    expect(stage.related.at(-1)).toBe(true);
    expect(stage.zoom).toBe(0.5);
  });

  it("goes back to all of it when the choice is gone", () => {
    const stage = shown();
    const gone = find("Press list", stage);
    choose(stage, gone);
    zoom(stage, 0.5);
    show(stage, { ...map, points: map.points.filter((_, index) => index !== gone), links: [] });
    expect(stage.chosen).toBeUndefined();
    expect(stage.zoom).toBe(1);
  });
});

describe("map: what the graphics card is told", () => {
  it("lists projects, then threads, then the small things, then the ring around the choice", () => {
    const stage = shown();
    const all = stage.groups.projects.length + stage.groups.balls.length + stage.groups.signs.length;
    expect(itemNumbers(stage)).toHaveLength(all * 12);
    choose(stage, find("Checkout webhooks", stage));
    run(stage);
    const items = itemNumbers(stage);
    expect(items).toHaveLength((all + 1) * 12);
    const kinds = Array.from({ length: all + 1 }, (_, row) => items[row * 12 + 8]);
    expect(kinds.slice(0, stage.groups.projects.length).every((kind) => kind === 1)).toBe(true);
    expect(kinds.at(-1)).toBe(8);
    expect(items.every(Number.isFinite)).toBe(true);
  });

  it("puts the links that carry something first", () => {
    const stage = shown();
    expect(linkNumbers(stage)).toMatchObject({ shown: map.links.length, flowing: 0 });
    choose(stage, find("Claude", stage));
    run(stage, 2);
    const { numbers, shown: lines, flowing } = linkNumbers(stage);
    expect(flowing).toBeGreaterThan(2);
    expect(flowing).toBeLessThan(lines);
    expect(numbers[7]).toBeGreaterThan(numbers[(lines - 1) * 16 + 7] ?? 1);
  });
});

describe("map: pace", () => {
  const seconds = (pace: ReturnType<typeof createPace>, rate: number, time: number): boolean => {
    let slower = false;
    for (let frame = 0; frame < rate * time; frame++) slower = count(pace, 1 / rate) || slower;
    return slower;
  };
  it("asks for fewer pixels only when it stays slow", () => {
    expect(seconds(createPace(), 60, 6)).toBe(false);
    expect(seconds(createPace(), 30, 6)).toBe(false);
    expect(seconds(createPace(), 12, 1.4)).toBe(false);
    expect(seconds(createPace(), 12, 6)).toBe(true);
  });
  it("doesn't blame the computer for time in the background", () => {
    const pace = createPace();
    seconds(pace, 60, 2);
    expect(count(pace, 600)).toBe(false);
    expect(pace).toEqual(createPace());
  });
});
