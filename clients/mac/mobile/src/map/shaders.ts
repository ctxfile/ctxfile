// The map's own shaders, ported from the Mac's MapShaders.swift. Light, icons, core and water come from the voice scene.
import { common, dots } from "../scene/shaders";

const shared = /* wgsl */ `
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
@group(0) @binding(4) var<storage, read> items: array<Item>;
@group(0) @binding(5) var<storage, read> links: array<Link>;

// Things further away than what is in view sink into the dusk.
fn depth_light(w: f32) -> f32 { return (1.0 - smoothstep(0.75, 2.3, w / s.view.x)) * 0.85 + 0.15; }
`;

export const bodies = /* wgsl */ `${common}${dots}${shared}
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
  let view = normalize(s.eye.xyz - world);
  let out = normalize(p + vec3f(0.0, 0.0001, 0.0));
  let facing = dot(out, view);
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
  var here = s.projection * vec4f(link_point(link, u), 1.0);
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
`;

/** Decisions, facts and tasks. Each has its own shape, so color is never the only difference. */
export const signs = /* wgsl */ `${common}${shared}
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
