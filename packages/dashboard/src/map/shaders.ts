// Everything the graphics card runs to draw the map: grains of light, the official icons as solid objects,
// dark water under it all, and the glow at the end. The ctxfile apps for Mac and phone draw the same scene.

const common = /* wgsl */ `
struct Body {
  place: vec4f,    // xyz, size
  tint: vec4f,     // rgb, presence
  life: vec4f,     // its own time, which icon it is, unused, unused
}
struct Scene {
  projection: mat4x4f,
  eye: vec4f,      // xyz, time
  right: vec4f,    // xyz, half width of the view at distance 1
  up: vec4f,       // xyz, half height of the view at distance 1
  ahead: vec4f,    // xyz, pixels per unit at distance 1
  core: vec4f,     // how dimmed it is, how scattered its grains are, how many it has, pixels across
  view: vec4f,     // how far away the thing in view is, the width of a line, and how much it is day: 0 in the dark theme, 1 in the light one
  groups: vec4f,   // grains per project, grains per thread, the first thread, grains per link
  bodies: array<Body, 5>,
}
struct Item {
  place: vec4f,    // xyz, size
  tint: vec4f,     // rgb, light
  life: vec4f,     // kind, seed, waiting, chosen
}
struct Link {
  start: vec4f,    // xyz, light
  end: vec4f,      // xyz, flow
  first: vec4f,    // rgb, how much of the line its first end covers
  last: vec4f,
}
@group(0) @binding(0) var<uniform> s: Scene;
@group(0) @binding(3) var<storage, read> items: array<Item>;
@group(0) @binding(4) var<storage, read> links: array<Link>;

const TAU = 6.2831853;
const WATER = -1.42;
const THICK = 0.17;   // Half the depth of an icon whose longest side is 2
const BEVEL = 0.045;
const REACH = 1.3;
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
// The core draws in as it dims, and the logo inside it follows.
fn logo_size() -> f32 { return 0.50 * mix(1.0, 0.80, s.core.x); }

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
// Things further away than what is in view sink into the dusk.
fn depth_light(w: f32) -> f32 { return (1.0 - smoothstep(0.75, 2.3, w / s.view.x)) * 0.85 + 0.15; }

// People walk all the way around the map, so everything with a front turns to face them.
fn facing_eye(place: vec3f) -> f32 {
  let to = s.eye.xz - place.xz;
  return atan2(to.x, to.y);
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

/** Everything behind the grains: dusk, haze and dark water. */
export const backdrop = /* wgsl */ `${common}
fn halo(origin: vec3f, d: vec3f, center: vec3f, size: f32) -> f32 {
  let to = center - origin;
  let along = max(dot(to, d), 0.0);
  let gap = length(to - d * along) / size;
  return 1.0 / (1.0 + gap * gap * 2.2);
}
fn glows(origin: vec3f, d: vec3f) -> vec3f {
  let near = halo(origin, d, vec3f(0.0), 1.15);
  var color = mix(EMBER, GOLD, 0.35) * near * near * mix(0.20, 0.06, s.core.x);
  for (var n = 0; n < 5; n++) {
    let b = s.bodies[n];
    let g = halo(origin, d, b.place.xyz, b.place.w * 1.3);
    color += b.tint.rgb * g * g * 0.05 * b.tint.w;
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
  let day = s.view.z;
  let ndc = vec2f(in.at.x * 2.0 - 1.0, 1.0 - in.at.y * 2.0);
  let eye = s.eye.xyz;
  let t = s.eye.w;
  let d = normalize(s.ahead.xyz + s.right.xyz * ndc.x * s.right.w + s.up.xyz * ndc.y * s.up.w);
  let haze = noise(vec3f(d.xy * 2.6, t * 0.03)) + 0.5 * noise(vec3f(d.xy * 6.0 + 4.0, t * 0.04));
  // The map looks down from high up, where the band of dusk along the horizon would fill the sky.
  let sky = dusk(vec3f(d.x, abs(d.y) * 2.4 + 0.05, d.z), day) * (1.0 + mix(0.28, 0.022, day) * haze);
  var color = lit(sky, glows(eye, d), day);
  if (d.y < -0.001) {
    let reach = (WATER - eye.y) / d.y;
    let hit = eye + d * reach;
    let r = length(hit.xz);
    let out = hit.xz / max(r, 0.001);
    let slope = 0.012 * cos(r * 5.0 - t * 1.6);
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

/** Every point of light, and the lines between them. */
export const grains = /* wgsl */ `${common}
struct Dot {
  @builtin(position) position: vec4f,
  @location(0) at: vec2f,
  @location(1) color: vec3f,
}
// WebGPU has no sized points, so each grain is a small square facing the viewer.
fn put(p: vec3f, size: f32, color: vec3f, v: u32) -> Dot {
  var center = s.projection * vec4f(p, 1.0);
  let pixels = size * s.ahead.w / max(center.w, 0.1);
  let shown = clamp(pixels, 1.5, 60.0);
  let at = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let across = s.core.w;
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

// The middle of the map: what every project shares.
@vertex fn core(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Dot {
  let t = s.eye.w;
  let dim = s.core.x;
  let h = scatter(i);
  let d = direction(f32(i), s.core.z);
  let swell = noise(d * 1.5 + vec3f(0.0, t * 0.24, 0.0));
  let fine = noise(d * 4.5 - vec3f(t * 0.5, 0.0, 0.0));
  let r = mix(1.0 + 0.07 * swell + 0.025 * fine, 0.80 + 0.04 * swell, dim);
  let inside = i % 4u == 0u;
  var p = d * r * select(1.0 - 0.05 * h.x * h.x, pow(h.x, 0.8) * 0.92, inside);
  // While the map opens, the grains are still finding each other.
  let far = s.core.y * (0.25 + 1.5 * h.y * h.y);
  p = spin_xz(p * (1.0 + far), t * 0.12 + far * 1.4);

  var color = mix(EMBER, GOLD, smoothstep(-0.7, 0.8, swell + p.y * 0.55));
  let facing = dot(normalize(p + vec3f(0.0, 0.0001, 0.0)), normalize(s.eye.xyz - p));
  let rim = 0.45 + 0.55 * smoothstep(-0.8, 0.5, facing) + 1.5 * pow(max(1.0 - abs(facing), 0.0), 3.0);
  // White-hot toward the middle, deep ember at the edge.
  let depth = length(p);
  color = select(color, mix(vec3f(1.0, 0.80, 0.52), EMBER, smoothstep(0.0, 0.75, depth)), inside);
  var light = select(0.27 * rim, 0.46 * (1.0 - 0.75 * smoothstep(0.1, 0.9, depth)), inside) * (0.5 + 0.9 * h.z);
  // Grains thin out over the logo, so it reads as the thing they are wrapped around.
  let across = vec2f(dot(p, s.right.xyz), dot(p, s.up.xyz)) / logo_size();
  light *= mix(1.0, 0.42, dim) * mix(mix(0.18, 0.015, s.view.z), 1.0, smoothstep(0.75, 1.45, length(across * vec2f(1.15, 1.0))));
  return put(p, 0.013 + 0.017 * h.z * h.z, color * light, v);
}

// Projects and threads. Small bodies made of the same grains as the core, and a project carries a ring.
fn ball(i: u32, count: u32, item: Item, v: u32) -> Dot {
  let t = s.eye.w;
  let size = item.place.w;
  let seed = item.life.y;
  let h = scatter(i + u32(seed) * 977u);
  let d = direction(f32(i), f32(count));
  let swell = noise(d * 1.7 + vec3f(seed * 3.1, t * 0.22, 0.0));
  let inside = i % 3u == 0u;
  let ring = item.life.x == 1.0 && i % 4u == 1u;
  var p = d * (1.0 + 0.10 * swell) * select(1.0 - 0.06 * h.x, pow(h.x, 0.7) * 0.85, inside);
  p = spin_xz(p, t * 0.16 + seed);
  if (ring) {
    let a = TAU * h.x + t * 0.22;
    p = vec3f(cos(a), 0.05 * (h.y - 0.5), sin(a)) * (1.62 + 0.16 * (h.z - 0.5));
    p = spin_yz(p, 0.34 + 0.18 * sin(seed * 1.9));
    p = vec3f(spin(p.xy, 0.26 * cos(seed * 2.7)), p.z);
  }
  let world = item.place.xyz + p * size;
  let out = normalize(p + vec3f(0.0, 0.0001, 0.0));
  let facing = dot(out, normalize(s.eye.xyz - world));
  let rim = 0.40 + 0.60 * smoothstep(-0.8, 0.5, facing) + 1.2 * pow(max(1.0 - abs(facing), 0.0), 3.0);
  // The side toward the core catches its light.
  let lit = 0.72 + 0.5 * saturate1(dot(out, normalize(-item.place.xyz)));
  let color = select(item.tint.rgb, mix(vec3f(1.0, 0.86, 0.66), item.tint.rgb, smoothstep(0.0, 0.8, length(p))), inside);
  let light = select(select(0.26 * rim * lit, 0.30, inside), 0.26, ring) * (0.45 + 0.9 * h.z) * (1.0 + 0.8 * item.life.w);
  // Each body has a set number of grains, so fewer of them have to be brighter for the same light.
  let share = clamp(sqrt(select(700.0, 1700.0, item.life.x == 1.0) / f32(count)), 1.0, 1.7);
  let far = (s.projection * vec4f(world, 1.0)).w;
  return put(world, (0.0065 + 0.011 * h.z * h.z) * mix(0.62, 1.2, smoothstep(0.08, 0.30, size)) * share, color * light * item.tint.w * depth_light(far), v);
}
@vertex fn project(@builtin(vertex_index) v: u32, @builtin(instance_index) grain: u32) -> Dot {
  let count = u32(s.groups.x);
  return ball(grain % count, count, items[grain / count], v);
}
@vertex fn thread(@builtin(vertex_index) v: u32, @builtin(instance_index) grain: u32) -> Dot {
  let count = u32(s.groups.y);
  return ball(grain % count, count, items[u32(s.groups.z) + grain / count], v);
}

fn link_point(link: Link, along: f32) -> vec3f {
  let a = link.start.xyz;
  let b = link.end.xyz;
  let middle = (a + b) * 0.5;
  let bend = middle + normalize(middle * vec3f(1.0, 0.4, 1.0) + vec3f(0.01, 0.35, 0.0)) * length(b - a) * 0.16;
  let u = mix(link.first.w, 1.0 - link.last.w, along);
  return mix(mix(a, bend, u), mix(bend, b, u), u);
}
@vertex fn link_line(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Dot {
  let link = links[n];
  let u = f32(v >> 1u) / 23.0;
  let side = f32(v & 1u) * 2.0 - 1.0;
  let here = s.projection * vec4f(link_point(link, u), 1.0);
  let next = s.projection * vec4f(link_point(link, u + 0.02), 1.0);
  let shape = vec2f(s.right.w, s.up.w);
  let along = (next.xy / max(next.w, 0.05) - here.xy / max(here.w, 0.05)) * shape;
  let across = vec2f(-along.y, along.x) / max(length(along), 0.00001);
  let width = (0.65 + 0.45 * link.end.w) * s.view.y;
  let moved = here.xy + across * side * width / (s.ahead.w * shape) * here.w;
  let ends = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.88, 1.0, u)) * 0.7 + 0.3;
  let color = mix(link.first.rgb, link.last.rgb, u) * link.start.w * ends * 0.42 * depth_light(here.w);
  return Dot(vec4f(moved, here.zw), vec2f(side, 0.0), select(color, vec3f(0.0), here.w < 0.1));
}
@fragment fn line(in: Dot) -> @location(0) vec4f { return paint(in.color * (1.0 - in.at.x * in.at.x)); }

// Grains that travel along the links of whatever is chosen, from where it came from to where it went.
@vertex fn link_grain(@builtin(vertex_index) v: u32, @builtin(instance_index) grain: u32) -> Dot {
  let count = u32(s.groups.w);
  let n = grain / count;
  let link = links[n];
  let h = scatter(grain % count + 3100u * n);
  let u = fract(h.x + s.eye.w * (0.10 + 0.10 * h.y));
  let far = length(link.end.xyz - link.start.xyz);
  let p = link_point(link, u) + (h - 0.5) * min(0.035, far * 0.05);
  let edge = smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.85, 1.0, u));
  // Short links carry fewer, so they don't turn into a cloud.
  let flow = select(link.end.w, 0.0, h.y > far * 0.55 + 0.12);
  return put(p, 0.007 + 0.010 * h.z * h.z, mix(link.first.rgb, link.last.rgb, u) * edge * flow * 0.75, v);
}

@vertex fn dust(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Dot {
  let h = scatter(i + 500000u);
  let t = s.eye.w;
  var p = vec3f(h.x * 12.0 - 6.0, h.y * 9.5 - 1.5, h.z * 14.0 - 10.0);
  p += vec3f(sin(t * 0.11 + h.y * 30.0), sin(t * 0.16 + h.x * 30.0), cos(t * 0.09 + h.z * 30.0)) * 0.3;
  let twinkle = 0.5 + 0.5 * sin(t * (0.4 + h.y) + h.x * 60.0);
  return put(p, 0.012 + 0.016 * h.x * h.x, mix(GOLD, FROST, h.z) * 0.22 * twinkle, v);
}
`;

/** Decisions, facts and tasks. Each has its own shape, so color is never the only difference. */
export const signs = /* wgsl */ `${common}
struct Sign {
  @builtin(position) position: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) tint: vec4f,
  @location(2) @interpolate(flat) life: vec4f,
}
@vertex fn sign_face(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> Sign {
  let item = items[n];
  let at = (vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0) * 3.2;
  let world = item.place.xyz + (s.right.xyz * at.x + s.up.xyz * at.y) * item.place.w;
  let position = s.projection * vec4f(world, 1.0);
  // Up close the glow would drown the shape.
  let points = item.place.w * s.ahead.w / max(position.w, 0.1) / s.view.y;
  let light = item.tint.w * depth_light(position.w) * mix(1.0, 0.45, smoothstep(7.0, 35.0, points));
  return Sign(position, at, vec4f(item.tint.rgb, light), item.life);
}
@fragment fn sign_mark(in: Sign) -> @location(0) vec4f {
  let p = in.at;
  let soft = fwidth(p.x) * 1.2;
  let r = length(p);
  let t = s.eye.w;
  let kind = in.life.x;
  let tint = in.tint.rgb;
  var color = vec3f(0.0);
  if (kind == 4.0) {
    // A fact is a star, with a slow twinkle of its own.
    let twinkle = 0.85 + 0.15 * sin(t * 1.3 + in.life.y * 2.4);
    let a = abs(p);
    let flare = exp(-a.x * 11.0 - a.y * 1.7) + exp(-a.y * 11.0 - a.x * 1.7);
    color = tint * (exp(-r * r * 4.0) * 0.8 + flare * 0.7 * twinkle) + exp(-r * r * 15.0) * 0.9;
  } else if (kind == 3.0) {
    // A decision is a cut stone. Its facets catch the light in turn.
    let turn = t * 0.5 + in.life.y;
    let edge = abs(p.x) * 1.28 + abs(p.y - 0.18) * select(0.92, 1.75, p.y > 0.18) - 1.12;
    let inside = 1.0 - smoothstep(-soft, soft, edge);
    let lower = select(0.55, 0.30, p.x + 0.3 * sin(turn) > 0.0);
    let facet = select(lower, 0.75 + 0.25 * sin(turn + p.x * 3.0), p.y > 0.18);
    let outline = 1.0 - smoothstep(0.0, 0.10 + soft, abs(edge + 0.06));
    color = tint * (inside * facet * 0.8 + outline * 0.7) + exp(-r * r * 1.6) * tint * 0.14;
  } else if (kind == 5.0) {
    // A task is an open ring. It closes when the work is done, and then it leaves the map.
    let a = atan2(p.y, p.x) + t * 0.6 + in.life.y;
    let gap = smoothstep(0.55, 0.75, abs(fract(a / TAU) * 2.0 - 1.0) * 1.35);
    let band = 1.0 - smoothstep(0.13, 0.13 + soft, abs(r - 0.92));
    color = tint * (band * (1.0 - gap * 0.92) * 0.95 + exp(-r * r * 14.0) * 0.7);
  } else {
    // Drawn around what is chosen.
    let a = atan2(p.y, p.x) / TAU + t * 0.03;
    let band = 1.0 - smoothstep(soft * 0.6, soft * 1.6, abs(r - 1.0));
    color = tint * band * smoothstep(0.03, 0.12, abs(fract(a * 3.0) - 0.5));
  }
  // Waiting for the person: a ripple that keeps asking.
  let wave = fract(t * 0.45 + in.life.y * 0.37);
  color += in.life.z * EMBER * 1.3 * (1.0 - smoothstep(0.05, 0.05 + soft, abs(r - 1.1 - wave * 1.8))) * (1.0 - wave);
  return paint(color * in.tint.w);
}
`;

/** The official icons as solid objects. The flat icon's distance field is given depth and a soft edge. */
export const marks = /* wgsl */ `${common}
@group(0) @binding(1) var icons: texture_2d_array<f32>;
@group(0) @binding(2) var smooth_clamp: sampler;

struct Face {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) n: u32,
}
// It sways, so its depth shows while its icon stays readable.
fn pose(body: Body) -> vec2f {
  return vec2f(sin(body.life.x * 0.8 + body.life.y * 1.3) * 0.45 - facing_eye(body.place.xyz), 0.16 * sin(body.life.x * 0.5 + body.life.y));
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
  let solid = body.tint.w;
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
  let warm = mix(EMBER, GOLD, 0.5) * mix(0.9, 0.35, s.core.x);
  let lamp = normalize(vec3f(-0.35, 0.75, 0.75));
  let key = saturate1(dot(n, lamp));
  let front = saturate1(dot(n, view));
  let edge = pow(1.0 - front, 4.0);
  var color = albedo * (0.10 + 0.52 * key * key + 0.16 * front);
  let warmed = saturate1(dot(n, normalize(-body.place.xyz)));
  color += albedo * warm * warmed * 0.50;
  color += dusk(reflect(-view, n), 0.0) * (0.12 + 4.0 * edge) + warm * edge * 0.08;
  let sparkle = pow(saturate1(dot(n, normalize(lamp + view))), 70.0);
  color += sparkle * 0.22;
  let noon = ink * (0.56 + 0.44 * key + 0.10 * front) + ink * warm * warmed * 0.18
    + dusk(reflect(-view, n), 1.0) * (0.03 + 0.40 * edge) + sparkle * 0.35;
  color = mix(color, noon, day);
  let alpha = shown * solid;
  return vec4f(color * alpha, alpha);
}

// The ctxfile logo at the heart of the core: a page with its corner turned down, measured from the middle
// of the mark, whose height spans -1 to 1.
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
  // Metal just out of the fire: white-gold on its face, ember down its sides.
  let front = smoothstep(0.35, 0.95, abs(normal.z));
  let hot = mix(GOLD, vec3f(1.0, 0.76, 0.46), 0.55 + 0.45 * p.y);
  let color = mix(EMBER * (0.16 + 0.5 * key), hot * (0.34 + 0.26 * key), front) * mix(1.0, 0.5, s.core.x);
  // By day it is the solid middle of the core: enamel in the core's own color.
  let noon = vec3f(0.80, 0.125, 0.018) * mix(0.42 + 0.30 * key, 0.74 + 0.40 * key, front) + pow(key, 24.0) * 0.10;
  let alpha = shown * (1.0 - s.core.y);
  return vec4f(mix(color, noon, s.view.z) * alpha, alpha);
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

/** Runs once. Each shipped picture holds an icon's colors, and next to them how far every spot is from its
    outline. This turns them into one field per icon. */
export const unpack = /* wgsl */ `
@group(0) @binding(0) var pictures: texture_2d_array<f32>;
@group(0) @binding(1) var fields: texture_storage_2d_array<rgba16float, write>;
const SIZE = 256u;
@compute @workgroup_size(8, 8) fn field(@builtin(global_invocation_id) id: vec3u) {
  let code = round(textureLoad(pictures, vec2u(id.x + SIZE, id.y), id.z, 0).rg * 255.0);
  let far = (code.r * 256.0 + code.g) / 65535.0 * 4.0 - 2.0;
  let c = textureLoad(pictures, id.xy, id.z, 0).rgb;
  let color = select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
  textureStore(fields, id.xy, id.z, vec4f(color, far));
}
`;
