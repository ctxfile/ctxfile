/** @jest-environment node */
import { createCamera, place } from "../src/scene/camera";
import { createStudio, render, type Studio } from "../src/scene/renderer";
import { advance, createStage, type Mood } from "../src/scene/stage";
import { createFrame } from "../src/scene/tools";
import { brightness, openGPU, pigment, takePicture, type Color } from "./support/gpu";

const [width, height] = [393, 852];
let problems: string[];
let studio: Studio;

beforeAll(async () => {
  const gpu = await openGPU();
  problems = gpu.problems;
  studio = createStudio(gpu.tools);
});
afterAll(() => studio.device.destroy());

async function draw(change: Partial<Mood>, presence: number[], working: number[] = [], day = 0, name?: string) {
  const figures = presence.map((value, index) => ({ presence: value, working: working.includes(index), lead: working[0] ?? index }));
  const stage = createStage(day);
  const mood: Mood = { phase: "listening", measured: true, still: false, figures, ...change };
  for (let count = 0; count < 360; count++) advance(stage, 1 / 60, mood, { you: 0, voice: 0 });
  const camera = createCamera(stage.turn, stage.time, width / height);
  const frame = createFrame(studio, width, height, width / (2 * camera.half[0]));
  const near = await takePicture(studio.device, width, height, (target) => render(studio, frame, target, stage, camera), { name, day: day > 0.5 });
  const spots = stage.bodies.map(({ position }) => place(camera, position));
  const core = place(camera, [0, 0, 0]);
  const at = (across: number, up: number): Color => {
    const spot = place(camera, [across * 0.5, up * 0.5, 0]);
    return near(spot.x * width, spot.y * height, 2);
  };
  return {
    // Places on the logo, measured from its middle: along its left and lower edges, its dot, and the empty page above the dot.
    logo: { edges: [at(-0.618, 0), at(0, -0.882)], dot: at(-0.029, -0.235), page: at(-0.2, 0.45) },
    core: near(core.x * width, core.y * height, 20),
    agents: spots.map(({ x, y }) => near(x * width, y * height, 30)),
    corner: near(12, 12, 8),
  };
}
it("draws each agent in its icon's own colors", async () => {
  const { agents, core, corner } = await draw({}, [1, 1, 1, 1, 1]);
  const [chatgpt, claude, , grok, muse] = agents as [Color, Color, Color, Color, Color];
  for (const color of agents) expect(brightness(color)).toBeGreaterThan(110);
  for (const [red, green, blue] of [chatgpt, grok]) {
    expect(Math.abs(red - green)).toBeLessThan(40);
    expect(Math.abs(red - blue)).toBeLessThan(60);
  }
  expect(claude[0]).toBeGreaterThan(claude[2] * 1.4);
  expect(muse[2]).toBeGreaterThan(muse[0] * 1.8);
  expect(core[0]).toBeGreaterThan(core[2]);
  // Night, but never plain black.
  expect(corner[2]).toBeGreaterThan(corner[0]);
  expect(brightness(corner)).toBeGreaterThan(4);
  expect(problems).toEqual([]);
});
it("leaves only dust of an agent that can't work", async () => {
  const ready = await draw({}, [1, 1, 1, 1, 1]);
  const missing = await draw({}, [1, 1, 1, 0.16, 1]);
  expect(brightness(missing.agents[3])).toBeLessThan(brightness(ready.agents[3]) * 0.75);
  expect(brightness(missing.agents[1])).toBeGreaterThan(110);
});
it("lights up whoever is working", async () => {
  const idle = await draw({ phase: "thinking" }, [1, 1, 1, 1, 1]);
  const busy = await draw({ phase: "thinking" }, [1, 1, 1, 1, 1], [1, 4]);
  expect(brightness(busy.agents[1])).toBeGreaterThan(brightness(idle.agents[1]));
  expect(problems).toEqual([]);
});
it("turns the core cool while it hears you", async () => {
  const calm = await draw({}, [1, 1, 1, 1, 1]);
  const hearing = await draw({ phase: "hearing" }, [1, 1, 1, 1, 1]);
  expect(hearing.core[2] / hearing.core[0]).toBeGreaterThan(calm.core[2] / calm.core[0]);
});
it("carries the ctxfile logo in the core whatever the conversation is doing", async () => {
  for (const phase of ["listening", "hearing", "thinking", "speaking"] as const) {
    const { logo } = await draw({ phase }, [1, 1, 1, 1, 1]);
    for (const spot of [...logo.edges, logo.dot]) expect(brightness(spot)).toBeGreaterThan(brightness(logo.page) + 40);
  }
  // Until it has found the computer there is no core to hold it.
  const { logo } = await draw({ phase: "connecting" }, [1, 1, 1, 1, 1]);
  expect(brightness(logo.edges[0])).toBeLessThan(150);
  expect(problems).toEqual([]);
});

describe("by day", () => {
  it("draws the same agents as pigment on a light page", async () => {
    const { agents, core, corner, logo } = await draw({}, [1, 1, 1, 1, 1], [], 1, "day");
    await draw({}, [1, 1, 1, 1, 1], [], 0, "night");
    const [chatgpt, claude, , grok, muse] = agents as [Color, Color, Color, Color, Color];
    for (const channel of corner) expect(channel).toBeGreaterThan(205);
    for (const color of agents) expect(pigment(color)).toBeGreaterThan(110);
    // White icons turn to ink. The others keep their color.
    for (const color of [chatgpt, grok]) expect(brightness(color)).toBeLessThan(120);
    expect(claude[0]).toBeGreaterThan(claude[2] * 1.4);
    expect(muse[2]).toBeGreaterThan(muse[0] * 1.5);
    expect(core[0]).toBeGreaterThan(core[2] * 1.2);
    for (const spot of [...logo.edges, logo.dot]) expect(pigment(spot)).toBeGreaterThan(60);
    expect(problems).toEqual([]);
  });
  it("still shows who can't work, who works and who is heard", async () => {
    const ready = await draw({ phase: "thinking" }, [1, 1, 1, 1, 1], [], 1);
    const missing = await draw({ phase: "thinking" }, [1, 1, 1, 0.16, 1], [1, 4], 1, "day-working");
    expect(pigment(missing.agents[3])).toBeLessThan(pigment(ready.agents[3]) * 0.75);
    const hearing = await draw({ phase: "hearing" }, [1, 1, 1, 1, 1], [], 1, "day-hearing");
    expect(hearing.core[2] / hearing.core[0]).toBeGreaterThan(ready.core[2] / ready.core[0]);
  });
  it("passes through the colors in between", async () => {
    const corners = await Promise.all([0, 0.5, 1].map(async (day) => brightness((await draw({}, [1, 1, 1, 1, 1], [], day, "turn-" + day)).corner)));
    expect(corners[1]).toBeGreaterThan(corners[0]!);
    expect(corners[2]).toBeGreaterThan(corners[1]!);
  });
});
