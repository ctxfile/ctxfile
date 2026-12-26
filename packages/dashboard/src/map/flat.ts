// Draws the map on a plain canvas, for browsers and computers that can't use WebGPU. Everything is in the same
// place and moves the same way, with fewer grains and simpler light.
import { place, type Camera, type V3 } from "./camera";
import { cast, ICON, loadMarks, tint, type Painter } from "./look";
import { gathered, presence, TALL, type MapStage } from "./stage";

const COUNTS = { core: 1_300, project: 240, thread: 90, all: 4_500, dust: 90 };
const turn = Math.PI * 2;
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const smooth = (from: number, to: number, value: number) => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};
const chance = (seed: number) => {
  const wave = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return wave - Math.floor(wave);
};
/** Linear light to what a canvas expects. */
const css = (color: V3) => `rgb(${color.map((part) => Math.round(255 * (part <= 0.0031308 ? part * 12.92 : 1.055 * part ** (1 / 2.4) - 0.055))).join(" ")})`;

/** Light on a dark sky becomes ink on a light one: the same color, deep enough in tone to stand out. */
export function pigment(color: V3): V3 {
  const strong = Math.max(...color, 0.0001);
  const deeper = 1 + (3 * Math.min(...color)) / strong;
  const tone = color.map((part) => (part / strong) ** deeper);
  const [red = 0, green = 0, blue = 0] = tone;
  const less = Math.min(1, 0.4 / Math.max(0.2126 * red + 0.7152 * green + 0.0722 * blue, 0.0001));
  return [red * less, green * less, blue * less];
}

interface Grain {
  at: V3;
  size: number;
  light: number;
  inside: boolean;
}
/** Grains spread evenly over a ball, with some of them inside it. */
function ball(count: number, inner: number): Grain[] {
  return Array.from({ length: count }, (_, index) => {
    const y = 1 - (2 * (index + 0.5)) / count;
    const angle = index * 2.39996323;
    const flat = Math.sqrt(1 - y * y);
    const inside = index % inner === 0;
    const out = inside ? chance(index) ** 0.7 * 0.88 : 1 - 0.05 * chance(index);
    return { at: [Math.cos(angle) * flat * out, y * out, Math.sin(angle) * flat * out], size: chance(index + 0.3) ** 2, light: 0.45 + 0.9 * chance(index + 0.6), inside };
  });
}
/** A thin tilted ring, like the one around each project. */
const ring: Grain[] = Array.from({ length: 80 }, (_, index) => {
  const angle = turn * chance(index + 0.1);
  const out = 1.62 + 0.16 * (chance(index + 0.2) - 0.5);
  const [x, z] = [Math.cos(angle) * out, Math.sin(angle) * out];
  return { at: [x, z * 0.36 + x * 0.2, z * 0.93], size: chance(index + 0.4) ** 2, light: 0.6, inside: false };
});
const shapes = { core: ball(COUNTS.core, 4), project: ball(COUNTS.project, 3), thread: ball(COUNTS.thread, 3) };

/** Cuts an icon out of its picture, using the distance to its outline in the other half.
    On a light sky the white marks wear black, as their makers draw them there. */
export function cutOut(pixels: Uint8ClampedArray, day = false): Uint8ClampedArray<ArrayBuffer> {
  const result = new Uint8ClampedArray(ICON * ICON * 4);
  const pixel = 2.6 / ICON;
  for (let y = 0; y < ICON; y++) {
    for (let x = 0; x < ICON; x++) {
      const from = (y * ICON * 2 + x) * 4;
      const code = from + ICON * 4;
      const far = (((pixels[code] ?? 0) * 256 + (pixels[code + 1] ?? 0)) / 65535) * 4 - 2;
      const color = [pixels[from] ?? 0, pixels[from + 1] ?? 0, pixels[from + 2] ?? 0];
      const black = day ? smooth(178, 230, Math.min(...color)) : 0;
      result.set([...color.map((part) => part + (24 - part) * black), clamp(0.5 - far / pixel, 0, 1) * 255], (y * ICON + x) * 4);
    }
  }
  return result;
}

type Icon = HTMLCanvasElement | undefined;
function iconFor(picture: ImageBitmap, day: boolean): Icon {
  const canvas = document.createElement("canvas");
  canvas.width = ICON * 2;
  canvas.height = ICON;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  context.drawImage(picture, 0, 0);
  const cut = cutOut(context.getImageData(0, 0, ICON * 2, ICON).data, day);
  canvas.width = ICON;
  context.putImageData(new ImageData(cut, ICON, ICON), 0, 0);
  return canvas;
}

