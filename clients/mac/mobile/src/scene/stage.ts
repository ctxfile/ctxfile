"worklet";
// All movement in the voice scene, ported from the Mac's VoiceStage.swift. It runs on the UI thread
// and holds no drawing code, so it can be tested on its own.
import type { AgentID, Phase } from "../../../shared/voice";

export type V3 = [number, number, number];
export type V4 = [number, number, number, number];

export interface Figure {
  /** 0 when the agent isn't installed, 1 when it is ready. */
  presence: number;
  working: boolean;
  lead: number;
}

/** What the scene should express right now. Figures follow the order of `cast`. */
export interface Mood {
  phase: Phase;
  figures: Figure[];
  /** False when another screen carries the sound, so there is nothing to measure here. */
  measured: boolean;
  still: boolean;
}

export const cast: readonly AgentID[] = ["chatgpt", "claude", "gemini", "grok", "muse"];
/** The light around each agent, taken from its icon's main color, in linear RGB. */
const glows: V3[] = [[0.2, 0.85, 0.6], [1, 0.24, 0.08], [0.06, 0.38, 1], [0.62, 0.74, 0.95], [0.05, 0.2, 1]];
/** An arch above the core, tall enough for a phone held upright. */
const seats: V3[] = [[-1.58, 0.9, 0.45], [-1.28, 2.26, -0.2], [0, 2.9, -0.6], [1.28, 2.26, -0.2], [1.58, 0.9, 0.45]];
const ember: V3 = [1, 0.42, 0.14];
export const SAMPLES = 96;

