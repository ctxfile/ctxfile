// All movement on the map of memory. It holds no drawing code, so it can be tested on its own,
// and both ways of drawing the map (gpu.ts and flat.ts) follow it.
import type { MapPoint, MemoryMap } from "../lib/types";
import { look, place, type Camera, type V3 } from "./camera";

export interface MapLink {
  from: number;
  to: number;
  light: number;
  /** How much is moving along it. Only links to what is chosen carry anything. */
  flow: number;
}
/** A name on screen, in points. */
export interface MapName {
  index: number;
  x: number;
  y: number;
  /** Projects, agents and whatever is chosen stand out from the rest. */
  strong: boolean;
  light: number;
}
interface View {
  target: V3;
  yaw: number;
  pitch: number;
  distance: number;
  aside: [number, number];
}
export interface MapStage {
  map: MemoryMap;
  places: V3[];
  /** How brightly each point shines. 0 is almost gone and 1 is normal. */
  lights: number[];
  links: MapLink[];
  /** What is drawn in the same way, by its place in the map. */
  groups: { projects: number[]; balls: number[]; signs: number[]; marks: number[] };
  time: number;
  /** How much it is day: 0 in the dark theme, 1 in the light one, and between them while one turns into the other. */
  day: number;
  chosen?: number;
  hovered?: number;
  /** When set, only these stay lit. */
  matches?: boolean[];
  /** Switched off by the person, so neither drawn nor found. */
  hidden?: boolean[];
  /** How much of the view something covers, such as a card. The map moves out of its way. */
  covered: [number, number];
  /** 0 when nothing is chosen, for the ring that settles around a choice. */
  ring: number;
  /** Everything starts inside the core and travels out to its place once. */
  arrival: number;
  parents: number[][];
  children: number[][];
  related: boolean[];
  names: { light: number; side: number }[];
  view: View;
  wanted: View;
  zoom: number;
  aspect: number;
  touched: number;
  held: number;
  started: boolean;
}

/** Half the height of the view at distance 1. */
export const TALL = Math.tan((19 * Math.PI) / 180);

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const span = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const small = (point: MapPoint) => point.kind === "decision" || point.kind === "fact" || point.kind === "task";
/** The order things light up in: the middle, then projects, then what hangs from them. */
const order: Record<MapPoint["kind"], number> = { core: 0, project: 0.08, thread: 0.2, agent: 0.32, decision: 0.38, fact: 0.38, task: 0.38 };
const rank: Record<MapPoint["kind"], number> = { core: 0, project: 10, thread: 4, agent: 12, decision: 0, fact: 0, task: 0 };

export function createMapStage(day = 0): MapStage {
  const view = (): View => ({ target: [0, 0.3, 0], yaw: 0.35, pitch: 0.3, distance: 9, aside: [0, 0] });
  return {
    map: { points: [], links: [], reach: 1, hidden: 0 },
    places: [],
    lights: [],
    links: [],
    groups: { projects: [], balls: [], signs: [], marks: [] },
    time: 0,
    day,
    covered: [0, 0],
    ring: 0,
    arrival: 0,
    parents: [],
    children: [],
    related: [],
    names: [],
    view: view(),
    wanted: view(),
    zoom: 1,
    aspect: 1.5,
    touched: -100,
    held: -100,
    started: false,
  };
}

/** The next step of the way between night and day. */
export function daylight(now: number, goal: number, elapsed: number, still: boolean): number {
  // A map that wasn't on screen has nothing to turn from.
  if (still || elapsed > 0.5 || Math.abs(goal - now) < 0.002) return goal;
  return now + (goal - now) * (1 - Math.exp(-elapsed * 7));
}

/** Everything tied to a point: what it belongs to, what hangs from it, and the agents behind it. */
export function family(stage: MapStage, index: number): boolean[] {
  const { points } = stage.map;
  if (!points[index] || points[index].kind === "core") return points.map(() => true);
  const found = points.map((_, at) => at === index);
  for (const next of [stage.parents, stage.children]) {
    const open = [...(next[index] ?? [])];
    for (let point = open.pop(); point !== undefined; point = open.pop()) {
      if (found[point]) continue;
      found[point] = true;
      open.push(...(next[point] ?? []));
    }
  }
  return found;
}

export function choose(stage: MapStage, index?: number) {
  const point = index === undefined ? undefined : stage.map.points[index];
  stage.chosen = point && point.kind !== "core" ? index : undefined;
  stage.related = stage.chosen === undefined ? [] : family(stage, stage.chosen);
  stage.zoom = 1;
  stage.touched = stage.time;
  if (!point || stage.chosen === undefined) return;
  stage.ring = 0;
  // Walks around until the choice is in front, with the middle behind it and a little to the side.
  const turn = Math.atan2(point.place[0], point.place[2]) + 0.42 - stage.wanted.yaw;
  stage.wanted.yaw += turn - Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
  stage.wanted.pitch = clamp(stage.wanted.pitch, 0.2, 0.5);
}