const SPRITE = 32;
const sprites = new Map<string, HTMLCanvasElement>();
/** A soft point of light. Copying a small picture is much faster than drawing a circle for every grain. */
function sprite(color: string): HTMLCanvasElement {
  const kept = sprites.get(color);
  if (kept) return kept;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SPRITE;
  const context = canvas.getContext("2d");
  if (context) {
    const shade = context.createRadialGradient(SPRITE / 2, SPRITE / 2, 0, SPRITE / 2, SPRITE / 2, SPRITE / 2);
    shade.addColorStop(0, color);
    shade.addColorStop(0.3, color.replace(")", " / 0.75)"));
    shade.addColorStop(1, color.replace(")", " / 0)"));
    context.fillStyle = shade;
    context.fillRect(0, 0, SPRITE, SPRITE);
  }
  sprites.set(color, canvas);
  return canvas;
}

/** One picture in the making. Pixels per unit are measured at the middle of the view. */
interface Sheet {
  context: CanvasRenderingContext2D;
  stage: MapStage;
  camera: Camera;
  width: number;
  height: number;
  unit: number;
  density: number;
  /** Light becomes ink halfway between night and day. It fades out before that and back in after it. */
  day: boolean;
  strength: number;
}
interface Spot {
  x: number;
  y: number;
  scale: number;
  ahead: boolean;
  /** Things further away than what is in view sink into the dusk. */
  depth: number;
}

function spot({ camera, width, height }: Sheet, at: V3): Spot {
  const { x, y, scale, ahead } = place(camera, at);
  return { x: x * width, y: y * height, scale, ahead, depth: (1 - smooth(0.75, 2.3, 1 / scale)) * 0.85 + 0.15 };
}
const placeOf = ({ stage }: Sheet, index: number): V3 => stage.places[index] ?? [0, 0, 0];
const lightOf = ({ stage }: Sheet, index: number) => stage.lights[index] ?? 0;
const inkOf = ({ day }: Sheet, color: V3) => css(day ? pigment(color) : color);
/** Light adds up. Ink covers. */
const layered = ({ day }: Sheet) => (day ? "source-over" : "lighter");

function glow({ context, day, strength }: Sheet, at: { x: number; y: number }, radius: number, color: string, shine: number) {
  // Around ink there is only a tint.
  const light = shine * strength * (day ? 0.3 : 1);
  if (radius <= 0 || light <= 0.004) return;
  const shade = context.createRadialGradient(at.x, at.y, 0, at.x, at.y, radius);
  shade.addColorStop(0, color);
  shade.addColorStop(0.35, color.replace(")", " / 0.32)"));
  shade.addColorStop(1, color.replace(")", " / 0)"));
  context.globalAlpha = Math.min(light, 1);
  context.fillStyle = shade;
  context.fillRect(at.x - radius, at.y - radius, radius * 2, radius * 2);
}

const horizon = [
  { stop: 0, night: [12, 26, 44], noon: [222, 230, 240] },
  { stop: 0.55, night: [16, 26, 43], noon: [231, 235, 240] },
  { stop: 1, night: [26, 20, 32], noon: [206, 217, 228] },
];
const motes = { night: ["rgb(255 190 110)", "rgb(120 180 255)"], day: ["rgb(196 98 32)", "rgb(48 104 190)"] };

function backdrop(sheet: Sheet) {
  const { context, width, height, stage, density, day, strength } = sheet;
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  const sky = context.createLinearGradient(0, 0, 0, height);
  for (const { stop, night, noon } of horizon) sky.addColorStop(stop, `rgb(${night.map((part, index) => Math.round(part + ((noon[index] ?? part) - part) * stage.day)).join(" ")})`);
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = layered(sheet);
  for (let index = 0; index < COUNTS.dust; index++) {
    const [a, b, c] = [chance(index + 7.1), chance(index + 7.4), chance(index + 7.8)];
    const at = spot(sheet, [a * 12 - 6 + Math.sin(stage.time * 0.11 + b * 30) * 0.3, b * 9.5 - 1.5, c * 14 - 10]);
    if (!at.ahead) continue;
    context.globalAlpha = strength * 0.22 * (0.5 + 0.5 * Math.sin(stage.time * (0.4 + b) + a * 60));
    context.fillStyle = motes[day ? "day" : "night"][c < 0.5 ? 0 : 1] ?? "";
    const size = (1 + a) * density;
    context.fillRect(at.x, at.y, size, size);
  }
}