export interface Body {
  position: V3;
  presence: number;
  working: number;
  /** Jumps to 1 when work finishes, then fades. */
  flash: number;
  spin: number;
  busy: boolean;
}
export interface Beam {
  from: V3;
  to: V3;
  start: V3;
  end: V3;
  strength: number;
}
export interface Stage {
  time: number;
  /** 0 in the dark theme, 1 in the light one. It turns instead of jumping. */
  day: number;
  bodies: Body[];
  /** How strongly each phase shows, so changes blend: asleep, hearing, thinking, speaking. */
  phase: V4;
  /** Starts at 1, so the core gathers itself when the scene first appears. */
  connecting: number;
  you: number;
  voice: number;
  /** Recent loudness, newest first, as pairs of you and voice. */
  history: number[];
  sampled: number;
  turn: [number, number];
  pull: [number, number];
  /** Strength of the link to agent `to` from agent `from`, or from the core at row 5. */
  links: number[][];
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
export const glow = (index: number): V3 => glows[index] ?? [0.6, 0.6, 0.6];

export function createStage(day = 0): Stage {
  return {
    time: 0,
    day,
    bodies: seats.map((seat) => ({ position: [...seat], presence: 0, working: 0, flash: 0, spin: 0, busy: false })),
    phase: [1, 0, 0, 0],
    connecting: 1,
    you: 0,
    voice: 0,
    history: new Array<number>(SAMPLES * 2).fill(0),
    sampled: 0,
    turn: [0, 0],
    pull: [0, 0],
    links: Array.from({ length: seats.length + 1 }, () => new Array<number>(seats.length).fill(0)),
  };
}

const targets: Record<Phase, V4> = {
  idle: [1, 0, 0, 0],
  connecting: [0.5, 0, 0, 0],
  listening: [0, 0, 0, 0],
  hearing: [0, 1, 0, 0],
  thinking: [0, 0, 1, 0],
  speaking: [0, 0, 0, 1],
};

/** The next step of the way between night and day. */
export function daylight(now: number, goal: number, elapsed: number, still: boolean): number {
  // A scene that wasn't on screen has nothing to turn from.
  if (still || elapsed > 0.5 || Math.abs(goal - now) < 0.002) return goal;
  return now + (goal - now) * (1 - Math.exp(-elapsed * 7));
}

/** How far the person has pulled the scene since they touched it. It drifts back when that returns to nothing. */
export function drag(stage: Stage, x: number, y: number) {
  stage.pull = [clamp(x, -0.9, 0.9), clamp(y, -0.3, 0.45)];
}

export function advance(stage: Stage, elapsed: number, mood: Mood, sound: { you: number; voice: number }) {
  const step = clamp(elapsed, 0, 0.1);
  const ease = (value: number, target: number, rate: number) => target + (value - target) * Math.exp(-rate * step);
  // With reduced motion the scene still shows who is doing what, only without drift.
  stage.time += step * (mood.still ? 0.12 : 1);
  const { time } = stage;
  const rate = mood.phase === "thinking" ? 2.4 : 4.5;
  const target = targets[mood.phase];
  stage.phase = [
    ease(stage.phase[0], target[0], rate),
    ease(stage.phase[1], target[1], rate),
    ease(stage.phase[2], target[2], rate),
    ease(stage.phase[3], target[3], rate),
  ];
  stage.connecting = ease(stage.connecting, mood.phase === "connecting" ? 1 : 0, 2.5);

  const murmur = 0.45 + 0.35 * Math.sin(time * 9) * Math.sin(time * 5.3 + 1);
  const heard = mood.measured ? sound.you : mood.phase === "hearing" ? murmur : 0;
  const said = mood.measured ? sound.voice : mood.phase === "speaking" ? murmur : 0;
  const live = mood.phase !== "idle" && mood.phase !== "connecting";
  // Rise fast, fall slowly, the way a meter reads naturally.
  stage.you = ease(stage.you, live ? heard : 0, heard > stage.you ? 26 : 7);
  stage.voice = ease(stage.voice, said, said > stage.voice ? 26 : 7);
  stage.sampled += step;
  while (stage.sampled > 1 / 45) {
    stage.sampled -= 1 / 45;
    stage.history.length -= 2;
    stage.history.unshift(mood.phase === "speaking" ? 0 : stage.you, stage.voice);
  }

  const settle = 1 - Math.exp(-6 * step);
  stage.turn = [
    stage.turn[0] + (stage.pull[0] - stage.turn[0]) * settle,
    stage.turn[1] + (stage.pull[1] - stage.turn[1]) * settle,
  ];

  const follow = 1 - Math.exp(-2.2 * step);
  stage.bodies.forEach((body, index) => {
    const figure = mood.figures[index];
    const seat = seats[index];
    if (!figure || !seat) return;
    if (body.busy && !figure.working) body.flash = 1;
    body.busy = figure.working;
    body.flash = Math.max(0, body.flash - step * 0.7);
    body.presence = ease(body.presence, figure.presence, 3);
    body.working = ease(body.working, figure.working ? 1 : 0, 3);
    body.spin += step * (mood.still ? 0.05 : 0.25 + body.working * 1.5);
    const closer = figure.working ? 0.93 : 1;
    // Partners lean toward their lead.
    const lead = figure.working && figure.lead !== index ? seats[figure.lead] : undefined;
    for (let axis = 0; axis < 3; axis++) {
      let home = (seat[axis] ?? 0) * closer;
      if (lead) home += ((lead[axis] ?? 0) - home) * 0.06;
      if (axis === 1) home += Math.sin(time * 0.7 + index * 1.7) * 0.05;
      body.position[axis] = (body.position[axis] ?? 0) + (home - (body.position[axis] ?? 0)) * follow;
    }
  });

  stage.links.forEach((row, from) => {
    row.forEach((strength, to) => {
      const figure = mood.figures[to];
      const wanted = !!figure?.working && (figure.lead === to ? from === seats.length : from === figure.lead);
      const next = ease(strength, wanted ? 1 : 0, 3);
      row[to] = next < 0.005 && !wanted ? 0 : next;
    });
  });
}

export function beams(stage: Stage): Beam[] {
  const found: Beam[] = [];
  stage.links.forEach((row, from) => {
    row.forEach((strength, to) => {
      const end = stage.bodies[to];
      if (strength <= 0.01 || !end) return;
      const source = stage.bodies[from];
      found.push({
        from: source?.position ?? [0, 0, 0],
        to: end.position,
        start: source ? glow(from) : ember,
        end: glow(to),
        strength,
      });
    });
  });
  return found;
}