/** Puts new memory on the map. What was there glides to its new place, and what is new grows out of whatever it belongs to.
    It comes by itself while someone looks around, so the view stays as they left it. */
export function show(stage: MapStage, next: MemoryMap) {
  const old = new Map(stage.map.points.map((point, index) => [point.id, { at: stage.places[index], light: stage.lights[index] ?? 0, name: stage.names[index] }]));
  const kept = stage.chosen === undefined ? undefined : stage.map.points[stage.chosen]?.id;
  const { points } = next;
  stage.map = next;
  stage.parents = points.map(() => []);
  stage.children = points.map(() => []);
  stage.links = [];
  // Links to something that isn't there, such as from a newer version, are left out.
  for (const [from, to] of next.links) {
    if (!points[from] || !points[to]) continue;
    stage.children[from]?.push(to);
    stage.parents[to]?.push(from);
    stage.links.push({ from, to, light: 0, flow: 0 });
  }
  stage.places = points.map((point, index) => {
    const parent = points[stage.parents[index]?.[0] ?? -1];
    const at = old.get(point.id)?.at ?? (parent && old.get(parent.id)?.at) ?? [0, 0, 0];
    return [at[0], at[1], at[2]];
  });
  stage.lights = points.map((point) => old.get(point.id)?.light ?? 0);
  stage.names = points.map((point) => old.get(point.id)?.name ?? { light: 0, side: 0 });
  const all = (match: (point: MapPoint) => boolean) => points.flatMap((point, index) => (match(point) ? [index] : []));
  stage.groups = {
    projects: all(({ kind }) => kind === "project"),
    // An agent ctxfile has no icon for looks like a small body of its own.
    balls: all(({ kind, agent }) => kind === "thread" || (kind === "agent" && !agent)),
    signs: all(small),
    marks: all(({ agent }) => !!agent),
  };
  stage.hovered = stage.matches = stage.hidden = undefined;
  const again = kept === undefined ? -1 : points.findIndex(({ id }) => id === kept);
  if (again >= 0) {
    stage.chosen = again;
    stage.related = family(stage, again);
  } else if (kept !== undefined || !stage.started) choose(stage, undefined);
}

export function orbit(stage: MapStage, across: number, up: number) {
  stage.wanted.yaw += across;
  stage.wanted.pitch = clamp(stage.wanted.pitch + up, 0.05, 1.35);
  stage.touched = stage.held = stage.time;
}

export function zoom(stage: MapStage, factor: number) {
  stage.zoom = clamp(stage.zoom * factor, 0.18, 1.9);
  stage.touched = stage.time;
}

/** Where the eye wants to be for what is chosen, before the person turns or zooms. */
function framing(stage: MapStage): { target: V3; distance: number } {
  const half = (19 * Math.PI) / 180;
  const side = Math.atan(TALL * stage.aspect * Math.max(1 - stage.covered[0], 0.4));
  /** How far away the eye has to be for a ball of this size to fit. */
  const fit = (across: number, up: number) => Math.max(across / Math.sin(side), up / Math.sin(half) / Math.max(1 - stage.covered[1], 0.4));
  const overview = Math.max(fit(stage.map.reach * 1.06, 2), 6);
  const middle: V3 = [0, 0.3, 0];
  const point = stage.chosen === undefined ? undefined : stage.map.points[stage.chosen];
  if (!point || stage.chosen === undefined || point.kind === "core") return { target: middle, distance: overview };
  const [x, y, z] = point.place;
  if (point.kind === "agent") return { target: [x * 0.3, y * 0.3, z * 0.3], distance: overview };
  if (small(point)) return { target: [x, y, z], distance: 1.9 };
  const held = (index: number) => (stage.children[index] ?? []).filter((child) => stage.map.points[child]?.kind !== "agent");
  const near = held(stage.chosen).flatMap((child) => [child, ...held(child)]);
  const radius = Math.max(0, ...near.map((child) => span(stage.map.points[child]?.place ?? point.place, point.place)));
  if (point.kind === "project") return { target: [x, y, z], distance: Math.min(overview, Math.max(fit(radius * 1.35 + 0.35, radius * 1.1 + 0.3), 2.6)) };
  return { target: [x, y, z], distance: Math.max(fit(radius * 1.6 + 0.3, radius * 1.5 + 0.3), 2) };
}