interface Cloud {
  at: V3;
  size: number;
  grains: readonly Grain[];
  color: V3;
  heart: V3;
  light: number;
  spin: number;
  /** Every how many grains are drawn. */
  skip?: number;
}
function cloud(sheet: Sheet, { at, size, grains, color, heart, light: shine, spin, skip = 1 }: Cloud) {
  const { context, camera, unit, density } = sheet;
  const middle = spot(sheet, at);
  const radius = size * unit * middle.scale;
  if (!middle.ahead || shine <= 0.01 || middle.x < -radius * 2 || middle.x > sheet.width + radius * 2) return;
  const [cos, sin] = [Math.cos(spin), Math.sin(spin)];
  const { right, up, forward } = camera;
  const strong = shine * middle.depth * Math.sqrt(skip) * sheet.strength;
  for (const inside of [true, false]) {
    const light = sprite(inkOf(sheet, inside ? heart : color));
    for (let index = 0; index < grains.length; index += skip) {
      const grain = grains[index];
      if (!grain || grain.inside !== inside) continue;
      const [gx, y, gz] = grain.at;
      const [x, z] = [gx * cos - gz * sin, gx * sin + gz * cos];
      const facing = -(x * forward[0] + y * forward[1] + z * forward[2]);
      const rim = inside ? 0.9 : 0.35 + 0.5 * smooth(-0.8, 0.5, facing) + 0.7 * (1 - Math.min(Math.abs(facing), 1)) ** 3;
      context.globalAlpha = clamp(0.8 * rim * grain.light * strong, 0, 1);
      const dot = Math.max((1.9 + 3.2 * grain.size) * density * clamp(radius / (40 * density), 0.6, 1.5), 1.5);
      const across = x * right[0] + y * right[1] + z * right[2];
      const upward = x * up[0] + y * up[1] + z * up[2];
      context.drawImage(light, middle.x + across * radius - dot / 2, middle.y - upward * radius - dot / 2, dot, dot);
    }
  }
}

function core(sheet: Sheet) {
  const { context, stage, unit, day, strength } = sheet;
  const middle = spot(sheet, [0, 0, 0]);
  if (!middle.ahead) return;
  const dim = 1 - 0.5 * Math.min(lightOf(sheet, 0), 1);
  const apart = 1 - gathered(stage);
  const size = unit * middle.scale;
  glow(sheet, middle, size * 2.6, "rgb(255 110 45)", 0.5 * (1.1 - dim) * (1 - apart * 0.5));
  cloud(sheet, { at: [0, 0, 0], size: 0.86 * (1 + apart * 0.9), grains: shapes.core, color: [1, 0.3, 0.07], heart: [1, 0.62, 0.3], light: 1.25 - 0.6 * dim, spin: stage.time * 0.12 + apart * 1.4 });
  // The ctxfile logo: a page with its corner turned down.
  const scale = 0.44 * size;
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = Math.min((1 - apart) * (1.25 - 0.5 * dim), 1) * strength;
  context.strokeStyle = context.fillStyle = day ? "rgb(222 88 28)" : "rgb(255 196 128)";
  context.lineWidth = 0.236 * scale;
  context.lineJoin = context.lineCap = "round";
  const line = (points: [number, number][]) => points.forEach(([x, y], index) => context[index ? "lineTo" : "moveTo"](middle.x + x * scale, middle.y - y * scale));
  context.beginPath();
  line([[-0.618, 0.882], [0.206, 0.882], [0.618, 0.471], [0.618, -0.882], [-0.618, -0.882]]);
  context.closePath();
  line([[0.206, 0.882], [0.206, 0.471], [0.618, 0.471]]);
  context.stroke();
  context.beginPath();
  context.arc(middle.x - 0.029 * scale, middle.y + 0.235 * scale, 0.247 * scale, 0, turn);
  context.fill();
  context.globalCompositeOperation = layered(sheet);
}

