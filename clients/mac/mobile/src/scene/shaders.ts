// The voice scene's shaders, ported from the Mac's VoiceShaders.swift. Both draw the same objects with
// the same light, so a change to the look belongs in both files.

export const common = /* wgsl */ `
struct Body {
  place: vec4f,   // xyz, size
  tint: vec4f,    // rgb, presence
  life: vec4f,    // working, flash, spin, form
}
struct Beam {
  start: vec4f,   // xyz, strength
  end: vec4f,
  first: vec4f,
  last: vec4f,
}
struct Scene {
  projection: mat4x4f,
  eye: vec4f,      // xyz, time
  right: vec4f,    // xyz, half width of the view at distance 1
  up: vec4f,       // xyz, half height of the view at distance 1
  ahead: vec4f,    // xyz, pixels per unit at distance 1
  phase: vec4f,    // asleep, hearing, thinking, speaking
  sound: vec4f,    // you, voice, connecting, lift
  counts: vec4f,   // core grains, grains per agent, pixels across, unused
  bodies: array<Body, 5>,
  history: array<vec4f, 48>,
  beams: array<Beam, 12>,
  view: vec4f,     // on the map, how far away the thing in view is, and the width of a line. Both zero for the voice scene.
                   // Then how much it is day: 0 in the dark theme, 1 in the light one.
  groups: vec4f,   // on the map, grains per project, grains per thread, the first thread, grains per link
}
@group(0) @binding(0) var<uniform> s: Scene;

const TAU = 6.2831853;
const WATER = -1.42;
const SAMPLES = 96;
const THICK = 0.17;   // Half the depth of an icon whose longest side is 2
const BEVEL = 0.045;
const REACH = 1.3;
const LOGO = 0.50;    // Half the height of the logo inside the core
const EMBER = vec3f(1.0, 0.20, 0.035);
const GOLD = vec3f(1.0, 0.50, 0.15);
const FROST = vec3f(0.10, 0.48, 1.0);

fn saturate1(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
fn chance(seed: u32) -> f32 {
  var n = seed * 747796405u + 2891336453u;
  n = ((n >> ((n >> 28u) + 4u)) ^ n) * 277803737u;
  return f32((n >> 22u) ^ n) / 4294967295.0;
}
fn scatter(i: u32) -> vec3f { return vec3f(chance(i * 3u), chance(i * 3u + 1u), chance(i * 3u + 2u)); }
fn direction(i: f32, count: f32) -> vec3f {
  let y = 1.0 - 2.0 * (i + 0.5) / count;
  let a = i * 2.39996323;
  let r = sqrt(max(1.0 - y * y, 0.0));
  return vec3f(cos(a) * r, y, sin(a) * r);
}
fn spin(p: vec2f, a: f32) -> vec2f { return vec2f(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a)); }
fn spin_xz(p: vec3f, a: f32) -> vec3f { let q = spin(p.xz, a); return vec3f(q.x, p.y, q.y); }
fn spin_yz(p: vec3f, a: f32) -> vec3f { let q = spin(p.yz, a); return vec3f(p.x, q.x, q.y); }

// Gradient noise, about -1 to 1.
fn corner(p: vec3f) -> vec3f {
  let q = vec3f(dot(p, vec3f(127.1, 311.7, 74.7)), dot(p, vec3f(269.5, 183.3, 246.1)), dot(p, vec3f(113.5, 271.9, 124.6)));
  return fract(sin(q) * 43758.5453) * 2.0 - 1.0;
}
fn noise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var low: vec4f;
  var high: vec4f;
  for (var n = 0; n < 4; n++) {
    let o = vec3f(f32(n & 1), f32(n >> 1u), 0.0);
    low[n] = dot(corner(i + o), f - o);
    let q = o + vec3f(0.0, 0.0, 1.0);
    high[n] = dot(corner(i + q), f - q);
  }
  let v = mix(low, high, u.z);
  return mix(mix(v.x, v.y, u.x), mix(v.z, v.w, u.x), u.y) * 1.6;
}
fn heard_at(sample: i32) -> vec2f {
  let pair = s.history[sample / 2];
  return select(pair.xy, pair.zw, (sample & 1) == 1);
}
// The core draws in as it falls asleep, and the logo inside it follows.
fn logo_size() -> f32 { return LOGO * mix(1.0, 0.80, s.phase.x); }
fn loudness() -> f32 { return s.phase.y * s.sound.x + s.phase.w * s.sound.y; }

fn dusk(d: vec3f, day: f32) -> vec3f {
  let y = d.y;
  let low = mix(vec3f(0.066, 0.022, 0.042), vec3f(0.012, 0.026, 0.062), smoothstep(-0.03, 0.20, y));
  let night = mix(low, vec3f(0.004, 0.011, 0.030), smoothstep(0.14, 0.55, y));
  let noon = mix(vec3f(0.93, 0.835, 0.77), vec3f(0.86, 0.88, 0.915), smoothstep(-0.03, 0.22, y));
  return mix(night, mix(noon, vec3f(0.77, 0.845, 0.935), smoothstep(0.16, 0.65, y)), day);
}
// At night everything drawn adds light. By day the same light turns into pigment that covers the page,
// deep enough in tone to stand out from it.
fn paint(light: vec3f) -> vec4f {
  let day = s.view.z;
  let strong = max(light.r, max(light.g, light.b));
  var tone = clamp(light / max(strong, 0.0001), vec3f(0.0), vec3f(1.0));
  tone = pow(tone, vec3f(1.0 + 3.0 * min(tone.r, min(tone.g, tone.b))));
  tone *= min(1.0, 0.40 / max(dot(tone, vec3f(0.2126, 0.7152, 0.0722)), 0.0001));
  let cover = 1.0 - exp(-strong * 7.0);
  return vec4f(mix(light, tone * cover, day), cover * day);
}

// People walk all the way around the map, so there everything with a front turns to face them.
fn facing_eye(place: vec3f) -> f32 {
  let to = s.eye.xz - place.xz;
  return select(0.0, atan2(to.x, to.y), s.view.x > 0.0);
}
// How an agent is turned right now. It sways so its icon stays readable, and spins once when it finishes.
fn pose(body: Body) -> vec2f {
  let flash = body.life.y;
  return vec2f(sin(body.life.z * 0.8 + body.life.w * 1.3) * 0.45 + flash * flash * TAU - facing_eye(body.place.xyz), 0.16 * sin(body.life.z * 0.5 + body.life.w));
}
fn to_world(p: vec3f, turn: vec2f) -> vec3f { return spin_xz(spin_yz(p, turn.y), turn.x); }
fn to_mark(p: vec3f, turn: vec2f) -> vec3f { return spin_yz(spin_xz(p, -turn.x), -turn.y); }

struct Screen {
  @builtin(position) position: vec4f,
  @location(0) at: vec2f,
}
@vertex fn cover(@builtin(vertex_index) v: u32) -> Screen {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  return Screen(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}
`;

