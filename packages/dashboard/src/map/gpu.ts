// Draws the map with WebGPU.
import { cast, ICON, loadMarks, tint, tints, type Painter } from "./look";
import type { Camera, V3 } from "./camera";
import { backdrop, grains, marks, post, signs, unpack } from "./shaders";
import { gathered, presence, TALL, type MapStage } from "./stage";
import type { MapPoint } from "../lib/types";

const LIGHT: GPUTextureFormat = "rgba16float";
/** More than the server ever sends. */
const most = { items: 800, links: 4_096 };
/** How many numbers the shaders expect for the scene, for each thing in it, and for each link. */
export const FLOATS = 104;
const BODIES = 44;
const BODY = 12;
const ITEM = 12;
const LINK = 16;
/** Grains of light. All bodies share a budget, so a large memory stays smooth. Its bodies are small and need less. */
const detail = { core: 14_000, project: 1_500, thread: 520, all: 80_000, dust: 360, flow: 30 };

type Filter = "copy" | "shrink" | "bright" | "soften" | "grade";
type Drawn = "backdrop" | "dust" | "core" | "logo" | "mark" | "project" | "thread" | "line" | "flow" | "sign";

/** The graphics device and everything made with it that doesn't depend on the size of the picture. */
export interface Studio {
  device: GPUDevice;
  format: GPUTextureFormat;
  sampler: GPUSampler;
  filterLayout: GPUBindGroupLayout;
  filter: Record<Filter, GPURenderPipeline>;
  numbers: { scene: GPUBuffer; sky: GPUBuffer; items: GPUBuffer; links: GPUBuffer };
  scene: GPUBindGroup;
  /** The same numbers, but with what lights up the haze and the water where the icons would be. */
  sky: GPUBindGroup;
  draw: Record<Drawn, GPURenderPipeline>;
}
/** One pass that covers its target with a filtered picture. */
interface Step {
  into: GPUTextureView;
  pipeline: GPURenderPipeline;
  group: GPUBindGroup;
}
/** Everything that depends on the size of the picture. */
interface Frame {
  width: number;
  sky: GPUTextureView;
  light: GPUTextureView;
  under: GPUBindGroup;
  bloom: Step[];
  grade: GPUBindGroup;
  /** Where the filters that look different by day read how much of it there is. */
  day: GPUBuffer[];
  textures: GPUTexture[];
  buffers: GPUBuffer[];
}
interface Pipeline {
  code: GPUShaderModule;
  layout: GPUBindGroupLayout;
  vertex: string;
  fragment: string;
  format?: GPUTextureFormat;
  /** Covers what is behind it as far as it is solid. Light isn't solid, so it adds up. */
  blend?: boolean;
}

function createPipeline(device: GPUDevice, { code, layout, vertex, fragment, format = LIGHT, blend }: Pipeline): GPURenderPipeline {
  const mix = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  return device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module: code, entryPoint: vertex },
    fragment: { module: code, entryPoint: fragment, targets: [{ format, ...(blend ? { blend: { color: mix, alpha: mix } } : {}) }] },
    // Everything that blends is a flat square. The rest covers the whole picture with one triangle.
    primitive: { topology: blend ? "triangle-strip" : "triangle-list" },
  });
}