function links(sheet: Sheet) {
  const { context, stage, density, strength } = sheet;
  for (const { from, to, light, flow } of stage.links) {
    const [start, end] = [stage.map.points[from], stage.map.points[to]];
    if (light <= 0.004 || !start || !end) continue;
    const [a, b] = [placeOf(sheet, from), placeOf(sheet, to)];
    const middle: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const lift: V3 = [middle[0] + 0.01, middle[1] * 0.4 + 0.35, middle[2]];
    const bend = (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 0.16) / Math.hypot(...lift);
    const [first, turnAt, last] = [spot(sheet, a), spot(sheet, [middle[0] + lift[0] * bend, middle[1] + lift[1] * bend, middle[2] + lift[2] * bend]), spot(sheet, b)];
    if (!first.ahead || !turnAt.ahead || !last.ahead) continue;
    const shade = context.createLinearGradient(first.x, first.y, last.x, last.y);
    shade.addColorStop(0, inkOf(sheet, tint(start)));
    shade.addColorStop(1, inkOf(sheet, tint(end)));
    context.strokeStyle = context.fillStyle = shade;
    context.globalAlpha = Math.min(light * 0.6 * turnAt.depth, 1) * strength;
    context.lineWidth = (0.9 + 0.7 * flow) * density;
    context.beginPath();
    context.moveTo(first.x, first.y);
    context.quadraticCurveTo(turnAt.x, turnAt.y, last.x, last.y);
    context.stroke();
    if (flow <= 0.02) continue;
    for (let dot = 0; dot < 7; dot++) {
      const u = (chance(dot + from * 3 + to) + stage.time * (0.1 + 0.1 * chance(dot + 0.5))) % 1;
      const [p, q, r] = [(1 - u) ** 2, 2 * u * (1 - u), u * u];
      context.globalAlpha = strength * flow * smooth(0, 0.15, u) * (1 - smooth(0.85, 1, u));
      context.beginPath();
      context.arc(p * first.x + q * turnAt.x + r * last.x, p * first.y + q * turnAt.y + r * last.y, 1.5 * density, 0, turn);
      context.fill();
    }
  }
}

function bodies(sheet: Sheet) {
  const { stage } = sheet;
  const { points } = stage.map;
  const { projects, balls } = stage.groups;
  const skip = Math.max(1, Math.ceil((projects.length * COUNTS.project + balls.length * COUNTS.thread) / COUNTS.all));
  for (const index of [...projects, ...balls]) {
    const point = points[index];
    if (!point) continue;
    const [at, light, color] = [placeOf(sheet, index), lightOf(sheet, index), tint(point)];
    if (light <= 0.01) continue;
    const project = point.kind === "project";
    const middle = spot(sheet, at);
    if (middle.ahead) glow(sheet, middle, point.size * sheet.unit * middle.scale * 2, inkOf(sheet, color), 0.32 * light * middle.depth);
    const same = { at, size: point.size, color, heart: [1, 0.86, 0.66] as V3, light: light * (project ? 1 : 0.9), spin: stage.time * 0.16 + index, skip };
    cloud(sheet, { ...same, grains: project ? shapes.project : shapes.thread });
    if (project) cloud(sheet, { ...same, grains: ring, skip: 1, light: light * 0.7 });
  }
}

/** Each kind has its own shape, so color is never the only difference. */
function signs(sheet: Sheet) {
  const { context, stage, unit, density, strength } = sheet;
  for (const index of stage.groups.signs) {
    const point = stage.map.points[index];
    const middle = spot(sheet, placeOf(sheet, index));
    const light = lightOf(sheet, index) * middle.depth;
    if (!point || !middle.ahead || light <= 0.01) continue;
    const size = Math.max(point.size * unit * middle.scale, 1.6 * density);
    const color = inkOf(sheet, tint(point));
    glow(sheet, middle, size * 2.4, color, 0.4 * light);
    context.globalAlpha = Math.min(light, 1) * strength;
    context.fillStyle = context.strokeStyle = color;
    context.beginPath();
    if (point.kind === "decision") {
      const corners: [number, number][] = [[-0.62, 0.18], [-0.34, 0.8], [0.34, 0.8], [0.62, 0.18], [0, -0.95]];
      corners.forEach(([x, y], corner) => context[corner ? "lineTo" : "moveTo"](middle.x + x * size * 1.3, middle.y - y * size));
      context.closePath();
      context.fill();
    } else if (point.kind === "fact") {
      const flare = size * (1.35 + 0.15 * Math.sin(stage.time * 1.3 + index * 2.4));
      for (let corner = 0; corner < 8; corner++) {
        const out = corner % 2 ? size * 0.3 : flare;
        const angle = (corner * Math.PI) / 4;
        context[corner ? "lineTo" : "moveTo"](middle.x + Math.cos(angle) * out, middle.y + Math.sin(angle) * out);
      }
      context.closePath();
      context.fill();
    } else {
      const from = stage.time * -0.6 + index;
      context.lineWidth = size * 0.26;
      context.arc(middle.x, middle.y, size * 0.92, from, from + turn * 0.74);
      context.stroke();
    }
    if (point.waiting) ripple(sheet, middle, size, (stage.time * 0.45 + index * 0.37) % 1, light);
  }
}

