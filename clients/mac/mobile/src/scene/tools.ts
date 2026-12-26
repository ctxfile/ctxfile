// What both 3D scenes are drawn with: the official icons, the filters for light, and the last steps of each picture.
import { cast } from "./stage";
import { post, unpack } from "./shaders";

// The flag values are part of the WebGPU standard. Written out, this file also runs where the globals
// don't exist yet, such as a fresh UI thread or a test.
export const use = { copyDst: 0x02, bind: 0x04, store: 0x08, attach: 0x10 };
export const buffers = { copyDst: 0x08, uniform: 0x40, storage: 0x80 };
export const seen = { vertex: 0x1, fragment: 0x2, compute: 0x4 };

export const ICON = 256;
/** Grains that live on each icon. */
export const GRAINS = 1_300;
const LIGHT: GPUTextureFormat = "rgba16float";

type Filtered = "copy" | "shrink" | "bright" | "soften" | "grade";

export interface Tools {
  device: GPUDevice;
  /** Each icon's colors, and how far every spot is from its outline. One layer per agent. */
  icons: GPUTextureView;
  /** Where on each icon its grains sit. */
  points: GPUBuffer;
  sampler: GPUSampler;
  layout: GPUBindGroupLayout;
  filter: Record<Filtered, GPURenderPipeline>;
}

/** One pass that covers its target with a filtered picture. */
interface Step {
  into: GPUTextureView;
  pipeline: GPURenderPipeline;
  group: GPUBindGroup;
}

/** Everything that depends on the size of the picture. */
export interface Frame {
  width: number;
  height: number;
  sky: GPUTextureView;
  light: GPUTextureView;
  under: GPUBindGroup;
  bloom: Step[];
  grade: GPUBindGroup;
  /** Where the filters that look different by day read how much of it there is. */
  day: GPUBuffer[];
  textures: GPUTexture[];
}

/** Holds the shipped icon pictures, one per layer, before they are unpacked. */
export function pictureTexture(device: GPUDevice): GPUTexture {
  return device.createTexture({
    size: [ICON * 2, ICON, cast.length],
    format: "rgba8unorm",
    usage: use.copyDst | use.bind | use.attach,
  });
}

interface Pipeline {
  code: GPUShaderModule;
  group: GPUBindGroupLayout;
  vertex: string;
  fragment: string;
  format?: GPUTextureFormat;
  /** Covers what is behind it by its alpha. At night light has none, so it only adds. */
  blend?: boolean;
  topology?: GPUPrimitiveTopology;
}

export function createPipeline(device: GPUDevice, options: Pipeline): GPURenderPipeline {
  const { code, group, vertex, fragment, format = LIGHT, blend, topology = "triangle-list" } = options;
  const mix = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  return device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [group] }),
    vertex: { module: code, entryPoint: vertex },
    fragment: {
      module: code,
      entryPoint: fragment,
      targets: [{ format, ...(blend ? { blend: { color: mix, alpha: mix } } : {}) }],
    },
    primitive: { topology },
  });
}

export function createTools(device: GPUDevice, pictures: GPUTexture, output: GPUTextureFormat): Tools {
  const fields = device.createTexture({ size: [ICON, ICON, cast.length], format: LIGHT, usage: use.store | use.bind });
  const points = device.createBuffer({ size: cast.length * GRAINS * 8, usage: buffers.storage });
  measure(device, pictures, fields, points);
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: seen.fragment, sampler: {} },
      ...[1, 2, 3].map((binding) => ({ binding, visibility: seen.fragment, texture: {} })),
      { binding: 4, visibility: seen.fragment, buffer: { type: "uniform" as const } },
    ],
  });
  const code = device.createShaderModule({ code: post });
  const filter = (fragment: string, format?: GPUTextureFormat) => createPipeline(device, { code, group: layout, vertex: "cover", fragment, format });
  return {
    device,
    icons: fields.createView({ dimension: "2d-array" }),
    points,
    sampler: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
    layout,
    filter: { copy: filter("copy"), shrink: filter("smaller"), bright: filter("bright"), soften: filter("soften"), grade: filter("grade", output) },
  };
}