/** Turns the shipped pictures into one distance field per icon, on the graphics card. */
function createIcons(device: GPUDevice, pictures: ImageBitmap[]): GPUTextureView {
  const source = device.createTexture({
    size: [ICON * 2, ICON, cast.length],
    format: "rgba8unorm",
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  pictures.forEach((picture, layer) => {
    device.queue.copyExternalImageToTexture({ source: picture }, { texture: source, origin: [0, 0, layer] }, [ICON * 2, ICON]);
  });
  const fields = device.createTexture({ size: [ICON, ICON, cast.length], format: LIGHT, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const pipeline = device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code: unpack }), entryPoint: "field" } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  const view = (texture: GPUTexture) => texture.createView({ dimension: "2d-array" });
  const entries = [source, fields].map((texture, binding) => ({ binding, resource: view(texture) }));
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
  pass.dispatchWorkgroups(ICON / 8, ICON / 8, cast.length);
  pass.end();
  device.queue.submit([encoder.finish()]);
  return view(fields);
}

export function createStudio(device: GPUDevice, pictures: ImageBitmap[], format: GPUTextureFormat): Studio {
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const code = (text: string) => device.createShaderModule({ code: text });
  const filterLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ...[1, 2, 3].map((binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} })),
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" as const } },
    ],
  });
  const filters = code(post);
  const filter = (fragment: string, into?: GPUTextureFormat) => createPipeline(device, { code: filters, layout: filterLayout, vertex: "cover", fragment, format: into });

  const buffer = (floats: number, usage: number) => device.createBuffer({ size: floats * 4, usage: usage | GPUBufferUsage.COPY_DST });
  const numbers = {
    scene: buffer(FLOATS, GPUBufferUsage.UNIFORM),
    sky: buffer(FLOATS, GPUBufferUsage.UNIFORM),
    items: buffer(most.items * ITEM, GPUBufferUsage.STORAGE),
    links: buffer(most.links * LINK, GPUBufferUsage.STORAGE),
  };
  const list = { type: "read-only-storage" } as const;
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: list },
      { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: list },
    ],
  });
  const icons = createIcons(device, pictures);
  const bind = (uniform: GPUBuffer) =>
    device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: icons },
        { binding: 2, resource: sampler },
        { binding: 3, resource: { buffer: numbers.items } },
        { binding: 4, resource: { buffer: numbers.links } },
      ],
    });
  const [dots, shapes, solids] = [code(grains), code(signs), code(marks)];
  const light = (vertex: string, fragment = "grain", module = dots) => createPipeline(device, { code: module, layout, vertex, fragment, blend: true });
  const solid = (vertex: string, fragment: string) => createPipeline(device, { code: solids, layout, vertex, fragment, blend: true });
  return {
    device,
    format,
    sampler,
    filterLayout,
    filter: { copy: filter("copy"), shrink: filter("smaller"), bright: filter("bright"), soften: filter("soften"), grade: filter("grade", format) },
    numbers,
    scene: bind(numbers.scene),
    sky: bind(numbers.sky),
    draw: {
      backdrop: createPipeline(device, { code: code(backdrop), layout, vertex: "cover", fragment: "backdrop" }),
      dust: light("dust"),
      core: light("core"),
      logo: solid("logo_face", "logo"),
      mark: solid("face", "mark"),
      project: light("project"),
      thread: light("thread"),
      line: light("link_line", "line"),
      flow: light("link_grain"),
      sign: light("sign_face", "sign_mark", shapes),
    },
  };
}

function createFrame(studio: Studio, width: number, height: number): Frame {
  const { device, filterLayout, sampler, filter } = studio;
  const textures: GPUTexture[] = [];
  const buffers: GPUBuffer[] = [];
  const day: GPUBuffer[] = [];
  const target = (scale: number) => {
    const size: [number, number] = [Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale))];
    const texture = device.createTexture({ size, format: LIGHT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    textures.push(texture);
    return { view: texture.createView(), size };
  };
  // The sky and water have no fine detail, and cost the most per pixel.
  const sky = target(1 / 3);
  const light = target(1);
  const [quarter, quarterTurn, soft] = [target(1 / 4), target(1 / 4), target(1 / 4)];
  const [small, smallTurn, wide] = [target(1 / 16), target(1 / 16), target(1 / 16)];
  const group = (views: GPUTextureView[], blur?: number[]) => {
    const numbers = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(numbers, 0, new Float32Array(blur ?? [0, 0, 1, 0]));
    buffers.push(numbers);
    if (!blur) day.push(numbers);
    return device.createBindGroup({
      layout: filterLayout,
      entries: [
        { binding: 0, resource: sampler },
        ...[0, 1, 2].map((index) => ({ binding: index + 1, resource: views[index] ?? sky.view })),
        { binding: 4, resource: { buffer: numbers } },
      ],
    });
  };
  // Blur in proportion to the objects, so the glow looks the same on every screen.
  const unit = height / (2 * TALL) / 9.6 / 121;
  const blurred = (from: typeof quarter, turn: typeof quarter, into: typeof quarter, sigma: number): Step[] => [
    { into: turn.view, pipeline: filter.soften, group: group([from.view], [1 / from.size[0], 0, sigma, 0]) },
    { into: into.view, pipeline: filter.soften, group: group([turn.view], [0, 1 / from.size[1], sigma, 0]) },
  ];
  return {
    width,
    sky: sky.view,
    light: light.view,
    under: group([sky.view]),
    bloom: [
      { into: quarter.view, pipeline: filter.bright, group: group([light.view]) },
      ...blurred(quarter, quarterTurn, soft, Math.max(1.8 * unit, 0.5)),
      { into: small.view, pipeline: filter.shrink, group: group([soft.view]) },
      ...blurred(small, smallTurn, wide, Math.max((9 * unit) / 4, 0.5)),
    ],
    grade: group([light.view, soft.view, wide.view]),
    day,
    textures,
    buffers,
  };
}