/** Everything behind the grains: dusk, haze and dark water that moves with the sound. */
export const backdrop = /* wgsl */ `${common}
fn halo(origin: vec3f, d: vec3f, center: vec3f, size: f32) -> f32 {
  let to = center - origin;
  let along = max(dot(to, d), 0.0);
  let gap = length(to - d * along) / size;
  return 1.0 / (1.0 + gap * gap * 2.2);
}
fn glows(origin: vec3f, d: vec3f) -> vec3f {
  let tone = mix(mix(EMBER, GOLD, 0.35), FROST, s.phase.y * 0.8);
  let near = halo(origin, d, vec3f(0.0), 1.15);
  var color = tone * near * near * mix(0.20 + 0.30 * loudness(), 0.06, s.phase.x);
  for (var n = 0; n < 5; n++) {
    let b = s.bodies[n];
    let g = halo(origin, d, b.place.xyz, b.place.w * 1.3);
    color += b.tint.rgb * g * g * (0.05 + 0.15 * b.life.x + 0.4 * b.life.y) * b.tint.w;
  }
  return color;
}
// A glow adds to the dark. By day it tints what it falls on.
fn lit(base: vec3f, glow: vec3f, day: f32) -> vec3f {
  let strong = max(glow.r, max(glow.g, glow.b));
  let tint = mix(vec3f(1.0), glow / max(strong, 0.0001), (1.0 - exp(-strong * 2.6)) * 0.72);
  return mix(base + glow, base * tint, day);
}
@fragment fn backdrop(in: Screen) -> @location(0) vec4f {
  let ndc = vec2f(in.at.x * 2.0 - 1.0, 1.0 - in.at.y * 2.0 - s.sound.w);
  let eye = s.eye.xyz;
  let t = s.eye.w;
  let day = s.view.z;
  let d = normalize(s.ahead.xyz + s.right.xyz * ndc.x * s.right.w + s.up.xyz * ndc.y * s.up.w);
  let haze = noise(vec3f(d.xy * 2.6, t * 0.03)) + 0.5 * noise(vec3f(d.xy * 6.0 + 4.0, t * 0.04));
  // The map looks down from higher up, where the band of dusk along the horizon would fill the sky.
  let sky = select(d, vec3f(d.x, abs(d.y) * 2.4 + 0.05, d.z), s.view.x > 0.0);
  var color = lit(dusk(sky, day) * (1.0 + mix(0.28, 0.022, day) * haze), glows(eye, d), day);
  if (d.y < -0.001) {
    let reach = (WATER - eye.y) / d.y;
    let hit = eye + d * reach;
    let r = length(hit.xz);
    let out = hit.xz / max(r, 0.001);
    // Sound leaves the core and crosses the water, so older sound is further out.
    let place = clamp((r - 0.4) * 9.0, 0.0, f32(SAMPLES - 2));
    let now = mix(heard_at(i32(place)), heard_at(i32(place) + 1), fract(place));
    let wave = max(now.x, now.y) * smoothstep(0.2, 1.2, r) / (1.0 + r * 0.25);
    let slope = wave * 0.34 * cos(r * 8.5 - t * 9.0) + 0.012 * cos(r * 5.0 - t * 1.6);
    let chop = vec2f(noise(vec3f(hit.xz * 1.7, t * 0.5)), noise(vec3f(hit.zx * 1.7 + 9.0, t * 0.5))) * 0.045;
    let normal = normalize(vec3f(-out.x * slope + chop.x, 1.0, -out.y * slope + chop.y));
    var bounce = reflect(d, normal);
    bounce.y = abs(bounce.y);
    let shine = 0.30 + 0.70 * pow(1.0 - saturate1(dot(-d, normal)), 3.0);
    let dark = vec3f(0.002, 0.007, 0.018) + dusk(bounce, 0.0) * 0.8 * shine;
    let bright = mix(vec3f(0.40, 0.52, 0.64), dusk(bounce, 1.0), 0.35 + 0.65 * shine);
    let water = lit(mix(dark, bright, day), glows(hit, bounce) * 2.6 * shine, day);
    color = mix(color, water, 1.0 - smoothstep(14.0, 40.0, reach));
  }
  return vec4f(color, 1.0);
}
`;

