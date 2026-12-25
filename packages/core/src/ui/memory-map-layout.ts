import type { MapKind, MapPoint, MemoryMap } from "./memory-map.js";

type Spot = [number, number, number];
/** A thing to place. Whatever it belongs to is named by its id, and comes earlier in the list. */
export type Unplaced = Omit<MapPoint, "place" | "size"> & {
  home?: string;
  /** What else it is tied to, such as the threads an agent worked on. */
  ties?: string[];
  /** How much there is of it, for things that grow. */
  weight?: number;
};

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const CORE = 0.8;
/** Dark water lies below this height, and nothing may sink into it. */
const FLOOR = -1.15;
/** The direction every screen first looks from. */
const FACING = 0.35;
/** Clusters are flatter than they are wide, so the ones behind stay visible. */
const FLAT = 0.72;

function sizeOf(kind: MapKind, weight = 0): number {
  const grown = (from: number, step: number, most: number) => Math.min(from + step * Math.sqrt(weight), most);
  if (kind === "core") return CORE;
  if (kind === "agent") return 0.27;
  if (kind === "project") return grown(0.15, 0.035, 0.32);
  if (kind === "thread") return grown(0.075, 0.012, 0.16);
  return kind === "decision" ? 0.036 : 0.05;
}

/** Spreads points evenly over a squashed sphere. */
function shell(index: number, count: number, radius: number, turn: number): Spot {
  const y = count === 1 ? 0.35 : 1 - (2 * (index + 0.5)) / count;
  const across = Math.sqrt(1 - y * y);
  const angle = index * GOLDEN + turn;
  return [Math.cos(angle) * across * radius, y * radius * FLAT, Math.sin(angle) * across * radius];
}
const add = (a: Spot, b: Spot): Spot => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** One project with everything that hangs from it, placed around its own middle. */
interface Cluster {
  spots: Map<string, Spot>;
  radius: number;
}

/** Hands the children of each point out in the order they came. */
function family(points: Unplaced[]): (id: string) => Unplaced[] {
  const children = new Map<string, Unplaced[]>();
  for (const point of points) {
    if (point.home) children.set(point.home, [...(children.get(point.home) ?? []), point]);
  }
  return (id) => children.get(id) ?? [];
}

function cluster(project: Unplaced, childrenOf: ReturnType<typeof family>, turn: number): Cluster {
  const spots = new Map<string, Spot>([[project.id, [0, 0, 0]]]);
  const own = sizeOf("project", project.weight);
  const children = childrenOf(project.id);
  const threads = children.filter((child) => child.kind === "thread");
  const small = children.filter((child) => child.kind !== "thread");
  // What belongs to the project itself stays close to it, and its threads go around that.
  const inner = own + 0.16 + 0.018 * Math.sqrt(small.length);
  small.forEach((child, index) => spots.set(child.id, shell(index, small.length, inner, turn + 1)));

  const extents = threads.map((thread) => {
    const count = childrenOf(thread.id).length;
    const size = sizeOf("thread", thread.weight);
    return { size, reach: count ? size + 0.1 + 0.022 * Math.sqrt(count) : size };
  });
  const room = extents.reduce((sum, { reach }) => sum + (reach + 0.05) ** 2, 0);
  const outer = Math.max(small.length ? inner + 0.24 : own + 0.3, 1.05 * Math.sqrt(room));
  threads.forEach((thread, index) => {
    const spot = shell(index, threads.length, outer, turn);
    spots.set(thread.id, spot);
    const leaves = childrenOf(thread.id);
    leaves.forEach((leaf, at) => spots.set(leaf.id, add(spot, shell(at, leaves.length, extents[index]?.reach ?? 0.2, turn + index))));
  });
  const widest = Math.max(0, ...extents.map(({ reach }) => reach));
  return { spots, radius: threads.length ? outer + widest : small.length ? inner + 0.06 : own };
}

/** Finds the closest free place around the middle, so the newest projects are nearest and nothing overlaps. */
function settle(clusters: Cluster[]): Spot[] {
  const placed: { spot: Spot; radius: number }[] = [];
  clusters.forEach(({ radius }, index) => {
    const lift = (((index * 0.618) % 1) - 0.5) * 0.5 + 0.1;
    const y = Math.max(lift, FLOOR + radius * FLAT);
    // Starts to the right of the middle, because the front would hide it.
    const start = 0.35 + index * GOLDEN;
    for (let away = CORE + 0.75 + radius; ; away += 0.12) {
      const free = Array.from({ length: 24 }, (_, step) => {
        // Tries the natural direction first, then further and further to either side of it.
        const angle = start + Math.ceil(step / 2) * (step % 2 ? 1 : -1) * (Math.PI / 12);
        return [Math.cos(angle) * away, y, Math.sin(angle) * away] satisfies Spot;
      }).find((spot) =>
        placed.every((other) => Math.hypot(spot[0] - other.spot[0], spot[2] - other.spot[2]) > radius + other.radius + 0.25),
      );
      if (free) {
        placed.push({ spot: free, radius });
        return;
      }
    }
  });
  return placed.map(({ spot }) => spot);
}

/**
 * Places everything around the middle: facts for every project on a shell close to it, projects with their
 * threads further out, and the agents in a ring above. The same memory always gives the same map.
 */
export function arrange(points: Unplaced[], hidden = 0): MemoryMap {
  const [core] = points;
  if (!core) return { points: [], links: [], reach: CORE, hidden };
  const childrenOf = family(points);
  const spots = new Map<string, Spot>([[core.id, [0, 0, 0]]]);

  const projects = childrenOf(core.id).filter((point) => point.kind === "project");
  const clusters = projects.map((project, index) => cluster(project, childrenOf, index * 1.7));
  settle(clusters).forEach((middle, index) => {
    for (const [id, spot] of clusters[index]?.spots ?? []) spots.set(id, add(middle, spot));
  });

  const near = childrenOf(core.id).filter((point) => point.kind !== "project");
  near.forEach((point, index) => spots.set(point.id, shell(index, near.length, CORE + 0.3 + 0.012 * Math.sqrt(near.length), 0.6)));

  const agents = points.filter((point) => point.kind === "agent");
  const ring = Math.max(1.55, (agents.length * 0.85) / (2 * Math.PI));
  agents.forEach((agent, index) => {
    // The first stands in front, so that from the first direction no icon hides another. Two stand side by side.
    const angle = ((index + (agents.length === 2 ? 0.5 : 0)) / agents.length) * 2 * Math.PI - FACING + Math.PI / 2;
    spots.set(agent.id, [Math.cos(angle) * ring, 2.05, Math.sin(angle) * ring]);
  });

  const order = new Map(points.map((point, index) => [point.id, index]));
  const links: [number, number][] = [];
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const placed = points.map(({ home, ties = [], weight, ...point }, index): MapPoint => {
    for (const id of [home, ...ties]) {
      const from = id === undefined ? undefined : order.get(id);
      if (from !== undefined) links.push([from, index]);
    }
    const [x, y, z] = spots.get(point.id) ?? [0, 0, 0];
    return { ...point, size: round(sizeOf(point.kind, weight)), place: [round(x), round(y), round(z)] };
  });
  const reach = Math.max(...placed.map(({ place, size }) => Math.hypot(...place) + size));
  return { points: placed, links, reach: round(reach), hidden };
}
