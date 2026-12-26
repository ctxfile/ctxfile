import type { MapPoint } from "../../../shared/voice";
import type { Camera } from "../scene/camera";
import { FLOATS } from "../scene/renderer";
import { backdrop, grains, marks } from "../scene/shaders";
import { cast, glow, type V3 } from "../scene/stage";
import { buffers, createPipeline, finish, pass, seen, type Frame, type Tools } from "../scene/tools";
import { bodies, signs } from "./shaders";
import { gathered, presence, type MapStage } from "./stage";

/** More than the engine ever sends. */
const most = { items: 800, links: 4_096 };
const ITEM = 12;
const LINK = 16;

/** How much detail there is room for: a phone has fewer grains than a computer. */
export interface Detail {
  core: number;
  project: number;
  thread: number;
  /** Shared by all bodies, so a large memory stays smooth. Its bodies are small and need less. */
  all: number;
  dust: number;
  flow: number;
}
const phone: Detail = { core: 9_000, project: 900, thread: 320, all: 42_000, dust: 220, flow: 26 };

type Drawn = "backdrop" | "dust" | "core" | "logo" | "mark" | "project" | "thread" | "line" | "flow" | "sign";

/** Everything the map needs that outlives a change of size. */
export interface Room extends Tools {
  numbers: { scene: GPUBuffer; sky: GPUBuffer; items: GPUBuffer; links: GPUBuffer };
  scene: GPUBindGroup;
  /** The same numbers, but with what lights up the haze and the water where the icons would be. */
  sky: GPUBindGroup;
  draw: Record<Drawn, GPURenderPipeline>;
  detail: Detail;
}

export function createRoom(tools: Tools, detail = phone): Room {
  const { device, icons, sampler } = tools;
  const buffer = (floats: number, usage: number) => device.createBuffer({ size: floats * 4, usage: usage | buffers.copyDst });
  const numbers = {
    scene: buffer(FLOATS, buffers.uniform),
    sky: buffer(FLOATS, buffers.uniform),
    items: buffer(most.items * ITEM, buffers.storage),
    links: buffer(most.links * LINK, buffers.storage),
  };
  const list = { type: "read-only-storage" } as const;
  const group = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: seen.vertex | seen.fragment, buffer: { type: "uniform" } },
      { binding: 2, visibility: seen.fragment, texture: { viewDimension: "2d-array" } },
      { binding: 3, visibility: seen.fragment, sampler: {} },
      { binding: 4, visibility: seen.vertex, buffer: list },
      { binding: 5, visibility: seen.vertex, buffer: list },
    ],
  });
  const bind = (uniform: GPUBuffer) =>
    device.createBindGroup({
      layout: group,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 2, resource: icons },
        { binding: 3, resource: sampler },
        { binding: 4, resource: { buffer: numbers.items } },
        { binding: 5, resource: { buffer: numbers.links } },
      ],
    });
  const code = (text: string) => device.createShaderModule({ code: text });
  const [voice, own, faces, shapes] = [code(grains), code(bodies), code(marks), code(signs)];
  const strip = "triangle-strip" as const;
  const light = (module: GPUShaderModule, vertex: string, fragment = "grain") =>
    createPipeline(device, { code: module, group, vertex, fragment, blend: true, topology: strip });
  const solid = (vertex: string, fragment: string) => createPipeline(device, { code: faces, group, vertex, fragment, blend: true, topology: strip });
  return {
    ...tools,
    numbers,
    detail,
    scene: bind(numbers.scene),
    sky: bind(numbers.sky),
    draw: {
      backdrop: createPipeline(device, { code: code(backdrop), group, vertex: "cover", fragment: "backdrop" }),
      dust: light(voice, "dust"),
      core: light(voice, "core"),
      logo: solid("logo_face", "logo"),
      mark: solid("face", "mark"),
      project: light(own, "project"),
      thread: light(own, "thread"),
      line: light(own, "link_line", "line"),
      flow: light(own, "link_grain"),
      sign: light(shapes, "sign_face", "sign_mark"),
    },
  };
}

const kinds: MapPoint["kind"][] = ["core", "project", "thread", "decision", "fact", "task", "agent"];
const tints: Record<MapPoint["kind"], V3> = {
  core: [1, 0.42, 0.14],
  project: [1, 0.44, 0.12],
  thread: [1, 0.72, 0.46],
  decision: [0.28, 0.62, 1],
  fact: [1, 0.86, 0.58],
  task: [0.86, 0.9, 1],
  agent: [0.44, 0.56, 0.72],
};
function tint({ kind, agent }: MapPoint): V3 {
  "worklet";
  return kind === "agent" && agent ? glow(cast.indexOf(agent)) : tints[kind];
}