/** Every point of light. WebGPU has no sized points, so each grain is a small square facing the viewer. */
export const dots = /* wgsl */ `
struct Dot {
  @builtin(position) position: vec4f,
  @location(0) at: vec2f,
  @location(1) color: vec3f,
}
fn put(p: vec3f, size: f32, color: vec3f, v: u32) -> Dot {
  var center = s.projection * vec4f(p, 1.0);
  let pixels = size * s.ahead.w / max(center.w, 0.1);
  let shown = clamp(pixels, 1.5, 60.0);
  let at = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let across = s.counts.z;
  let tall = across * s.up.w / s.right.w;
  center.x += at.x * shown / across * center.w;
  center.y += at.y * shown / tall * center.w;
  // Grains smaller than a pixel fade instead of flickering.
  return Dot(center, at, color * min(1.0, pixels * pixels / 2.2));
}
@fragment fn grain(in: Dot) -> @location(0) vec4f {
  let d = saturate1(1.0 - length(in.at));
  return paint(in.color * d * d * 1.8);
}
`;

/** The core, the agents and everything that moves between them. */
export const grains = /* wgsl */ `${common}${dots}
@group(0) @binding(1) var<storage, read> points: array<vec2f>;

// The core. One body of grains that reshapes itself with the conversation.
@vertex fn core(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Dot {
  let t = s.eye.w;
  let asleep = s.phase.x;
  let hearing = s.phase.y;
  let thinking = s.phase.z;
  let speaking = s.phase.w;
  let h = scatter(i);
  let d = direction(f32(i), s.counts.x);
  let swell = noise(d * 1.5 + vec3f(0.0, t * 0.24, 0.0));
  let fine = noise(d * 4.5 - vec3f(t * 0.5, 0.0, 0.0));

  var r = 1.0 + 0.07 * swell + 0.025 * fine;
  // Your voice arrives as rings that close in from both poles.
  r += hearing * (0.02 + s.sound.x * 0.17) * sin(abs(d.y) * 21.0 + t * 11.0) * (1.0 - 0.5 * abs(d.y));
  // Its own voice pushes ridges out.
  let ridge = max(0.0, noise(d * 2.4 + vec3f(t * 1.1, -t * 0.7, t * 0.4)));
  r += speaking * s.sound.y * (1.15 * ridge * ridge + 0.12 * fine);
  r = mix(r, 0.80 + 0.04 * swell, asleep);
  let inside = i % 4u == 0u;
  var p = d * r * select(1.0 - 0.05 * h.x * h.x, pow(h.x, 0.8) * 0.92, inside);

  // Thinking unspools the sphere into three braided strands around a ring.
  let loose = smoothstep(h.y * 0.5, h.y * 0.5 + 0.5, thinking);
  let a = TAU * h.x + t * 0.8;
  let strand = floor(h.z * 3.0) / 3.0 * TAU + a * 2.0 - t * 1.4;
  let off = (scatter(i + 90000u) - 0.5) * (0.10 + 0.08 * h.y);
  // Tighter than on the Mac, so it stays between the names on either side of a phone.
  let width = 0.24;
  let ring = vec3f((0.92 + width * cos(strand)) * cos(a), width * sin(strand), (0.92 + width * cos(strand)) * sin(a)) + off;
  p = mix(p, spin_yz(ring, 0.42 + 0.12 * sin(t * 0.5)), loose);

  // While connecting, the grains are still finding each other.
  let far = s.sound.z * (0.25 + 1.5 * h.y * h.y);
  p *= 1.0 + far;
  p = spin_xz(p, t * 0.12 + far * 1.4);

  var color = mix(EMBER, GOLD, smoothstep(-0.7, 0.8, swell + p.y * 0.55 + loose * 0.6));
  color = mix(color, FROST, hearing * (0.55 + 0.4 * smoothstep(-0.2, 0.3, r - 1.0)));
  color = mix(color, vec3f(1.0, 0.80, 0.50), speaking * saturate1((r - 1.12) * 2.2));
  let view = normalize(s.eye.xyz - p);
  let facing = dot(normalize(p + vec3f(0.0, 0.0001, 0.0)), view);
  let rim = 0.45 + 0.55 * smoothstep(-0.8, 0.5, facing) + 1.5 * pow(max(1.0 - abs(facing), 0.0), 3.0);
  // White-hot toward the middle, deep ember at the edge.
  let depth = length(p);
  color = select(color, mix(vec3f(1.0, 0.80, 0.52), EMBER, smoothstep(0.0, 0.75, depth)), inside);
  var light = select(0.27 * mix(1.0, rim, 1.0 - loose), 0.46 * (1.0 - 0.75 * smoothstep(0.1, 0.9, depth)), inside) * (0.5 + 0.9 * h.z);
  light = mix(light, 0.17 * (0.5 + h.z), loose);
  light *= mix(1.0, 0.42, asleep) * (1.0 + speaking * s.sound.y * 0.9 + hearing * (s.sound.x * 0.4 - 0.25));
  // Grains thin out over the logo, so it reads as the thing they are wrapped around.
  let across = vec2f(dot(p, s.right.xyz), dot(p, s.up.xyz)) / logo_size();
  light *= mix(mix(0.18, 0.015, s.view.z), 1.0, smoothstep(0.75, 1.45, length(across * vec2f(1.15, 1.0))));
  // Fewer, larger grains than on the Mac, for the same amount of light.
  return put(p, 0.016 + 0.021 * h.z * h.z, color * light * 1.15, v);
}

// Grains that live on each agent's icon. They are all there is of an agent that isn't installed.
@vertex fn agent(@builtin(vertex_index) v: u32, @builtin(instance_index) grain: u32) -> Dot {
  let count = u32(s.counts.y);
  let n = grain / count;
  let i = grain % count;
  let body = s.bodies[n];
  let t = s.eye.w;
  let working = body.life.x;
  let flash = body.life.y;
  let presence = body.tint.w;
  let h = scatter(i + 40000u * (n + 1u));
  let fuzz = direction(f32(i), f32(count));
  var p = vec3f(points[grain], (h.z * 2.0 - 1.0) * THICK) + fuzz * 0.02;
  // Work shows as grains lifting off. Finishing throws some of them outward.
  let life = fract(h.x + t * (0.22 + 0.2 * h.y));
  let rising = working * step(0.45, h.y);
  p += (fuzz * vec3f(0.5, 0.35, 0.8) + vec3f(0.0, 0.35, 0.0)) * life * rising * 0.9;
  if (i % 3u == 0u) { p += fuzz * vec3f(1.0, 0.5, 1.0) * flash * (1.0 - flash) * 5.0 * h.z; }

  let solid = smoothstep(0.55, 0.95, presence);
  let color = mix(vec3f(0.42, 0.52, 0.64), mix(body.tint.rgb, vec3f(1.0), 0.15 * h.z), smoothstep(0.2, 0.75, presence));
  var light = mix(0.10 + 0.22 * presence, 0.0, solid) * (0.55 + 0.9 * h.y);
  light += rising * (1.0 - life) * smoothstep(0.05, 0.25, life) * 0.55 + flash * (1.0 - flash) * 0.9;
  return put(body.place.xyz + to_world(p, pose(body)) * body.place.w, 0.012 + 0.013 * h.z * h.z, color * light, v);
}

// Streams between the core and whoever is working, and between partners.
@vertex fn beam(@builtin(vertex_index) v: u32, @builtin(instance_index) grain: u32) -> Dot {
  let count = u32(s.counts.w);
  let n = grain / count;
  let i = grain % count;
  let line = s.beams[n];
  let h = scatter(i + 7000u * n);
  var u = fract(h.x + s.eye.w * (0.14 + 0.12 * h.y));
  if (i % 3u == 0u) { u = 1.0 - u; }
  let a = line.start.xyz;
  let b = line.end.xyz;
  let middle = (a + b) * 0.5;
  let bend = middle + normalize(middle + vec3f(0.0, 0.6, 0.9)) * length(b - a) * 0.22;
  var p = mix(mix(a, bend, u), mix(bend, b, u), u);
  let around = u * 15.0 + f32(i % 2u) * 3.14159 - s.eye.w * 2.2;
  let along = normalize(b - a);
  let side = normalize(cross(along, vec3f(0.1, 1.0, 0.2)));
  let over = cross(along, side);
  p += (side * cos(around) + over * sin(around)) * (0.035 + 0.05 * h.z) * sin(u * 3.14159);
  let edge = smoothstep(0.10, 0.30, u) * (1.0 - smoothstep(0.86, 1.0, u));
  return put(p, 0.014 + 0.02 * h.z * h.z, mix(line.first.rgb, line.last.rgb, u) * edge * line.start.w * 0.6, v);
}

@vertex fn dust(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Dot {
  let h = scatter(i + 500000u);
  let t = s.eye.w;
  var p = vec3f(h.x * 12.0 - 6.0, h.y * 9.5 - 1.5, h.z * 14.0 - 10.0);
  p += vec3f(sin(t * 0.11 + h.y * 30.0), sin(t * 0.16 + h.x * 30.0), cos(t * 0.09 + h.z * 30.0)) * 0.3;
  let twinkle = 0.5 + 0.5 * sin(t * (0.4 + h.y) + h.x * 60.0);
  return put(p, 0.012 + 0.016 * h.x * h.x, mix(GOLD, FROST, h.z) * 0.22 * twinkle, v);
}

// A crown of fine strokes that carries the last two seconds of sound from the front around both sides.
@vertex fn crown_stroke(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Dot {
  let a = (f32(n) + 0.5) / 180.0 * TAU;
  let away = abs(a - 3.14159265) / 3.14159265;     // 0 at the front, 1 behind
  let heard = heard_at(min(i32(away * f32(SAMPLES)), SAMPLES - 1));
  let loud = max(heard.x, heard.y);
  let height = 0.012 + loud * loud * 0.34 * (0.55 + 0.45 * sin(a * 47.0) * sin(a * 31.0)) * (1.0 - 0.45 * away);
  // Tighter than on the Mac, so it stays clear of the names on a narrow screen.
  let radius = 1.20 + 0.02 * sin(a * 3.0 + s.eye.w * 0.6);
  var base = spin_yz(vec3f(-sin(a) * radius, 0.0, -cos(a) * radius), 0.10);
  let tilted = spin(base.xy, 0.05 * sin(s.eye.w * 0.21));
  base = vec3f(tilted, base.z);
  let side = f32(v & 1u) * 2.0 - 1.0;
  let end = select(-height, height, v < 2u);
  var position = s.projection * vec4f(base + vec3f(0.0, end, 0.0), 1.0);
  position.x += side * 2.6 / s.counts.z * position.w;
  let awake = 1.0 - 0.8 * s.phase.x;
  let color = mix(GOLD, FROST, saturate1(heard.x / max(loud, 0.001))) * (0.10 + loud * 0.42) * (1.0 - 0.7 * away) * awake;
  return Dot(position, vec2f(side, 0.0), color);
}
@fragment fn crown(in: Dot) -> @location(0) vec4f { return paint(in.color * (1.0 - in.at.x * in.at.x)); }
`;

