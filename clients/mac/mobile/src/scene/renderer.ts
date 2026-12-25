import type { Camera } from "./camera";
import { backdrop, grains, marks } from "./shaders";
import { beams, cast, glow, type Stage } from "./stage";
import { buffers, createPipeline, finish, GRAINS, pass, seen, type Frame, type Tools } from "./tools";

const AGENTS = cast.length;
const count = { core: 15_000, beam: 260, dust: 260, crown: 180, beams: 12 };
/** The scene's numbers, laid out like Scene in shaders.ts. */
export const FLOATS = 16 + 7 * 4 + AGENTS * 12 + 48 * 4 + count.beams * 16 + 2 * 4;
/** Where in them it says how much it is day. */
export const DAY = FLOATS - 6;

type Drawn = "backdrop" | "mark" | "logo" | "dust" | "crown" | "core" | "agent" | "beam";

/** Everything the voice scene needs that outlives a change of size. */
export interface Studio extends Tools {
  uniform: GPUBuffer;
  scene: GPUBindGroup;
  draw: Record<Drawn, GPURenderPipeline>;
}

export function createStudio(tools: Tools): Studio {
  const { device, icons, points, sampler } = tools;
  const uniform = device.createBuffer({ size: FLOATS * 4, usage: buffers.uniform | buffers.copyDst });
  const group = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: seen.vertex | seen.fragment, buffer: { type: "uniform" } },
      { binding: 1, visibility: seen.vertex, buffer: { type: "read-only-storage" } },
      { binding: 2, visibility: seen.fragment, texture: { viewDimension: "2d-array" } },
      { binding: 3, visibility: seen.fragment, sampler: {} },
    ],
  });
  const scene = device.createBindGroup({
    layout: group,
    entries: [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: { buffer: points } },
      { binding: 2, resource: icons },
      { binding: 3, resource: sampler },
    ],
  });
  const [sky, dots, faces] = [backdrop, grains, marks].map((code) => device.createShaderModule({ code }));
  if (!sky || !dots || !faces) throw new Error("Shaders are missing");
  const strip = "triangle-strip" as const;
  const light = (vertex: string, fragment = "grain") => {
    return createPipeline(device, { code: dots, group, vertex, fragment, blend: true, topology: strip });
  };
  return {
    ...tools,
    uniform,
    scene,
    draw: {
      backdrop: createPipeline(device, { code: sky, group, vertex: "cover", fragment: "backdrop" }),
      mark: createPipeline(device, { code: faces, group, vertex: "face", fragment: "mark", blend: true, topology: strip }),
      logo: createPipeline(device, { code: faces, group, vertex: "logo_face", fragment: "logo", blend: true, topology: strip }),
      dust: light("dust"),
      crown: light("crown_stroke", "crown"),
      core: light("core"),
      agent: light("agent"),
      beam: light("beam"),
    },
  };
}

function fill(numbers: Float32Array, stage: Stage, camera: Camera, frame: Frame): number {
  "worklet";
  const [across, tall] = camera.half;
  numbers.set(camera.projection, 0);
  numbers.set([...camera.eye, stage.time], 16);
  numbers.set([...camera.right, across], 20);
  numbers.set([...camera.up, tall], 24);
  numbers.set([...camera.forward, frame.width / (2 * across)], 28);
  numbers.set(stage.phase, 32);
  numbers.set([stage.you, stage.voice, stage.connecting, camera.lift], 36);
  numbers.set([count.core, GRAINS, frame.width, count.beam], 40);
  stage.bodies.forEach((body, index) => {
    const place = [...body.position, 0.42 * (1 + 0.1 * body.working)];
    numbers.set([...place, ...glow(index), body.presence, body.working, body.flash, body.spin, index], 44 + index * 12);
  });
  numbers.set(stage.history, 104);
  const lines = beams(stage).slice(0, count.beams);
  lines.forEach(({ from, to, start, end, strength }, index) => {
    numbers.set([...from, strength, ...to, 0, ...start, 0, ...end, 0], 296 + index * 16);
  });
  numbers[DAY] = stage.day;
  return lines.length;
}

/** Draws one picture. Safe to call on the UI thread. */
export function render(studio: Studio, frame: Frame, target: GPUTextureView, stage: Stage, camera: Camera) {
  "worklet";
  const { device, draw, filter } = studio;
  const numbers = new Float32Array(FLOATS);
  const lines = fill(numbers, stage, camera, frame);
  device.queue.writeBuffer(studio.uniform, 0, numbers);
  const encoder = device.createCommandEncoder();

  const sky = pass(encoder, frame.sky);
  sky.setPipeline(draw.backdrop);
  sky.setBindGroup(0, studio.scene);
  sky.draw(3);
  sky.end();

  const light = pass(encoder, frame.light);
  light.setPipeline(filter.copy);
  light.setBindGroup(0, frame.under);
  light.draw(3);
  light.setBindGroup(0, studio.scene);
  const put = (pipeline: GPURenderPipeline, instances: number) => {
    light.setPipeline(pipeline);
    light.draw(4, instances);
  };
  put(draw.mark, AGENTS);
  put(draw.logo, 1);
  put(draw.dust, count.dust);
  put(draw.crown, count.crown);
  put(draw.core, count.core);
  put(draw.agent, GRAINS * AGENTS);
  if (lines) put(draw.beam, count.beam * lines);
  light.end();

  finish(studio, { frame, encoder, target, day: stage.day });
}