function measure(device: GPUDevice, pictures: GPUTexture, fields: GPUTexture, points: GPUBuffer) {
  const module = device.createShaderModule({ code: unpack });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  const step = (entryPoint: string, entries: GPUBindGroupEntry[], size: [number, number, number]) => {
    const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint } });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(...size);
  };
  const picture = { binding: 0, resource: pictures.createView({ dimension: "2d-array" }) };
  step("field", [picture, { binding: 1, resource: fields.createView({ dimension: "2d-array" }) }], [ICON / 8, ICON / 8, cast.length]);
  step("scatter", [picture, { binding: 2, resource: { buffer: points } }], [Math.ceil((cast.length * GRAINS) / 64), 1, 1]);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

/** The focus is how many pixels something one unit wide covers at distance 1. */
export function createFrame(tools: Tools, width: number, height: number, focus: number): Frame {
  const { device, layout, sampler, filter } = tools;
  const textures: GPUTexture[] = [];
  const target = (scale: number) => {
    const size: [number, number] = [Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale))];
    const texture = device.createTexture({ size, format: LIGHT, usage: use.attach | use.bind });
    textures.push(texture);
    return { view: texture.createView(), size };
  };
  // The sky and water have no fine detail, and cost the most per pixel.
  const sky = target(1 / 3);
  const light = target(1);
  const [quarter, quarterTurn, soft] = [target(1 / 4), target(1 / 4), target(1 / 4)];
  const [small, smallTurn, wide] = [target(1 / 16), target(1 / 16), target(1 / 16)];

  const day: GPUBuffer[] = [];
  const group = (views: GPUTextureView[], blur?: number[]) => {
    const numbers = device.createBuffer({ size: 16, usage: buffers.uniform | buffers.copyDst });
    if (!blur) day.push(numbers);
    device.queue.writeBuffer(numbers, 0, new Float32Array(blur ?? [0, 0, 1, 0]));
    const pick = (index: number) => views[index] ?? sky.view;
    return device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: sampler },
        { binding: 1, resource: pick(0) },
        { binding: 2, resource: pick(1) },
        { binding: 3, resource: pick(2) },
        { binding: 4, resource: { buffer: numbers } },
      ],
    });
  };
  // Blur in proportion to the objects, so the glow looks the same on every screen.
  const unit = focus / 9.6 / 121;
  const blurred = (from: typeof quarter, turn: typeof quarter, into: typeof quarter, sigma: number): Step[] => [
    { into: turn.view, pipeline: filter.soften, group: group([from.view], [1 / from.size[0], 0, sigma, 0]) },
    { into: into.view, pipeline: filter.soften, group: group([turn.view], [0, 1 / from.size[1], sigma, 0]) },
  ];
  return {
    width,
    height,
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
  };
}

/** Starts a pass that clears its target first. */
export function pass(encoder: GPUCommandEncoder, into: GPUTextureView): GPURenderPassEncoder {
  "worklet";
  return encoder.beginRenderPass({
    colorAttachments: [{ view: into, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
  });
}

interface Finish {
  frame: Frame;
  encoder: GPUCommandEncoder;
  target: GPUTextureView;
  /** 0 in the dark theme, 1 in the light one. */
  day: number;
}

/** Adds the glow, grades the colors, and hands the finished picture to the screen. */
export function finish(tools: Tools, { frame, encoder, target, day }: Finish) {
  "worklet";
  for (const numbers of frame.day) tools.device.queue.writeBuffer(numbers, 12, new Float32Array([day]));
  for (const step of [...frame.bloom, { into: target, pipeline: tools.filter.grade, group: frame.grade }]) {
    const next = pass(encoder, step.into);
    next.setPipeline(step.pipeline);
    next.setBindGroup(0, step.group);
    next.draw(3);
    next.end();
  }
  tools.device.queue.submit([encoder.finish()]);
}