const kinds: MapPoint["kind"][] = ["core", "project", "thread", "decision", "fact", "task", "agent"];
const CHOICE = 8;

/** What the shaders read about each point, and the ring around the choice as the last one. */
export function itemNumbers({ map, places, lights, groups, chosen, ring }: MapStage): Float32Array<ArrayBuffer> {
  const rows = [...groups.projects, ...groups.balls, ...groups.signs].map((index) => {
    const point = map.points[index];
    if (!point) return Array<number>(ITEM).fill(0);
    const life = [kinds.indexOf(point.kind), index, point.waiting ? 1 : 0, chosen === index ? 1 : 0];
    return [...(places[index] ?? [0, 0, 0]), point.size, ...tint(point), lights[index] ?? 0, ...life];
  });
  const point = map.points[chosen ?? -1];
  if (point && chosen !== undefined) {
    // Settles around the choice from a little further out.
    const size = point.size * (point.kind === "project" ? 2.1 : 1.6) * (1.9 - 0.9 * ring) + 0.02;
    rows.push([...(places[chosen] ?? [0, 0, 0]), size, 1, 0.9, 0.78, ring * 0.75, CHOICE, chosen, 0, 0]);
  }
  return new Float32Array(rows.slice(0, most.items).flat());
}

/** The links worth drawing. Those that carry something come first, so they can be drawn again as grains. */
export function linkNumbers({ map, places, links }: MapStage): { numbers: Float32Array<ArrayBuffer>; shown: number; flowing: number } {
  const shown = links.filter(({ light }) => light > 0.004).sort((a, b) => b.flow - a.flow).slice(0, most.links);
  const numbers = new Float32Array(shown.length * LINK);
  shown.forEach(({ from, to, light, flow }, index) => {
    const [start, end] = [map.points[from], map.points[to]];
    if (!start || !end) return;
    const [a, b]: V3[] = [places[from] ?? [0, 0, 0], places[to] ?? [0, 0, 0]];
    if (!a || !b) return;
    const length = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), 0.01);
    const half = (size: number) => Math.min((size * 1.12) / length, 0.45);
    numbers.set([...a, light, ...b, flow, ...tint(start), half(start.size), ...tint(end), half(end.size)], index * LINK);
  });
  return { numbers, shown: shown.length, flowing: shown.filter(({ flow }) => flow > 0.02).length };
}

/** How many grains each body gets. A large memory has many bodies, which are smaller on screen. */
const grainsPer = (wanted: number, bodies: number) => Math.max(Math.min(wanted, Math.floor(detail.all / Math.max(bodies, 1))), 40);

function sceneNumbers(stage: MapStage, camera: Camera, width: number, density: number) {
  const { map, places, lights, groups, time } = stage;
  const bright = (index: number) => Math.min(lights[index] ?? 0, 1);
  const at = (index: number): V3 => places[index] ?? [0, 0, 0];
  const [across, tall] = camera.half;
  const per = { project: grainsPer(detail.project, groups.projects.length), thread: grainsPer(detail.thread, groups.balls.length) };
  const scene = new Float32Array(FLOATS);
  scene.set(camera.projection, 0);
  scene.set([...camera.eye, time, ...camera.right, across, ...camera.up, tall, ...camera.forward, width / (2 * across)], 16);
  scene.set([1 - 0.5 * bright(0), 1 - gathered(stage), detail.core, width], 32);
  scene.set([camera.distance, density, stage.day, 0, per.project, per.thread, groups.projects.length, detail.flow], 36);
  const sky = new Float32Array(scene);
  const lamps = [...groups.projects].sort((a, b) => bright(b) - bright(a));
  cast.forEach((_, slot) => {
    const index = lamps[slot];
    const size = (map.points[index ?? -1]?.size ?? 0.1) * 1.6;
    sky.set(index === undefined ? [0, -50, 0, 0.1] : [...at(index), size, ...tints.project, bright(index) * 0.9], BODIES + slot * BODY);
  });
  for (const index of groups.marks) {
    const point = map.points[index];
    const slot = point?.agent ? cast.indexOf(point.agent) : -1;
    if (point && slot >= 0 && bright(index) > 0.01) scene.set([...at(index), point.size * presence(stage, index), ...tint(point), 0.62 + 0.38 * bright(index), time * 0.4 + index, slot, 0, 0], BODIES + slot * BODY);
  }
  return { scene, sky, per };
}

