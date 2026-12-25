import { createCamera, place } from "../src/scene/camera";
import { advance, beams, createStage, daylight, drag, SAMPLES, type Mood, type Stage, type V3 } from "../src/scene/stage";

const silence = { you: 0, voice: 0 };
function mood(change: Partial<Mood> = {}, working: Record<number, number> = {}): Mood {
  const figures = [0, 1, 2, 3, 4].map((index) => ({ presence: 1, working: index in working, lead: working[index] ?? index }));
  return { phase: "listening", figures, measured: true, still: false, ...change };
}
function run(stage: Stage, seconds: number, feeling: Mood, sound = silence) {
  for (let count = 0; count < seconds * 60; count++) advance(stage, 1 / 60, feeling, sound);
}

describe("movement", () => {
  it("gathers the core and wakes the agents", () => {
    const stage = createStage();
    expect(stage).toMatchObject({ connecting: 1, phase: [1, 0, 0, 0] });
    run(stage, 4, mood());
    expect(stage.connecting).toBeLessThan(0.01);
    expect(stage.phase[0]).toBeLessThan(0.01);
    expect(stage.bodies.every(({ presence }) => presence > 0.99)).toBe(true);
    run(stage, 4, mood({ phase: "connecting" }));
    expect(stage.connecting).toBeGreaterThan(0.99);
  });
  it.each([["hearing", 1], ["thinking", 2], ["speaking", 3]] as const)("blends into %s", (phase, index) => {
    const stage = createStage();
    run(stage, 4, mood({ phase }));
    expect(stage.phase[index]).toBeGreaterThan(0.98);
  });
  it("follows measured sound, and imitates it when another screen has the microphone", () => {
    const stage = createStage();
    run(stage, 1, mood({ phase: "hearing" }), { you: 0.8, voice: 0 });
    expect(stage.you).toBeCloseTo(0.8, 1);
    expect(stage.history).toHaveLength(SAMPLES * 2);
    expect(stage.history[0]).toBeGreaterThan(0.7);
    const other = createStage();
    run(other, 1, mood({ phase: "speaking", measured: false }), { you: 0, voice: 0 });
    expect(other.voice).toBeGreaterThan(0.1);
    // A microphone that is still open must not move the scene when nobody is meant to be talking.
    const idle = createStage();
    run(idle, 1, mood({ phase: "idle" }), { you: 0.8, voice: 0 });
    expect(idle.you).toBeLessThan(0.01);
  });
  it("draws streams from the core to a lead and from a lead to its partners", () => {
    const stage = createStage();
    run(stage, 3, mood({ phase: "thinking" }, { 3: 3, 0: 3 }));
    const lines = beams(stage);
    expect(lines).toHaveLength(2);
    const grok = stage.bodies[3]?.position;
    expect(lines.some(({ from, to }) => from === grok && to === stage.bodies[0]?.position)).toBe(true);
    expect(lines.some(({ from, to }) => from.every((value) => value === 0) && to === grok)).toBe(true);
    run(stage, 4, mood());
    expect(beams(stage)).toHaveLength(0);
  });
  it("flashes once when work finishes", () => {
    const stage = createStage();
    run(stage, 1, mood({}, { 1: 1 }));
    expect(stage.bodies[1]?.flash).toBe(0);
    advance(stage, 1 / 60, mood(), silence);
    expect(stage.bodies[1]?.flash).toBeGreaterThan(0.9);
    run(stage, 3, mood());
    expect(stage.bodies[1]?.flash).toBe(0);
  });
  it("turns with a finger, within limits, and drifts back", () => {
    const stage = createStage();
    drag(stage, 5, -5);
    run(stage, 2, mood());
    expect(stage.turn[0]).toBeCloseTo(0.9, 2);
    expect(stage.turn[1]).toBeCloseTo(-0.3, 2);
    drag(stage, 0, 0);
    run(stage, 2, mood());
    expect(Math.abs(stage.turn[0])).toBeLessThan(0.01);
  });
  it("almost stands still with reduced motion, and survives a long pause", () => {
    const stage = createStage();
    run(stage, 1, mood({ still: true }));
    expect(stage.time).toBeCloseTo(0.12, 2);
    advance(stage, 60, mood(), silence);
    expect(stage.time).toBeLessThan(0.3);
  });
});

describe("camera", () => {
  const phone = 393 / 852;
  /** The same sum the shaders do with the matrix. */
  function project(matrix: ArrayLike<number>, [x, y, z]: V3) {
    const row = (index: number) => (matrix[index] ?? 0) * x + (matrix[index + 4] ?? 0) * y + (matrix[index + 8] ?? 0) * z + (matrix[index + 12] ?? 0);
    return { x: row(0) / row(3) / 2 + 0.5, y: 0.5 - row(1) / row(3) / 2 };
  }
  it("puts labels where the shaders draw the agents", () => {
    for (const turn of [[0, 0], [0.7, 0.3], [-0.9, -0.3]] as [number, number][]) {
      const camera = createCamera(turn, 3, phone);
      for (const point of [[0, 0, 0], [1.6, 1.02, 0.45], [-1.26, 2.24, -0.2]] as V3[]) {
        const drawn = project(camera.projection, point);
        const label = place(camera, point);
        expect(label.x).toBeCloseTo(drawn.x, 4);
        expect(label.y).toBeCloseTo(drawn.y, 4);
      }
    }
  });
  it.each([[393 / 852], [430 / 932], [375 / 667], [360 / 800], [820 / 1180]])("keeps every agent on a screen of shape %f", (aspect) => {
    const stage = createStage();
    for (let time = 0; time < 40; time += 1) {
      const camera = createCamera([0, 0], time, aspect);
      for (const { position } of stage.bodies) {
        const at = place(camera, position);
        expect(at.x).toBeGreaterThan(0.06);
        expect(at.x).toBeLessThan(0.94);
        expect(at.y).toBeGreaterThan(0.08);
        expect(at.y).toBeLessThan(0.6);
      }
    }
  });
});

describe("daylight", () => {
  it("turns smoothly, and ends where it was going", () => {
    let day = 0;
    const steps = Array.from({ length: 120 }, () => (day = daylight(day, 1, 1 / 60, false)));
    expect(steps[0]).toBeLessThan(0.2);
    expect(steps.every((step, at) => step >= (steps[at - 1] ?? 0))).toBe(true);
    expect(day).toBe(1);
  });
  it("is there at once with reduced motion, and when the scene was out of sight", () => {
    expect(daylight(1, 0, 1 / 60, true)).toBe(0);
    expect(daylight(0, 1, 2, false)).toBe(1);
  });
});