/** The next moment of the map. With reduced motion (`still`) time stands and everything is where it belongs at once. */
export function advanceMap(stage: MapStage, elapsed: number, aspect: number, still: boolean) {
  const step = clamp(elapsed, 0, 0.1);
  const ease = (value: number, target: number, rate: number) => (still ? target : target + (value - target) * Math.exp(-rate * step));
  stage.aspect = aspect;
  if (!still) stage.time += step;
  const { map, wanted, chosen, matches, hidden, lights, related } = stage;
  if (!map.points.length) return;
  stage.arrival = still ? 1 : Math.min(1, stage.arrival + step / 1.9);
  // Turns by itself until someone takes hold of it, and again once they have let it be for a while.
  if (!still && chosen === undefined && stage.time - stage.touched > 6) wanted.yaw += step * 0.045;
  if (!stage.started) wanted.pitch = aspect < 0.8 ? 0.7 : 0.3;
  const { target, distance } = framing(stage);
  wanted.target = target;
  wanted.distance = distance * stage.zoom;
  wanted.aside = [stage.covered[0], stage.covered[1]];
  if (!stage.started) {
    stage.started = true;
    stage.view = { ...wanted, target: [...target], aside: [...wanted.aside], distance: wanted.distance * 1.5 };
  }
  const { view, places } = stage;
  const rate = 3.4;
  view.target = [ease(view.target[0], target[0], rate), ease(view.target[1], target[1], rate), ease(view.target[2], target[2], rate)];
  view.aside = [ease(view.aside[0], wanted.aside[0], rate), ease(view.aside[1], wanted.aside[1], rate)];
  view.distance = ease(view.distance, wanted.distance, rate);
  // Turning by hand follows the hand closely. Walking to a choice takes its time.
  const grip = stage.time - stage.held < 0.3 ? 12 : rate;
  view.yaw = ease(view.yaw, wanted.yaw, grip);
  view.pitch = ease(view.pitch, wanted.pitch, grip);
  stage.ring = ease(stage.ring, chosen === undefined ? 0 : 1, 5);

  if (stage.hovered !== undefined && hidden?.[stage.hovered]) stage.hovered = undefined;
  map.points.forEach((point, index) => {
    const progress = clamp((stage.arrival - order[point.kind]) / 0.5, 0, 1);
    const out = progress * progress * (3 - 2 * progress);
    const at = places[index];
    if (at) {
      for (let axis = 0; axis < 3; axis++) {
        const home = point.place[axis] ?? 0;
        at[axis] = stage.arrival < 1 ? home * out : ease(at[axis] ?? 0, home, 3);
      }
    }
    let light = 1;
    if (hidden?.[index]) light = 0;
    else if (matches) light = matches[index] ? 1 : point.kind === "core" ? 0.5 : 0.1;
    else if (chosen !== undefined) light = !related[index] ? 0.13 : point.kind === "core" ? 0.42 : 1;
    if (index === stage.hovered) light += 0.35;
    lights[index] = ease(lights[index] ?? 0, light * out, 7);
  });
  const agent = (index?: number) => index !== undefined && map.points[index]?.kind === "agent";
  for (const link of stage.links) {
    const gone = !!hidden?.[link.from] || !!hidden?.[link.to];
    const tied = !gone && !!related[link.from] && !!related[link.to];
    const active = chosen !== undefined && tied && (link.from === chosen || link.to === chosen || !agent(link.to) || !agent(chosen));
    const quiet = gone ? 0 : matches ? 0.1 : chosen === undefined ? 0.34 : 0.05;
    const near = Math.min(lights[link.from] ?? 0, lights[link.to] ?? 0, 1);
    link.light = ease(link.light, active ? 1 : quiet * near, 6);
    link.flow = ease(link.flow, active && !still ? 1 : 0, 4);
  }
}

/** How much of an icon is there: all of it even when it is dimmed, and nothing once it is switched off. */
export const presence = ({ lights }: MapStage, index: number) => clamp((lights[index] ?? 0) / 0.1, 0, 1);

/** 1 once the core has pulled itself together. */
export function gathered({ arrival }: MapStage): number {
  const left = 1 - Math.min(arrival * 1.8, 1);
  return 1 - left * left;
}

export function mapCamera({ view, time, aspect }: MapStage): Camera {
  const eye = (target: V3) =>
    look({ target, yaw: view.yaw + Math.sin(time * 0.13) * 0.03, pitch: view.pitch, distance: view.distance, half: [TALL * aspect, TALL] });
  const [across, down] = view.aside;
  if (!across && !down) return eye(view.target);
  // Sliding the whole view keeps the choice in the middle of the part that isn't covered.
  const { right, up } = eye(view.target);
  const [x, y] = [TALL * view.distance * aspect * across, -TALL * view.distance * down];
  const move = (axis: 0 | 1 | 2) => view.target[axis] + right[axis] * x + up[axis] * y;
  return eye([move(0), move(1), move(2)]);
}

interface Screen {
  camera: Camera;
  /** In points. */
  width: number;
  height: number;
}