/** Starts a pass that clears its target first. */
const begin = (encoder: GPUCommandEncoder, into: GPUTextureView) =>
  encoder.beginRenderPass({ colorAttachments: [{ view: into, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });

function cover(encoder: GPUCommandEncoder, { into, pipeline, group }: Step) {
  const pass = begin(encoder, into);
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
}

function render(studio: Studio, frame: Frame, target: GPUTextureView, picture: { stage: MapStage; camera: Camera; density: number }) {
  const { device, draw, filter, numbers } = studio;
  const { stage, camera, density } = picture;
  const { groups } = stage;
  const items = itemNumbers(stage);
  const links = linkNumbers(stage);
  const { scene, sky, per } = sceneNumbers(stage, camera, frame.width, density);
  const { queue } = device;
  if (items.length) queue.writeBuffer(numbers.items, 0, items);
  if (links.shown) queue.writeBuffer(numbers.links, 0, links.numbers);
  queue.writeBuffer(numbers.scene, 0, scene);
  queue.writeBuffer(numbers.sky, 0, sky);
  for (const filters of frame.day) queue.writeBuffer(filters, 12, new Float32Array([stage.day]));

  const encoder = device.createCommandEncoder();
  cover(encoder, { into: frame.sky, pipeline: draw.backdrop, group: studio.sky });
  const light = begin(encoder, frame.light);
  light.setPipeline(filter.copy);
  light.setBindGroup(0, frame.under);
  light.draw(3);
  light.setBindGroup(0, studio.scene);
  const put = (pipeline: GPURenderPipeline, instances: number, first = 0, vertices = 4) => {
    if (!instances) return;
    light.setPipeline(pipeline);
    light.draw(vertices, instances, 0, first);
  };
  put(draw.dust, detail.dust);
  put(draw.line, links.shown, 0, 48);
  put(draw.flow, links.flowing * detail.flow);
  put(draw.logo, 1);
  put(draw.core, detail.core);
  put(draw.project, groups.projects.length * per.project);
  put(draw.thread, groups.balls.length * per.thread);
  const before = groups.projects.length + groups.balls.length;
  put(draw.sign, items.length / ITEM - before, before);
  // Icons are solid, so they go on last.
  put(draw.mark, cast.length);
  light.end();
  for (const step of [...frame.bloom, { into: target, pipeline: filter.grade, group: frame.grade }]) cover(encoder, step);
  queue.submit([encoder.finish()]);
}

function discard({ textures, buffers }: Frame) {
  for (const item of [...textures, ...buffers]) item.destroy();
}

export function gpuPainter(studio: Studio, canvas: HTMLCanvasElement): Painter | undefined {
  const { device, format } = studio;
  const context = canvas.getContext("webgpu");
  if (!context) return undefined;
  context.configure({ device, format, alphaMode: "opaque" });
  let frame: Frame | undefined;
  return {
    limit: device.limits.maxTextureDimension2D,
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
      if (frame) discard(frame);
      frame = createFrame(studio, width, height);
    },
    paint(stage, camera, density) {
      if (frame) render(studio, frame, context.getCurrentTexture().createView(), { stage, camera, density });
    },
    close() {
      if (frame) discard(frame);
      frame = undefined;
      context.unconfigure();
    },
  };
}

async function open(gpu: GPU): Promise<Studio | undefined> {
  const adapter = await gpu.requestAdapter();
  // Without a real graphics card this would crawl. The simpler drawing looks better than a slideshow.
  if (!adapter || adapter.info.isFallbackAdapter) return undefined;
  const [device, pictures] = await Promise.all([adapter.requestDevice(), loadMarks()]);
  device.pushErrorScope("validation");
  const studio = createStudio(device, pictures, gpu.getPreferredCanvasFormat());
  const problem = await device.popErrorScope();
  if (!problem) return studio;
  device.destroy();
  throw new Error(problem.message);
}

let opened: Promise<Studio | undefined> | undefined;

/** The graphics device, kept so opening the map again is instant. Nothing when this browser can't use one. */
export function openStudio(): Promise<Studio | undefined> {
  const { gpu } = navigator as { gpu?: GPU };
  if (!gpu) return Promise.resolve(undefined);
  const opening = (opened ??= open(gpu).then(
    (studio) => {
      // The system can take the device away, for example after sleep.
      void studio?.device.lost.then(() => {
        if (opened === opening) opened = undefined;
      });
      return studio;
    },
    (error: unknown) => {
      console.error("The 3D scene could not start", error);
      return undefined;
    },
  ));
  return opening;
}