/** Draws one picture of the map. Safe to call on the UI thread. */
export function renderMap(room: Room, frame: Frame, target: GPUTextureView, stage: MapStage, camera: Camera, density: number) {
  "worklet";
  const { device, draw, filter, detail } = room;
  const { map, places, lights, groups, time, chosen } = stage;
  const { queue } = device;
  const at = (index: number): V3 => places[index] ?? [0, 0, 0];
  const bright = (index: number) => Math.min(lights[index] ?? 0, 1);

  const items = new Float32Array((groups.projects.length + groups.balls.length + groups.signs.length + 1) * ITEM);
  let next = 0;
  const add = (index: number, ring?: number) => {
    const point = map.points[index];
    if (!point) return;
    const around = point.size * (point.kind === "project" ? 2.1 : 1.6);
    const size = ring === undefined ? point.size : around * (1.9 - 0.9 * ring) + 0.02;
    const color: V3 = ring === undefined ? tint(point) : [1, 0.9, 0.78];
    const life = ring === undefined ? [kinds.indexOf(point.kind), index, point.waiting ? 1 : 0, chosen === index ? 1 : 0] : [8, index, 0, 0];
    items.set([...at(index), size, ...color, ring === undefined ? (lights[index] ?? 0) : ring * 0.75, ...life], next * ITEM);
    next += 1;
  };
  for (const group of [groups.projects, groups.balls, groups.signs]) for (const index of group) add(index);
  // Settles around the choice from a little further out.
  if (chosen !== undefined) add(chosen, stage.ring);
  queue.writeBuffer(room.numbers.items, 0, items);

  // Those that carry something come first, so they can be drawn again as grains.
  const shown = stage.links.filter(({ light }) => light > 0.004).sort((a, b) => b.flow - a.flow).slice(0, most.links);
  const flowing = shown.filter(({ flow }) => flow > 0.02).length;
  const lines = new Float32Array(shown.length * LINK);
  shown.forEach(({ from, to, light, flow }, index) => {
    const [start, end] = [map.points[from], map.points[to]];
    if (!start || !end) return;
    const [a, b] = [at(from), at(to)];
    const length = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), 0.01);
    const half = (size: number) => Math.min((size * 1.12) / length, 0.45);
    lines.set([...a, light, ...b, flow, ...tint(start), half(start.size), ...tint(end), half(end.size)], index * LINK);
  });
  if (shown.length) queue.writeBuffer(room.numbers.links, 0, lines);

  // A large memory has many bodies, which are smaller on screen and need less detail.
  const grainsPer = (wanted: number, bodiesThere: number) => Math.max(Math.min(wanted, Math.floor(detail.all / Math.max(bodiesThere, 1))), 40);
  const project = grainsPer(detail.project, groups.projects.length);
  const thread = grainsPer(detail.thread, groups.balls.length);
  const [across, tall] = camera.half;
  const numbers = new Float32Array(FLOATS);
  numbers.set(camera.projection, 0);
  numbers.set([...camera.eye, time], 16);
  numbers.set([...camera.right, across], 20);
  numbers.set([...camera.up, tall], 24);
  numbers.set([...camera.forward, frame.width / (2 * across)], 28);
  // The core rests here. It is the quiet middle of the map instead of a voice.
  numbers.set([1 - 0.5 * bright(0), 0, 0, 0], 32);
  numbers.set([0, 0, 1 - gathered(stage), camera.lift], 36);
  numbers.set([detail.core, 1, frame.width, 1], 40);
  numbers.set([camera.distance, density, stage.day, 0, project, thread, groups.projects.length, detail.flow], FLOATS - 8);
  const lamps = [...groups.projects].sort((a, b) => bright(b) - bright(a)).slice(0, cast.length);
  const sky = new Float32Array(numbers);
  cast.forEach((_, slot) => {
    const index = lamps[slot];
    const size = (map.points[index ?? -1]?.size ?? 0.1) * 1.6;
    sky.set(index === undefined ? [0, -50, 0, 0.1] : [...at(index), size, ...tints.project, bright(index) * 0.9], 44 + slot * 12);
  });
  groups.marks.forEach((index) => {
    const point = map.points[index];
    const slot = point?.agent ? cast.indexOf(point.agent) : -1;
    if (!point || slot < 0) return;
    numbers.set([...at(index), point.size * presence(stage, index), ...tint(point), 0.62 + 0.38 * bright(index), 0, 0, time * 0.4 + index, slot], 44 + slot * 12);
  });
  queue.writeBuffer(room.numbers.scene, 0, numbers);
  queue.writeBuffer(room.numbers.sky, 0, sky);

  const encoder = device.createCommandEncoder();
  const behind = pass(encoder, frame.sky);
  behind.setPipeline(draw.backdrop);
  behind.setBindGroup(0, room.sky);
  behind.draw(3);
  behind.end();

  const light = pass(encoder, frame.light);
  light.setPipeline(filter.copy);
  light.setBindGroup(0, frame.under);
  light.draw(3);
  light.setBindGroup(0, room.scene);
  const put = (pipeline: GPURenderPipeline, instances: number, first = 0, vertices = 4) => {
    if (!instances) return;
    light.setPipeline(pipeline);
    light.draw(vertices, instances, 0, first);
  };
  put(draw.dust, detail.dust);
  put(draw.line, shown.length, 0, 48);
  put(draw.flow, flowing * detail.flow);
  put(draw.logo, 1);
  put(draw.core, detail.core);
  put(draw.project, groups.projects.length * project);
  put(draw.thread, groups.balls.length * thread);
  put(draw.sign, groups.signs.length + (chosen === undefined ? 0 : 1), groups.projects.length + groups.balls.length);
  // Icons are solid, so they go on last.
  put(draw.mark, cast.length);
  light.end();
  finish(room, { frame, encoder, target, day: stage.day });
}