/** Waiting for the person: it keeps asking. */
function ripple({ context, density, day, strength }: Sheet, { x, y }: Spot, size: number, wave: number, light: number) {
  context.globalAlpha = Math.min(light, 1) * (1 - wave) * strength;
  context.strokeStyle = day ? "rgb(214 76 20)" : "rgb(255 130 60)";
  context.lineWidth = 1.4 * density;
  context.beginPath();
  context.arc(x, y, size * (1.1 + wave * 1.8), 0, turn);
  context.stroke();
}

function marks(sheet: Sheet, icons: Record<"night" | "day", Icon[]>) {
  const { context, stage, unit, day, strength } = sheet;
  const all = stage.groups.marks.map((index) => ({ index, middle: spot(sheet, placeOf(sheet, index)) }));
  // The nearest goes on last.
  for (const { index, middle } of all.sort((a, b) => a.middle.scale - b.middle.scale)) {
    const point = stage.map.points[index];
    const place = point?.agent ? cast.indexOf(point.agent) : -1;
    const icon = icons[day ? "day" : "night"][place];
    const light = Math.min(lightOf(sheet, index), 1);
    if (!point || !icon || !middle.ahead || light <= 0.01) continue;
    const size = point.size * unit * middle.scale * presence(stage, index);
    glow(sheet, middle, size * 2.2, inkOf(sheet, tint(point)), 0.28 * light);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = (0.35 + 0.65 * light) * strength;
    // It sways like a solid object would.
    const sway = Math.cos(Math.sin((stage.time * 0.4 + index) * 0.8 + index) * 0.45);
    const across = size * 1.3 * sway;
    context.drawImage(icon, middle.x - across, middle.y - size * 1.3, across * 2, size * 2.6);
    context.globalCompositeOperation = layered(sheet);
  }
}

function choice(sheet: Sheet) {
  const { context, stage, unit, density, day, strength } = sheet;
  const point = stage.map.points[stage.chosen ?? -1];
  if (!point || stage.chosen === undefined) return;
  const middle = spot(sheet, placeOf(sheet, stage.chosen));
  if (!middle.ahead) return;
  const size = (point.size * (point.kind === "project" ? 2.1 : 1.6) * (1.9 - 0.9 * stage.ring) + 0.02) * unit * middle.scale;
  context.globalAlpha = stage.ring * 0.75 * strength;
  context.strokeStyle = day ? "rgb(98 74 56)" : "rgb(255 236 214)";
  context.lineWidth = 1.4 * density;
  for (let part = 0; part < 3; part++) {
    const from = (part * turn) / 3 - stage.time * 0.19;
    context.beginPath();
    context.arc(middle.x, middle.y, size, from, from + turn * 0.29);
    context.stroke();
  }
}

export async function flatPainter(canvas: HTMLCanvasElement): Promise<Painter | undefined> {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return undefined;
  // The map also works without the pictures: names still say who is who.
  const pictures = await loadMarks().catch((error: unknown) => {
    console.error("The agent icons could not be loaded", error);
    return [];
  });
  const icons = { night: pictures.map((picture) => iconFor(picture, false)), day: pictures.map((picture) => iconFor(picture, true)) };
  return {
    limit: 4_096,
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
    },
    paint(stage, camera, density) {
      const { width, height } = canvas;
      const turned = { day: stage.day >= 0.5, strength: Math.abs(1 - 2 * stage.day) };
      const sheet: Sheet = { context, stage, camera, width, height, density, unit: height / (2 * TALL) / camera.distance, ...turned };
      backdrop(sheet);
      links(sheet);
      core(sheet);
      bodies(sheet);
      signs(sheet);
      choice(sheet);
      marks(sheet, icons);
    },
    close: () => undefined,
  };
}