/** The point under a finger or pointer, given in points. */
export function pick(stage: MapStage, x: number, y: number, { camera, width, height }: Screen, reach = 13): number | undefined {
  const unit = height / (2 * TALL) / camera.distance;
  let best: { index: number; score: number } | undefined;
  stage.map.points.forEach((point, index) => {
    const light = stage.lights[index] ?? 0;
    const spot = place(camera, stage.places[index] ?? [0, 0, 0]);
    if (stage.hidden?.[index] || light <= 0.05 || !spot.ahead) return;
    const radius = point.size * unit * spot.scale;
    const off = Math.hypot(spot.x * width - x, spot.y * height - y);
    // How far outside of it the finger is. Little things can be missed by a few points.
    const miss = Math.max(off - radius, 0) / reach;
    if (miss >= 1) return;
    // What the finger is really on wins, then the one in front. Dimmed points give way.
    const score = miss * 1.5 + (0.2 * off) / (radius + reach) - spot.scale * 0.6 - Math.min(light, 1) * 0.8 + (point.kind === "core" ? 1 : 0);
    if (!best || score < best.score) best = { index, score };
  });
  return best?.index;
}

interface Naming extends Screen {
  elapsed: number;
  /** The most names at once. */
  most: number;
  /** With reduced motion names come and go at once. */
  still?: boolean;
}

/** Names that fit without covering each other, most important first. */
export function nameMap(stage: MapStage, { camera, width, height, elapsed, most, still }: Naming): MapName[] {
  const { map, lights, chosen, hovered, matches, children, parents, names } = stage;
  const unit = height / (2 * TALL) / camera.distance;
  const candidates: { index: number; x: number; y: number; radius: number; wide: number; rank: number; strong: boolean }[] = [];
  map.points.forEach((point, index) => {
    const name = names[index];
    const light = lights[index] ?? 0;
    const tied = chosen !== undefined && (chosen === index || !!children[chosen]?.includes(index) || !!parents[chosen]?.includes(index));
    const pointed = index === hovered;
    const strong = index === chosen || pointed || point.kind === "project" || point.kind === "agent";
    if (!name || point.kind === "core" || (light <= 0.4 && !pointed)) return;
    const spot = place(camera, stage.places[index] ?? [0, 0, 0]);
    const pixels = point.size * unit * spot.scale;
    // Little things are named once they matter: found, chosen, pointed at, or close enough to read.
    const matters = small(point) ? tied || !!matches?.[index] || pixels > 17 : tied || pixels > 11;
    const [x, y] = [spot.x * width, spot.y * height];
    if (!spot.ahead || !(strong || matters) || x < 0 || x > width || y < 0 || y > height) return;
    candidates.push({
      index,
      x,
      y,
      strong,
      radius: pixels * (point.kind === "agent" ? 1.25 : 1.15) + 11,
      wide: Math.min(point.title.length, 32) * (strong ? 7.4 : 6.4) + 14,
      // Whatever is showing keeps its place, so names don't flicker as the map turns.
      rank: spot.scale + (pointed ? 100 : 0) + (index === chosen ? 50 : 0) + (tied ? 20 : 0) + rank[point.kind] + name.light * 3,
    });
  });
  // Below its point, then above it, then to either side.
  const middle = ({ x, y, radius, wide }: (typeof candidates)[number], side: number): [number, number] => {
    const across = radius - 6 + wide / 2;
    return [x + (side === 2 ? across : side === 3 ? -across : 0), y + (side === 0 ? radius : side === 1 ? -radius : 0)];
  };
  candidates.sort((a, b) => b.rank - a.rank);
  const taken: { x: number; y: number; half: number }[] = [];
  const winners = new Set<number>();
  for (const item of candidates) {
    const name = names[item.index];
    if (winners.size >= most || !name) break;
    const usual = name.side;
    for (const side of [usual, ...[0, 1, 2, 3].filter((other) => other !== usual)]) {
      const [x, y] = middle(item, side);
      const half = item.wide / 2;
      if (taken.some((other) => Math.abs(other.x - x) < other.half + half && Math.abs(other.y - y) < 18)) continue;
      // A name that is showing fades out before it comes back somewhere else.
      if (side !== usual && name.light > 0.05) break;
      name.side = side;
      taken.push({ x, y, half });
      winners.add(item.index);
      break;
    }
  }
  const step = still ? 1 : 1 - Math.exp(-9 * clamp(elapsed, 0, 0.1));
  return candidates.flatMap((item) => {
    const name = names[item.index];
    if (!name) return [];
    name.light += ((winners.has(item.index) ? 1 : 0) - name.light) * step;
    if (name.light < 0.02) {
      name.light = 0;
      return [];
    }
    const [x, y] = middle(item, name.side);
    return [{ index: item.index, x, y, strong: item.strong, light: name.light * Math.min(lights[item.index] ?? 0, 1) }];
  });
}