/** The official icons as solid objects. The flat icon's distance field is given depth and a soft edge. */
export const marks = /* wgsl */ `${common}
@group(0) @binding(2) var icons: texture_2d_array<f32>;
@group(0) @binding(3) var smooth_clamp: sampler;

struct Face {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) n: u32,
}
@vertex fn face(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Face {
  let at = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let body = s.bodies[n];
  let world = body.place.xyz + (s.right.xyz * at.x + s.up.xyz * at.y) * body.place.w * 1.6;
  return Face(s.projection * vec4f(world, 1.0), world, n);
}
fn icon_place(p: vec2f) -> vec2f { return vec2f(p.x, -p.y) / (2.0 * REACH) + 0.5; }
fn icon_shape(p: vec3f, n: u32) -> f32 {
  let held = clamp(p.xy, vec2f(-REACH * 0.98), vec2f(REACH * 0.98));
  let across = textureSampleLevel(icons, smooth_clamp, icon_place(held), n, 0.0).a + length(p.xy - held);
  let w = vec2f(across, abs(p.z) - THICK) + BEVEL;
  return min(max(w.x, w.y), 0.0) + length(max(w, vec2f(0.0))) - BEVEL;
}
@fragment fn mark(in: Face) -> @location(0) vec4f {
  let body = s.bodies[in.n];
  let solid = smoothstep(0.55, 0.95, body.tint.w);
  if (solid < 0.01) { discard; }
  let turn = pose(body);
  let size = body.place.w;
  let origin = to_mark((s.eye.xyz - body.place.xyz) / size, turn);
  let ray = normalize(to_mark(in.world - s.eye.xyz, turn));
  // Only the sphere around the icon needs searching.
  let middle = -dot(origin, ray);
  let reach = 1.55 * 1.55 - (dot(origin, origin) - middle * middle);
  if (reach <= 0.0) { discard; }
  var t = middle - sqrt(reach);
  let end = middle + sqrt(reach);
  let pixel = middle / s.ahead.w;   // One screen pixel, measured at the icon
  var closest = 1000.0;
  var at = t;
  for (var i = 0; i < 48; i++) {
    if (t >= end) { break; }
    let d = icon_shape(origin + ray * t, in.n);
    if (d < closest) { closest = d; at = t; }
    if (d < 0.0008) { break; }
    t += max(d * 0.85, 0.002);
  }
  let shown = 1.0 - smoothstep(0.0, pixel * 1.4, closest);
  if (shown <= 0.0) { discard; }

  let p = origin + ray * at;
  let e = vec2f(0.006, 0.0);
  let normal = normalize(vec3f(
    icon_shape(p + e.xyy, in.n) - icon_shape(p - e.xyy, in.n),
    icon_shape(p + e.yxy, in.n) - icon_shape(p - e.yxy, in.n),
    icon_shape(p + e.yyx, in.n) - icon_shape(p - e.yyx, in.n)) + vec3f(0.0, 0.0, 0.00001));
  // Just inside the outline, so the artwork's own antialiasing never tints the sides.
  var albedo = textureSampleLevel(icons, smooth_clamp, icon_place(p.xy - normal.xy * 0.03), in.n, 0.0).rgb;
  // On a light page the white marks wear black, as their makers draw them there.
  let day = s.view.z;
  let ink = mix(albedo, vec3f(0.014, 0.016, 0.022), smoothstep(0.45, 0.80, min(albedo.r, min(albedo.g, albedo.b))));
  // White reflects far more than any color here, and would drown its own shading in glow.
  albedo *= mix(1.0, 0.66, smoothstep(0.55, 1.0, min(albedo.r, min(albedo.g, albedo.b))));

  let n = to_world(normal, turn);
  let view = -normalize(to_world(ray, turn));
  let to_core = normalize(-body.place.xyz);
  let warm = mix(mix(EMBER, GOLD, 0.5), FROST, s.phase.y * 0.8) * mix(0.9 + 1.4 * loudness(), 0.35, s.phase.x);
  let lamp = normalize(vec3f(-0.35, 0.75, 0.75));
  let key = saturate1(dot(n, lamp));
  let front = saturate1(dot(n, view));
  let edge = pow(1.0 - front, 4.0);
  var color = albedo * (0.10 + 0.52 * key * key + 0.16 * front);
  color += albedo * warm * saturate1(dot(n, to_core)) * 0.50;
  color += dusk(reflect(-view, n), 0.0) * (0.12 + 4.0 * edge) + warm * edge * 0.08;
  let sparkle = pow(saturate1(dot(n, normalize(lamp + view))), 70.0);
  color += sparkle * 0.22;
  let noon = ink * (0.56 + 0.44 * key + 0.10 * front) + ink * warm * saturate1(dot(n, to_core)) * 0.18
    + dusk(reflect(-view, n), 1.0) * (0.03 + 0.40 * edge) + sparkle * 0.35;
  color = mix(color, noon, day);
  // A band of light crosses the icon while its agent works.
  let band = p.x * 0.8 + p.y * 0.5 - (fract(s.eye.w * 0.45 + body.life.w * 0.2) * 5.0 - 2.5);
  color += albedo * exp(-band * band * 14.0) * body.life.x * 0.5;
  color *= 1.0 + 0.12 * body.life.x + mix(1.2, 0.35, day) * body.life.y;
  let alpha = shown * solid;
  return vec4f(color * alpha, alpha);
}

// The ctxfile logo at the heart of the core: a page with its corner turned down. These are the lines of
// logo-mark.svg, measured from the middle of the mark, whose height spans -1 to 1.
fn line_distance(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let along = b - a;
  return length(p - a - along * saturate1(dot(p - a, along) / dot(along, along)));
}
fn logo_shape(p: vec3f) -> f32 {
  let fold = vec2f(0.206, 0.471);
  let cut = vec2f(0.206, 0.882);
  let corner = vec2f(0.618, 0.471);
  let foot = vec2f(0.618, -0.882);
  var d = min(line_distance(p.xy, cut, fold), line_distance(p.xy, fold, corner));
  d = min(d, min(line_distance(p.xy, vec2f(-0.618, 0.882), cut), line_distance(p.xy, cut, corner)));
  d = min(d, min(line_distance(p.xy, corner, foot), line_distance(p.xy, foot, vec2f(-0.618, -0.882))));
  d = min(d, line_distance(p.xy, vec2f(-0.618, -0.882), vec2f(-0.618, 0.882)));
  d = min(d - 0.118, length(p.xy - vec2f(-0.029, -0.235)) - 0.247);
  let w = vec2f(d, abs(p.z) - 0.13) + 0.03;
  return min(max(w.x, w.y), 0.0) + length(max(w, vec2f(0.0))) - 0.03;
}
@vertex fn logo_face(@builtin(vertex_index) v: u32) -> Face {
  let at = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let world = (s.right.xyz * at.x + s.up.xyz * at.y) * logo_size() * 1.4;
  return Face(s.projection * vec4f(world, 1.0), world, 0u);
}
@fragment fn logo(in: Face) -> @location(0) vec4f {
  let t = s.eye.w;
  let turn = vec2f(0.34 * sin(t * 0.5) - facing_eye(vec3f(0.0)), 0.10 * sin(t * 0.37 + 1.0));
  let origin = to_mark(s.eye.xyz / logo_size(), turn);
  let ray = normalize(to_mark(in.world - s.eye.xyz, turn));
  let middle = -dot(origin, ray);
  let reach = 1.3 * 1.3 - (dot(origin, origin) - middle * middle);
  if (reach <= 0.0) { discard; }
  var along = middle - sqrt(reach);
  let end = middle + sqrt(reach);
  let pixel = middle / s.ahead.w;
  var closest = 1000.0;
  var at = along;
  for (var i = 0; i < 48; i++) {
    if (along >= end) { break; }
    let d = logo_shape(origin + ray * along);
    if (d < closest) { closest = d; at = along; }
    if (d < 0.0008) { break; }
    along += max(d, 0.002);
  }
  let shown = 1.0 - smoothstep(0.0, pixel * 1.4, closest);
  if (shown <= 0.0) { discard; }
  let p = origin + ray * at;
  let e = vec2f(0.006, 0.0);
  let normal = normalize(vec3f(
    logo_shape(p + e.xyy) - logo_shape(p - e.xyy),
    logo_shape(p + e.yxy) - logo_shape(p - e.yxy),
    logo_shape(p + e.yyx) - logo_shape(p - e.yyx)) + vec3f(0.0, 0.0, 0.00001));
  let key = saturate1(dot(to_world(normal, turn), normalize(vec3f(-0.35, 0.75, 0.75))));
  // Metal just out of the fire: white-gold on its face, ember down its sides. Brighter as the talk gets louder.
  let cool = s.phase.y * 0.75;
  let front = smoothstep(0.35, 0.95, abs(normal.z));
  let hot = mix(mix(GOLD, vec3f(1.0, 0.76, 0.46), 0.55 + 0.45 * p.y), vec3f(0.50, 0.74, 1.0), cool);
  let side = mix(EMBER, FROST * 0.8, cool);
  var color = mix(side * (0.16 + 0.5 * key), hot * (0.34 + 0.26 * key), front) * (1.0 + 0.45 * loudness());
  color *= mix(1.0, 0.5, s.phase.x);
  // By day it is the solid middle of the core: enamel in the core's own color.
  let enamel = mix(vec3f(0.80, 0.125, 0.018), vec3f(0.020, 0.16, 0.62), s.phase.y);
  let noon = enamel * mix(0.42 + 0.30 * key, 0.74 + 0.40 * key, front) + pow(key, 24.0) * 0.10;
  color = mix(color, noon, s.view.z);
  let alpha = shown * (1.0 - s.sound.z);
  return vec4f(color * alpha, alpha);
}
`;

