// Compiled when voice mode opens, because Swift packages don't build .metal files on their own.
let voiceShaders = """
#include <metal_stdlib>
using namespace metal;

struct Scene {
    float4x4 projection;
    float4 eye;      // xyz, time
    float4 right;    // xyz, half width of the view at distance 1
    float4 up;       // xyz, half height of the view at distance 1
    float4 forward;  // xyz, pixels per unit at distance 1
    float4 phase;    // asleep, hearing, thinking, speaking
    float4 sound;    // you, voice, connecting, how far away the thing in view is
    float4 look;     // how much it is day: 0 in the dark theme, 1 in the light one
};
struct Body {
    float4 place;    // xyz, size
    float4 tint;     // rgb, presence
    float4 life;     // working, flash, spin, form
};
struct Beam {
    float4 from;     // xyz, strength
    float4 to;
    float4 start;
    float4 end;
};
struct Dot {
    float4 position [[position]];
    float size [[point_size]];
    float3 color;
    float day;
};

constant float TAU = 6.2831853;
constant float WATER = -1.42;
constant int SAMPLES = 96;
constant float THICK = 0.17;   // Half the depth of an icon whose longest side is 2
constant float BEVEL = 0.045;
constant float REACH = 1.3;
constant float LOGO = 0.50;    // Half the height of the logo inside the core
constant float3 EMBER = float3(1.0, 0.20, 0.035);
constant float3 GOLD = float3(1.0, 0.50, 0.15);
constant float3 FROST = float3(0.10, 0.48, 1.0);

float chance(uint n) {
    n = n * 747796405u + 2891336453u;
    n = ((n >> ((n >> 28u) + 4u)) ^ n) * 277803737u;
    return float((n >> 22u) ^ n) / 4294967295.0;
}
float3 scatter(uint i) { return float3(chance(i * 3u), chance(i * 3u + 1u), chance(i * 3u + 2u)); }
float3 direction(float i, float count) {
    float y = 1.0 - 2.0 * (i + 0.5) / count;
    float a = i * 2.39996323;
    return float3(cos(a) * sqrt(1.0 - y * y), y, sin(a) * sqrt(1.0 - y * y));
}
float2 spin(float2 p, float a) { return float2(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a)); }

// Gradient noise, about -1 to 1.
float3 corner(float3 p) {
    p = float3(dot(p, float3(127.1, 311.7, 74.7)), dot(p, float3(269.5, 183.3, 246.1)), dot(p, float3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453) * 2.0 - 1.0;
}
float noise(float3 p) {
    float3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float4 low, high;
    for (int n = 0; n < 4; n++) {
        float3 o = float3(n & 1, n >> 1, 0);
        low[n] = dot(corner(i + o), f - o);
        o.z = 1;
        high[n] = dot(corner(i + o), f - o);
    }
    float4 v = mix(low, high, u.z);
    return mix(mix(v.x, v.y, u.x), mix(v.z, v.w, u.x), u.y) * 1.6;
}

// At night everything drawn adds light. By day the same light turns into pigment that covers the page,
// deep enough in tone to stand out from it.
float4 paint(float3 light, float day) {
    float strong = max(light.r, max(light.g, light.b));
    float3 tone = saturate(light / max(strong, 1e-4));
    tone = pow(tone, 1.0 + 3.0 * min(tone.r, min(tone.g, tone.b)));
    tone *= min(1.0, 0.40 / max(dot(tone, float3(0.2126, 0.7152, 0.0722)), 1e-4));
    float cover = 1.0 - exp(-strong * 7.0);
    return float4(mix(light, tone * cover, day), cover * day);
}

Dot place(float3 p, float size, float3 color, constant Scene &s) {
    Dot out;
    out.day = s.look.x;
    out.position = s.projection * float4(p, 1);
    float pixels = size * s.forward.w / max(out.position.w, 0.1);
    // Grains smaller than a pixel fade instead of flickering.
    out.color = color * min(1.0, pixels * pixels / 2.2);
    out.size = clamp(pixels, 1.5, 60.0);
    return out;
}

// The core draws in as it falls asleep, and the logo inside it follows.
float logo_size(constant Scene &s) { return LOGO * mix(1.0, 0.80, s.phase.x); }

// The core. One body of grains that reshapes itself with the conversation.
vertex Dot core_grain(uint i [[vertex_id]], constant Scene &s [[buffer(0)]], constant uint &count [[buffer(1)]]) {
    float t = s.eye.w, asleep = s.phase.x, hearing = s.phase.y, thinking = s.phase.z, speaking = s.phase.w;
    float3 h = scatter(i);
    float3 d = direction(float(i), float(count));
    float swell = noise(d * 1.5 + float3(0, t * 0.24, 0));
    float fine = noise(d * 4.5 - float3(t * 0.5, 0, 0));

    float r = 1.0 + 0.07 * swell + 0.025 * fine;
    // Your voice arrives as rings that close in from both poles.
    r += hearing * (0.02 + s.sound.x * 0.17) * sin(abs(d.y) * 21.0 + t * 11.0) * (1.0 - 0.5 * abs(d.y));
    // Its own voice pushes ridges out.
    float ridge = max(0.0, noise(d * 2.4 + float3(t * 1.1, -t * 0.7, t * 0.4)));
    r += speaking * s.sound.y * (1.15 * ridge * ridge + 0.12 * fine);
    r = mix(r, 0.80 + 0.04 * swell, asleep);
    bool inside = i % 4u == 0u;
    float3 p = d * r * (inside ? pow(h.x, 0.8) * 0.92 : 1.0 - 0.05 * h.x * h.x);

    // Thinking unspools the sphere into three braided strands around a ring.
    float loose = smoothstep(h.y * 0.5, h.y * 0.5 + 0.5, thinking);
    float a = TAU * h.x + t * 0.8;
    float strand = floor(h.z * 3.0) / 3.0 * TAU + a * 2.0 - t * 1.4;
    float3 off = (scatter(i + 90000u) - 0.5) * (0.10 + 0.08 * h.y);
    float width = 0.27;
    float3 ring = float3((1.13 + width * cos(strand)) * cos(a), width * sin(strand), (1.13 + width * cos(strand)) * sin(a)) + off;
    ring.yz = spin(ring.yz, 0.42 + 0.12 * sin(t * 0.5));
    p = mix(p, ring, loose);

    // While connecting, the grains are still finding each other.
    float far = s.sound.z * (0.25 + 1.5 * h.y * h.y);
    p *= 1.0 + far;
    p.xz = spin(p.xz, t * 0.12 + far * 1.4);

    float3 color = mix(EMBER, GOLD, smoothstep(-0.7, 0.8, swell + p.y * 0.55 + loose * 0.6));
    color = mix(color, FROST, hearing * (0.55 + 0.4 * smoothstep(-0.2, 0.3, r - 1.0)));
    color = mix(color, float3(1.0, 0.80, 0.50), speaking * saturate((r - 1.12) * 2.2));
    float3 view = normalize(s.eye.xyz - p);
    float facing = dot(normalize(p), view);
    float rim = 0.45 + 0.55 * smoothstep(-0.8, 0.5, facing) + 1.5 * pow(1.0 - abs(facing), 3.0);
    // White-hot toward the middle, deep ember at the edge.
    float depth = length(p);
    color = inside ? mix(float3(1.0, 0.80, 0.52), EMBER, smoothstep(0.0, 0.75, depth)) : color;
    float light = (inside ? 0.46 * (1.0 - 0.75 * smoothstep(0.1, 0.9, depth)) : 0.27 * mix(1.0, rim, 1.0 - loose)) * (0.5 + 0.9 * h.z);
    light = mix(light, 0.17 * (0.5 + h.z), loose);
    light *= mix(1.0, 0.42, asleep) * (1.0 + speaking * s.sound.y * 0.9 + hearing * (s.sound.x * 0.4 - 0.25));
    // Grains thin out over the logo, so it reads as the thing they are wrapped around.
    float2 across = float2(dot(p, s.right.xyz), dot(p, s.up.xyz)) / logo_size(s);
    light *= mix(mix(0.18, 0.015, s.look.x), 1.0, smoothstep(0.75, 1.45, length(across * float2(1.15, 1.0))));
    return place(p, 0.013 + 0.017 * h.z * h.z, color * light, s);
}

// People walk all the way around the map, so there everything with a front turns to face them.
float facing_eye(float3 place, constant Scene &s) {
    float2 to = s.eye.xz - place.xz;
    return s.sound.w > 0.0 ? atan2(to.x, to.y) : 0.0;
}
// How an agent is turned right now. It sways so its icon stays readable, and spins once when it finishes.
float2 pose(Body body, constant Scene &s) {
    float flash = body.life.y;
    return float2(sin(body.life.z * 0.8 + body.life.w * 1.3) * 0.45 + flash * flash * TAU - facing_eye(body.place.xyz, s),
                  0.16 * sin(body.life.z * 0.5 + body.life.w));
}
float3 toWorld(float3 p, float2 turn) {
    p.yz = spin(p.yz, turn.y);
    p.xz = spin(p.xz, turn.x);
    return p;
}
float3 toMark(float3 p, float2 turn) {
    p.xz = spin(p.xz, -turn.x);
    p.yz = spin(p.yz, -turn.y);
    return p;
}

// Grains that live on each agent's icon. They are all there is of an agent that isn't installed.
vertex Dot agent_grain(uint i [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                       constant uint &count [[buffer(1)]], constant Body *bodies [[buffer(2)]],
                       constant float2 *points [[buffer(3)]]) {
    Body body = bodies[n];
    float t = s.eye.w, working = body.life.x, flash = body.life.y, presence = body.tint.w;
    float3 h = scatter(i + 40000u * (n + 1u));
    float3 fuzz = direction(float(i), float(count));
    float3 p = float3(points[i], (h.z * 2.0 - 1.0) * THICK) + fuzz * 0.02;
    // Work shows as grains lifting off. Finishing throws some of them outward.
    float life = fract(h.x + t * (0.22 + 0.2 * h.y));
    float rising = working * step(0.45, h.y);
    p += (fuzz * float3(0.5, 0.35, 0.8) + float3(0, 0.35, 0)) * life * rising * 0.9;
    if (i % 3u == 0u) p += fuzz * float3(1.0, 0.5, 1.0) * flash * (1.0 - flash) * 5.0 * h.z;

    float solid = smoothstep(0.55, 0.95, presence);
    float3 color = mix(float3(0.42, 0.52, 0.64), mix(body.tint.rgb, float3(1.0), 0.15 * h.z), smoothstep(0.2, 0.75, presence));
    float light = mix(0.10 + 0.22 * presence, 0.0, solid) * (0.55 + 0.9 * h.y);
    light += rising * (1.0 - life) * smoothstep(0.05, 0.25, life) * 0.55 + flash * (1.0 - flash) * 0.9;
    return place(body.place.xyz + toWorld(p, pose(body, s)) * body.place.w, 0.011 + 0.012 * h.z * h.z, color * light, s);
}

// Streams between the core and whoever is working, and between partners.
vertex Dot beam_grain(uint i [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                      constant Beam *beams [[buffer(1)]]) {
    Beam beam = beams[n];
    float3 h = scatter(i + 7000u * n);
    float u = fract(h.x + s.eye.w * (0.14 + 0.12 * h.y));
    if (i % 3u == 0u) u = 1.0 - u;
    float3 a = beam.from.xyz, b = beam.to.xyz, middle = (a + b) * 0.5;
    float3 bend = middle + normalize(middle + float3(0, 0.6, 0.9)) * length(b - a) * 0.22;
    float3 p = mix(mix(a, bend, u), mix(bend, b, u), u);
    float around = u * 15.0 + float(i % 2u) * 3.14159 - s.eye.w * 2.2;
    float3 along = normalize(b - a), side = normalize(cross(along, float3(0.1, 1, 0.2))), over = cross(along, side);
    p += (side * cos(around) + over * sin(around)) * (0.035 + 0.05 * h.z) * sin(u * 3.14159);
    float edge = smoothstep(0.10, 0.30, u) * smoothstep(1.0, 0.86, u);
    return place(p, 0.014 + 0.02 * h.z * h.z, mix(beam.start.rgb, beam.end.rgb, u) * edge * beam.from.w * 0.6, s);
}

vertex Dot dust_grain(uint i [[vertex_id]], constant Scene &s [[buffer(0)]]) {
    float3 h = scatter(i + 500000u);
    float t = s.eye.w;
    float3 p = float3(h.x * 22.0 - 11.0, h.y * 7.5 - 1.5, h.z * 14.0 - 10.0);
    p += float3(sin(t * 0.11 + h.y * 30.0), sin(t * 0.16 + h.x * 30.0), cos(t * 0.09 + h.z * 30.0)) * 0.3;
    float twinkle = 0.5 + 0.5 * sin(t * (0.4 + h.y) + h.x * 60.0);
    return place(p, 0.012 + 0.016 * h.x * h.x, mix(GOLD, FROST, h.z) * 0.22 * twinkle, s);
}

fragment float4 grain(Dot in [[stage_in]], float2 at [[point_coord]]) {
    float d = saturate(1.0 - length(at - 0.5) * 2.0);
    return paint(in.color * d * d * 1.8, in.day);
}

// A crown of fine strokes that carries the last two seconds of sound from the front around both sides.
struct Stroke { float4 position [[position]]; float3 color; float across; float day; };
vertex Stroke crown_stroke(uint v [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                           constant float2 *history [[buffer(1)]]) {
    const float strokes = 180.0;
    float a = (float(n) + 0.5) / strokes * TAU;
    float away = abs(a - 3.14159265) / 3.14159265;     // 0 at the front, 1 behind
    float2 heard = history[min(int(away * float(SAMPLES)), SAMPLES - 1)];
    float loud = max(heard.x, heard.y);
    float height = 0.012 + loud * loud * 0.34 * (0.55 + 0.45 * sin(a * 47.0) * sin(a * 31.0)) * (1.0 - 0.45 * away);
    float radius = 1.62 + 0.02 * sin(a * 3.0 + s.eye.w * 0.6);
    float3 base = float3(-sin(a) * radius, 0, -cos(a) * radius);
    base.yz = spin(base.yz, 0.10);
    base.xy = spin(base.xy, 0.05 * sin(s.eye.w * 0.21));
    float4 top = s.projection * float4(base + float3(0, height, 0), 1);
    float4 low = s.projection * float4(base - float3(0, height, 0), 1);
    float side = (v & 1u) ? 1.0 : -1.0;
    Stroke out;
    out.position = v < 2u ? top : low;
    out.position.x += side * 1.3 / (s.forward.w * s.right.w) * out.position.w;
    out.across = side;
    out.day = s.look.x;
    float awake = 1.0 - 0.8 * s.phase.x;
    out.color = mix(GOLD, FROST, saturate(heard.x / max(loud, 0.001))) * (0.10 + loud * 0.42) * (1.0 - 0.7 * away) * awake;
    return out;
}
fragment float4 crown(Stroke in [[stage_in]]) { return paint(in.color * (1.0 - in.across * in.across), in.day); }

// Everything behind the grains: dusk, haze and dark water that moves with the sound.
struct Screen { float4 position [[position]]; float2 at; };
vertex Screen cover(uint v [[vertex_id]]) {
    float2 p = float2((v << 1) & 2, v & 2);
    Screen out;
    out.position = float4(p * 2.0 - 1.0, 0, 1);
    out.at = float2(p.x, 1.0 - p.y);
    return out;
}
float3 dusk(float3 d, float day) {
    float y = d.y;
    float3 color = mix(float3(0.066, 0.022, 0.042), float3(0.012, 0.026, 0.062), smoothstep(-0.03, 0.20, y));
    color = mix(color, float3(0.004, 0.011, 0.030), smoothstep(0.14, 0.55, y));
    float3 noon = mix(float3(0.93, 0.835, 0.77), float3(0.86, 0.88, 0.915), smoothstep(-0.03, 0.22, y));
    return mix(color, mix(noon, float3(0.77, 0.845, 0.935), smoothstep(0.16, 0.65, y)), day);
}
// A glow adds to the dark. By day it tints what it falls on.
float3 lit(float3 base, float3 glow, float day) {
    float strong = max(glow.r, max(glow.g, glow.b));
    float3 tint = mix(float3(1), glow / max(strong, 1e-4), (1.0 - exp(-strong * 2.6)) * 0.72);
    return mix(base + glow, base * tint, day);
}
float halo(float3 from, float3 d, float3 center, float size) {
    float3 to = center - from;
    float along = max(dot(to, d), 0.0);
    float gap = length(to - d * along) / size;
    return 1.0 / (1.0 + gap * gap * 2.2);
}
float3 glows(float3 from, float3 d, constant Scene &s, constant Body *bodies) {
    float loud = s.phase.y * s.sound.x + s.phase.w * s.sound.y;
    float3 tone = mix(mix(EMBER, GOLD, 0.35), FROST, s.phase.y * 0.8);
    float near = halo(from, d, float3(0), 1.15);
    float3 color = tone * near * near * mix(0.20 + 0.30 * loud, 0.06, s.phase.x);
    for (int n = 0; n < 5; n++) {
        Body b = bodies[n];
        float g = halo(from, d, b.place.xyz, b.place.w * 1.3);
        color += b.tint.rgb * g * g * (0.05 + 0.15 * b.life.x + 0.4 * b.life.y) * b.tint.w;
    }
    return color;
}
fragment float4 backdrop(Screen in [[stage_in]], constant Scene &s [[buffer(0)]], constant Body *bodies [[buffer(1)]],
                         constant float2 *history [[buffer(2)]]) {
    float2 ndc = float2(in.at.x * 2.0 - 1.0, 1.0 - in.at.y * 2.0);
    float3 eye = s.eye.xyz;
    float t = s.eye.w, day = s.look.x;
    float3 d = normalize(s.forward.xyz + s.right.xyz * ndc.x * s.right.w + s.up.xyz * ndc.y * s.up.w);
    float haze = noise(float3(d.xy * 2.6, t * 0.03)) + 0.5 * noise(float3(d.xy * 6.0 + 4.0, t * 0.04));
    // The map looks down from higher up, where the band of dusk along the horizon would fill the sky.
    float3 sky = s.sound.w > 0.0 ? float3(d.x, abs(d.y) * 2.4 + 0.05, d.z) : d;
    float3 color = lit(dusk(sky, day) * (1.0 + mix(0.28, 0.022, day) * haze), glows(eye, d, s, bodies), day);
    if (d.y < -0.001) {
        float reach = (WATER - eye.y) / d.y;
        float3 hit = eye + d * reach;
        float r = length(hit.xz);
        float2 out = hit.xz / max(r, 0.001);
        // Sound leaves the core and crosses the water, so older sound is further out.
        float place = clamp((r - 0.4) * 9.0, 0.0, float(SAMPLES - 2));
        float2 now = mix(history[int(place)], history[int(place) + 1], fract(place));
        float wave = max(now.x, now.y) * smoothstep(0.2, 1.2, r) / (1.0 + r * 0.25);
        float slope = wave * 0.34 * cos(r * 8.5 - t * 9.0) + 0.012 * cos(r * 5.0 - t * 1.6);
        float2 chop = float2(noise(float3(hit.xz * 1.7, t * 0.5)), noise(float3(hit.zx * 1.7 + 9.0, t * 0.5))) * 0.045;
        float3 normal = normalize(float3(-out.x * slope + chop.x, 1.0, -out.y * slope + chop.y));
        float3 bounce = reflect(d, normal);
        bounce.y = abs(bounce.y);
        float shine = 0.30 + 0.70 * pow(1.0 - saturate(dot(-d, normal)), 3.0);
        float3 water = mix(float3(0.002, 0.007, 0.018) + dusk(bounce, 0.0) * 0.8 * shine,
                           mix(float3(0.40, 0.52, 0.64), dusk(bounce, 1.0), 0.35 + 0.65 * shine), day);
        water = lit(water, glows(hit, bounce, s, bodies) * 2.6 * shine, day);
        color = mix(color, water, smoothstep(40.0, 14.0, reach));
    }
    return float4(color, 1);
}

// The official icons as solid objects. The flat icon's distance field is given depth and a soft edge.
struct Face { float4 position [[position]]; float3 world; uint n [[flat]]; };
vertex Face mark_face(uint v [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                      constant Body *bodies [[buffer(1)]]) {
    float2 corner = float2(v & 1u, v >> 1u) * 2.0 - 1.0;
    Face out;
    out.world = bodies[n].place.xyz + (s.right.xyz * corner.x + s.up.xyz * corner.y) * bodies[n].place.w * 1.6;
    out.position = s.projection * float4(out.world, 1);
    out.n = n;
    return out;
}
constexpr sampler icon_sampler(filter::linear, address::clamp_to_edge);
float2 icon_place(float2 p) { return float2(p.x, -p.y) / (2.0 * REACH) + 0.5; }
float icon_shape(float3 p, texture2d_array<float> icons, uint n) {
    float2 held = clamp(p.xy, -REACH * 0.98, REACH * 0.98);
    float flat_distance = icons.sample(icon_sampler, icon_place(held), n).a + length(p.xy - held);
    float2 w = float2(flat_distance, abs(p.z) - THICK) + BEVEL;
    return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - BEVEL;
}
fragment float4 mark(Face in [[stage_in]], constant Scene &s [[buffer(0)]], constant Body *bodies [[buffer(1)]],
                     texture2d_array<float> icons [[texture(0)]]) {
    Body body = bodies[in.n];
    uint form = uint(body.life.w);
    float solid = smoothstep(0.55, 0.95, body.tint.w);
    if (solid < 0.01) discard_fragment();
    float2 turn = pose(body, s);
    float size = body.place.w;
    float3 from = toMark((s.eye.xyz - body.place.xyz) / size, turn);
    float3 ray = normalize(toMark(in.world - s.eye.xyz, turn));
    // Only the sphere around the icon needs searching.
    float middle = -dot(from, ray), reach = 1.55 * 1.55 - (dot(from, from) - middle * middle);
    if (reach <= 0.0) discard_fragment();
    float t = middle - sqrt(reach), end = middle + sqrt(reach);
    float pixel = middle * size / (s.forward.w * size);   // One screen pixel, measured at the icon
    float closest = 1e3, at = t;
    for (int i = 0; i < 56 && t < end; i++) {
        float d = icon_shape(from + ray * t, icons, form);
        if (d < closest) { closest = d; at = t; }
        if (d < 0.0008) break;
        t += max(d * 0.85, 0.002);
    }
    float cover = 1.0 - smoothstep(0.0, pixel * 1.4, closest);
    if (cover <= 0.0) discard_fragment();

    float3 p = from + ray * at;
    float2 e = float2(0.006, 0);
    float3 normal = normalize(float3(
        icon_shape(p + e.xyy, icons, form) - icon_shape(p - e.xyy, icons, form),
        icon_shape(p + e.yxy, icons, form) - icon_shape(p - e.yxy, icons, form),
        icon_shape(p + e.yyx, icons, form) - icon_shape(p - e.yyx, icons, form)));
    // Just inside the outline, so the artwork's own antialiasing never tints the sides.
    float2 inward = p.xy - normal.xy * 0.03;
    float3 albedo = icons.sample(icon_sampler, icon_place(inward), form).rgb;

    // On a light page the white marks wear black, as their makers draw them there.
    float day = s.look.x;
    float3 noon = mix(albedo, float3(0.014, 0.016, 0.022), smoothstep(0.45, 0.80, min(albedo.r, min(albedo.g, albedo.b))));

    // White reflects far more than any color here, and would drown its own shading in glow.
    albedo *= mix(1.0, 0.66, smoothstep(0.55, 1.0, min(albedo.r, min(albedo.g, albedo.b))));

    float3 n = toWorld(normal, turn), view = -normalize(toWorld(ray, turn));
    float3 to_core = normalize(-body.place.xyz);
    float loud = s.phase.y * s.sound.x + s.phase.w * s.sound.y;
    float3 warm = mix(mix(EMBER, GOLD, 0.5), FROST, s.phase.y * 0.8) * mix(0.9 + 1.4 * loud, 0.35, s.phase.x);
    float key = saturate(dot(n, normalize(float3(-0.35, 0.75, 0.75))));
    float front = saturate(dot(n, view));
    float edge = pow(1.0 - front, 4.0);
    float3 color = albedo * (0.10 + 0.52 * key * key + 0.16 * front);
    color += albedo * warm * saturate(dot(n, to_core)) * 0.50;
    color += dusk(reflect(-view, n), 0.0) * (0.12 + 4.0 * edge) + warm * edge * 0.08;
    float3 bisector = normalize(normalize(float3(-0.35, 0.75, 0.75)) + view);
    float sparkle = pow(saturate(dot(n, bisector)), 70.0);
    color += sparkle * 0.22;
    noon = noon * (0.56 + 0.44 * key + 0.10 * front) + noon * warm * saturate(dot(n, to_core)) * 0.18
         + dusk(reflect(-view, n), 1.0) * (0.03 + 0.40 * edge) + sparkle * 0.35;
    color = mix(color, noon, day);
    // A band of light crosses the icon while its agent works.
    float band = p.x * 0.8 + p.y * 0.5 - (fract(s.eye.w * 0.45 + body.life.w * 0.2) * 5.0 - 2.5);
    color += albedo * exp(-band * band * 14.0) * body.life.x * 0.5;
    color *= 1.0 + 0.12 * body.life.x + mix(1.2, 0.35, day) * body.life.y;
    float alpha = cover * solid;
    return float4(color * alpha, alpha);
}

// The ctxfile logo at the heart of the core: a page with its corner turned down. These are the lines of
// logo-mark.svg, measured from the middle of the mark, whose height spans -1 to 1.
constant float2 PAGE[5] = { float2(-0.618, 0.882), float2(0.206, 0.882), float2(0.618, 0.471), float2(0.618, -0.882), float2(-0.618, -0.882) };
constant float2 FOLD = float2(0.206, 0.471);
float line_distance(float2 p, float2 a, float2 b) {
    float2 along = b - a;
    return length(p - a - along * saturate(dot(p - a, along) / dot(along, along)));
}
float logo_shape(float3 p) {
    float d = min(line_distance(p.xy, PAGE[1], FOLD), line_distance(p.xy, FOLD, PAGE[2]));
    for (int i = 0; i < 5; i++) d = min(d, line_distance(p.xy, PAGE[i], PAGE[(i + 1) % 5]));
    d = min(d - 0.118, length(p.xy - float2(-0.029, -0.235)) - 0.247);
    float2 w = float2(d, abs(p.z) - 0.13) + 0.03;
    return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - 0.03;
}
vertex Face logo_face(uint v [[vertex_id]], constant Scene &s [[buffer(0)]]) {
    float2 corner = float2(v & 1u, v >> 1u) * 2.0 - 1.0;
    Face out;
    out.world = (s.right.xyz * corner.x + s.up.xyz * corner.y) * logo_size(s) * 1.4;
    out.position = s.projection * float4(out.world, 1);
    out.n = 0;
    return out;
}
fragment float4 logo(Face in [[stage_in]], constant Scene &s [[buffer(0)]]) {
    float t = s.eye.w, loud = s.phase.y * s.sound.x + s.phase.w * s.sound.y;
    float2 turn = float2(0.34 * sin(t * 0.5) - facing_eye(float3(0), s), 0.10 * sin(t * 0.37 + 1.0));
    float3 from = toMark(s.eye.xyz / logo_size(s), turn), ray = normalize(toMark(in.world - s.eye.xyz, turn));
    float middle = -dot(from, ray), reach = 1.3 * 1.3 - (dot(from, from) - middle * middle);
    if (reach <= 0.0) discard_fragment();
    float along = middle - sqrt(reach), end = middle + sqrt(reach), pixel = middle / s.forward.w;
    float closest = 1e3, at = along;
    for (int i = 0; i < 56 && along < end; i++) {
        float d = logo_shape(from + ray * along);
        if (d < closest) { closest = d; at = along; }
        if (d < 0.0008) break;
        along += max(d, 0.002);
    }
    float cover = 1.0 - smoothstep(0.0, pixel * 1.4, closest);
    if (cover <= 0.0) discard_fragment();
    float3 p = from + ray * at;
    float2 e = float2(0.006, 0);
    float3 normal = normalize(float3(
        logo_shape(p + e.xyy) - logo_shape(p - e.xyy),
        logo_shape(p + e.yxy) - logo_shape(p - e.yxy),
        logo_shape(p + e.yyx) - logo_shape(p - e.yyx)));
    float3 n = toWorld(normal, turn);
    float key = saturate(dot(n, normalize(float3(-0.35, 0.75, 0.75))));
    // Metal just out of the fire: white-gold on its face, ember down its sides. Brighter as the talk gets louder.
    float cool = s.phase.y * 0.75, face = smoothstep(0.35, 0.95, abs(normal.z));
    float3 hot = mix(mix(GOLD, float3(1.0, 0.76, 0.46), 0.55 + 0.45 * p.y), float3(0.50, 0.74, 1.0), cool);
    float3 side = mix(EMBER, FROST * 0.8, cool);
    float3 color = mix(side * (0.16 + 0.5 * key), hot * (0.34 + 0.26 * key), face) * (1.0 + 0.45 * loud);
    color *= mix(1.0, 0.5, s.phase.x);
    // By day it is the solid middle of the core: enamel in the core's own color.
    float3 enamel = mix(float3(0.80, 0.125, 0.018), float3(0.020, 0.16, 0.62), s.phase.y);
    float3 noon = enamel * mix(0.42 + 0.30 * key, 0.74 + 0.40 * key, face) + pow(key, 24.0) * 0.10;
    color = mix(color, noon, s.look.x);
    float alpha = cover * (1.0 - s.sound.z);
    return float4(color * alpha, alpha);
}

// Bloom and final grade.
constexpr sampler linear_clamp(filter::linear, address::clamp_to_edge);
fragment float4 bright(Screen in [[stage_in]], constant float &day [[buffer(0)]], texture2d<float> scene [[texture(0)]]) {
    float3 c = scene.sample(linear_clamp, in.at).rgb;
    float most = max(c.r, max(c.g, c.b));
    // By day it is color that spreads: what a pigment takes out of the white around it.
    float3 taken = most - c;
    taken *= smoothstep(0.16, 0.60, max(taken.r, max(taken.g, taken.b)));
    return float4(mix(c * smoothstep(0.10, 0.75, most), taken, day), 1);
}
fragment float4 grade(Screen in [[stage_in]], constant float &day [[buffer(0)]], texture2d<float> scene [[texture(0)]],
                      texture2d<float> soft [[texture(1)]], texture2d<float> wide [[texture(2)]]) {
    float3 plain = scene.sample(linear_clamp, in.at).rgb;
    float3 near = soft.sample(linear_clamp, in.at).rgb, far = wide.sample(linear_clamp, in.at).rgb;
    float3 c = plain + near * 0.60 + far * 0.80;
    c = c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14);
    c = mix(c, saturate(plain * (1.0 - near * 0.10 - far * 0.42)), day);
    float2 v = in.at - 0.5;
    c *= 1.0 - dot(v, v) * mix(0.35, 0.10, day);
    // Dither hides banding in the dark gradients.
    float2 px = in.position.xy;
    float n = fract(52.9829189 * fract(dot(px, float2(0.06711056, 0.00583715))));
    return float4(c + (n - 0.5) / 340.0, 1);
}
"""