/** Bloom and final grade. */
export const post = /* wgsl */ `
@group(0) @binding(0) var smooth_clamp: sampler;
@group(0) @binding(1) var first: texture_2d<f32>;
@group(0) @binding(2) var second: texture_2d<f32>;
@group(0) @binding(3) var third: texture_2d<f32>;
// Direction in texture coordinates, the blur's sigma in texels, and for the glow and the grade how much it is day.
@group(0) @binding(4) var<uniform> blur: vec4f;

struct Screen {
  @builtin(position) position: vec4f,
  @location(0) at: vec2f,
}
@vertex fn cover(@builtin(vertex_index) v: u32) -> Screen {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  return Screen(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}
@fragment fn copy(in: Screen) -> @location(0) vec4f { return vec4f(textureSampleLevel(first, smooth_clamp, in.at, 0.0).rgb, 1.0); }
fn shrink(at: vec2f) -> vec3f {
  // Four samples between texels average the sixteen this pixel covers.
  let texel = 1.0 / vec2f(textureDimensions(first));
  var c = vec3f(0.0);
  for (var n = 0; n < 4; n++) {
    let o = vec2f(f32(n & 1), f32(n >> 1u)) * 2.0 - 1.0;
    c += textureSampleLevel(first, smooth_clamp, at + o * texel, 0.0).rgb * 0.25;
  }
  return c;
}
@fragment fn smaller(in: Screen) -> @location(0) vec4f { return vec4f(shrink(in.at), 1.0); }
@fragment fn bright(in: Screen) -> @location(0) vec4f {
  let c = shrink(in.at);
  let most = max(c.r, max(c.g, c.b));
  // By day it is color that spreads: what a pigment takes out of the white around it.
  var taken = most - c;
  taken *= smoothstep(0.16, 0.60, max(taken.r, max(taken.g, taken.b)));
  return vec4f(mix(c * smoothstep(0.10, 0.75, most), taken, blur.w), 1.0);
}
@fragment fn soften(in: Screen) -> @location(0) vec4f {
  var sum = textureSampleLevel(first, smooth_clamp, in.at, 0.0).rgb;
  var weight = 1.0;
  let reach = i32(ceil(blur.z * 2.6));
  // Each tap sits between two texels, so the filter does half the work.
  for (var i = 1; i <= reach; i += 2) {
    let a = exp(-f32(i * i) / (2.0 * blur.z * blur.z));
    let b = exp(-f32((i + 1) * (i + 1)) / (2.0 * blur.z * blur.z));
    let step = blur.xy * (f32(i) + b / (a + b));
    sum += (textureSampleLevel(first, smooth_clamp, in.at + step, 0.0).rgb + textureSampleLevel(first, smooth_clamp, in.at - step, 0.0).rgb) * (a + b);
    weight += 2.0 * (a + b);
  }
  return vec4f(sum / weight, 1.0);
}
@fragment fn grade(in: Screen) -> @location(0) vec4f {
  let day = blur.w;
  let plain = textureSampleLevel(first, smooth_clamp, in.at, 0.0).rgb;
  let near = textureSampleLevel(second, smooth_clamp, in.at, 0.0).rgb;
  let wide = textureSampleLevel(third, smooth_clamp, in.at, 0.0).rgb;
  var c = plain + near * 0.60 + wide * 0.80;
  c = c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14);
  c = mix(c, clamp(plain * (1.0 - near * 0.10 - wide * 0.42), vec3f(0.0), vec3f(1.0)), day);
  let v = in.at - 0.5;
  c *= 1.0 - dot(v, v) * mix(0.35, 0.10, day);
  c = clamp(c, vec3f(0.0), vec3f(1.0));
  c = select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
  // Dither hides banding in the dark gradients.
  let n = fract(52.9829189 * fract(dot(in.position.xy, vec2f(0.06711056, 0.00583715))));
  return vec4f(c + (n - 0.5) / 255.0, 1.0);
}
`;

/** Runs once. Turns the shipped pictures into distance fields, then picks places on each icon for its grains. */
export const unpack = /* wgsl */ `
@group(0) @binding(0) var pictures: texture_2d_array<f32>;
@group(0) @binding(1) var fields: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var<storage, read_write> points: array<vec2f>;
const SIZE = 256u;
const REACH = 1.3;

fn distance_at(spot: vec2u, layer: u32) -> f32 {
  let code = round(textureLoad(pictures, vec2u(spot.x + SIZE, spot.y), layer, 0).rg * 255.0);
  return (code.r * 256.0 + code.g) / 65535.0 * 4.0 - 2.0;
}
@compute @workgroup_size(8, 8) fn field(@builtin(global_invocation_id) id: vec3u) {
  let c = textureLoad(pictures, id.xy, id.z, 0).rgb;
  let color = select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
  textureStore(fields, id.xy, id.z, vec4f(color, distance_at(id.xy, id.z)));
}
fn next(seed: ptr<function, u32>) -> f32 {
  *seed = *seed * 747796405u + 2891336453u;
  let word = ((*seed >> ((*seed >> 28u) + 4u)) ^ *seed) * 277803737u;
  return f32((word >> 22u) ^ word) / 4294967296.0;
}
@compute @workgroup_size(64) fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let total = arrayLength(&points);
  if (id.x >= total) { return; }
  let layer = id.x / (total / 5u);
  var seed = id.x * 9781u + 77u;
  var found = vec2f(0.0);
  // Most grains sit near the outline. A few fill the body.
  let deepest = select(-0.045, -9.0, id.x % 4u == 0u);
  for (var i = 0; i < 900; i++) {
    let spot = vec2u(u32(next(&seed) * f32(SIZE)), u32(next(&seed) * f32(SIZE)));
    let d = distance_at(spot, layer);
    if (d < 0.0 && d > deepest) {
      found = (vec2f(f32(spot.x), f32(SIZE - 1u - spot.y)) + 0.5) * (2.0 * REACH / f32(SIZE)) - REACH;
      break;
    }
  }
  points[id.x] = found;
}
`;
