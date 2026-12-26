// Added to voiceShaders, whose light, icons, core and water the map shares.
let mapShaders = """

struct Item {
    float4 place;    // xyz, size
    float4 tint;     // rgb, light
    float4 life;     // kind, seed, waiting, chosen
};
struct Link {
    float4 from;     // xyz, light
    float4 to;       // xyz, flow
    float4 start;    // rgb, how much of the line its first end covers
    float4 end;
};
constant float PROJECT = 1.0, DECISION = 3.0, FACT = 4.0, TASK = 5.0, RING = 8.0;

// Things further away than what is in view sink into the dusk.
float depth_light(float w, constant Scene &s) { return smoothstep(2.3, 0.75, w / s.sound.w) * 0.85 + 0.15; }

// Projects and threads. Small bodies made of the same grains as the core, and a project carries a ring.
vertex Dot ball_grain(uint i [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                      constant uint &count [[buffer(1)]], constant Item *items [[buffer(2)]]) {
    Item item = items[n];
    float t = s.eye.w, size = item.place.w, seed = item.life.y;
    float3 h = scatter(i + uint(seed) * 977u);
    float3 d = direction(float(i), float(count));
    float swell = noise(d * 1.7 + float3(seed * 3.1, t * 0.22, 0));
    bool inside = i % 3u == 0u, ring = item.life.x == PROJECT && i % 4u == 1u;
    float3 p = d * (1.0 + 0.10 * swell) * (inside ? pow(h.x, 0.7) * 0.85 : 1.0 - 0.06 * h.x);
    p.xz = spin(p.xz, t * 0.16 + seed);
    if (ring) {
        float a = TAU * h.x + t * 0.22;
        p = float3(cos(a), 0.05 * (h.y - 0.5), sin(a)) * (1.62 + 0.16 * (h.z - 0.5));
        p.yz = spin(p.yz, 0.34 + 0.18 * sin(seed * 1.9));
        p.xy = spin(p.xy, 0.26 * cos(seed * 2.7));
    }
    float3 world = item.place.xyz + p * size;
    float3 view = normalize(s.eye.xyz - world);
    float facing = dot(normalize(p), view);
    float rim = 0.40 + 0.60 * smoothstep(-0.8, 0.5, facing) + 1.2 * pow(1.0 - abs(facing), 3.0);
    // The side toward the core catches its light.
    float lit = 0.72 + 0.5 * saturate(dot(normalize(p), normalize(-item.place.xyz)));
    float3 color = inside ? mix(float3(1.0, 0.86, 0.66), item.tint.rgb, smoothstep(0.0, 0.8, length(p))) : item.tint.rgb;
    float light = (ring ? 0.26 : inside ? 0.30 : 0.26 * rim * lit) * (0.45 + 0.9 * h.z) * (1.0 + 0.8 * item.life.w);
    Dot out = place(world, (0.0065 + 0.011 * h.z * h.z) * mix(0.62, 1.2, smoothstep(0.08, 0.30, size)), color * light * item.tint.w, s);
    out.color *= depth_light(out.position.w, s);
    return out;
}

// Decisions, facts and tasks. Each has its own shape, so color is never the only difference.
struct Sign { float4 position [[position]]; float2 at; float4 tint; float4 life [[flat]]; };
vertex Sign sign_face(uint v [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                      constant Item *items [[buffer(2)]]) {
    Item item = items[n];
    Sign out;
    out.at = (float2(v & 1u, v >> 1u) * 2.0 - 1.0) * 3.2;
    float3 world = item.place.xyz + (s.right.xyz * out.at.x + s.up.xyz * out.at.y) * item.place.w;
    out.position = s.projection * float4(world, 1);
    out.tint = item.tint;
    // Up close the glow would drown the shape.
    float pixels = item.place.w * s.forward.w / max(out.position.w, 0.1);
    out.tint.w *= depth_light(out.position.w, s) * mix(1.0, 0.45, smoothstep(14.0, 70.0, pixels));
    out.life = item.life;
    return out;
}
fragment float4 sign(Sign in [[stage_in]], constant Scene &s [[buffer(0)]]) {
    float2 p = in.at;
    float r = length(p), t = s.eye.w, kind = in.life.x, soft = fwidth(p.x) * 1.2;
    float3 color = float3(0);
    if (kind == FACT) {
        // A star, with a slow twinkle of its own.
        float twinkle = 0.85 + 0.15 * sin(t * 1.3 + in.life.y * 2.4);
        float2 a = abs(p);
        float flare = exp(-a.x * 11.0 - a.y * 1.7) + exp(-a.y * 11.0 - a.x * 1.7);
        color = in.tint.rgb * (exp(-r * r * 4.0) * 0.8 + flare * 0.7 * twinkle) + exp(-r * r * 15.0) * 0.9;
    } else if (kind == DECISION) {
        // A cut stone. Its facets catch the light in turn.
        float turn = t * 0.5 + in.life.y;
        float edge = abs(p.x) * 1.28 + abs(p.y - 0.18) * (p.y > 0.18 ? 1.75 : 0.92) - 1.12;
        float inside = 1.0 - smoothstep(-soft, soft, edge);
        float facet = p.y > 0.18 ? 0.75 + 0.25 * sin(turn + p.x * 3.0) : (p.x + 0.3 * sin(turn) > 0.0 ? 0.30 : 0.55);
        float line = 1.0 - smoothstep(0.0, 0.10 + soft, abs(edge + 0.06));
        color = in.tint.rgb * (inside * facet * 0.8 + line * 0.7) + exp(-r * r * 1.6) * in.tint.rgb * 0.14;
    } else if (kind == TASK) {
        // An open ring. It closes when the work is done, and then it leaves the map.
        float a = atan2(p.y, p.x) + t * 0.6 + in.life.y;
        float gap = smoothstep(0.55, 0.75, abs(fract(a / TAU) * 2.0 - 1.0) * 1.35);
        float band = 1.0 - smoothstep(0.13, 0.13 + soft, abs(r - 0.92));
        color = in.tint.rgb * (band * (1.0 - gap * 0.92) * 0.95 + exp(-r * r * 14.0) * 0.7);
    } else {
        // Drawn around what is chosen.
        float a = atan2(p.y, p.x) / TAU + t * 0.03;
        float band = 1.0 - smoothstep(soft * 0.6, soft * 1.6, abs(r - 1.0));
        color = in.tint.rgb * band * smoothstep(0.03, 0.12, abs(fract(a * 3.0) - 0.5));
    }
    // Waiting for the person: a ripple that keeps asking.
    float wave = fract(t * 0.45 + in.life.y * 0.37);
    color += in.life.z * EMBER * 1.3 * (1.0 - smoothstep(0.05, 0.05 + soft, abs(r - 1.1 - wave * 1.8))) * (1.0 - wave);
    return paint(color * in.tint.w, s.look.x);
}

float3 link_point(Link link, float u) {
    float3 a = link.from.xyz, b = link.to.xyz, middle = (a + b) * 0.5;
    float3 bend = middle + normalize(middle * float3(1, 0.4, 1) + float3(0.01, 0.35, 0)) * length(b - a) * 0.16;
    u = mix(link.start.w, 1.0 - link.end.w, u);
    return mix(mix(a, bend, u), mix(bend, b, u), u);
}
vertex Stroke link_stroke(uint v [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                          constant Link *links [[buffer(1)]]) {
    Link link = links[n];
    float u = float(v >> 1u) / 23.0, side = (v & 1u) ? 1.0 : -1.0;
    float4 here = s.projection * float4(link_point(link, u), 1), next = s.projection * float4(link_point(link, u + 0.02), 1);
    float2 shape = float2(s.right.w, s.up.w);
    float2 along = (next.xy / max(next.w, 0.05) - here.xy / max(here.w, 0.05)) * shape;
    float2 across = float2(-along.y, along.x) / max(length(along), 1e-5);
    float width = 1.3 + 0.9 * link.to.w;
    Stroke out;
    out.position = here;
    out.position.xy += across * side * width / (s.forward.w * shape) * here.w;
    out.across = side;
    out.day = s.look.x;
    float ends = smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.88, u) * 0.7 + 0.3;
    out.color = here.w < 0.1 ? float3(0) : mix(link.start.rgb, link.end.rgb, u) * link.from.w * ends * 0.42 * depth_light(here.w, s);
    return out;
}
// Grains that travel along the links of whatever is chosen, from where it came from to where it went.
vertex Dot link_grain(uint i [[vertex_id]], uint n [[instance_id]], constant Scene &s [[buffer(0)]],
                      constant Link *links [[buffer(1)]]) {
    Link link = links[n];
    float3 h = scatter(i + 3100u * n);
    float u = fract(h.x + s.eye.w * (0.10 + 0.10 * h.y));
    float far = length(link.to.xyz - link.from.xyz);
    // Short links carry fewer, so they don't turn into a cloud.
    if (h.y > far * 0.55 + 0.12) link.to.w = 0.0;
    float3 p = link_point(link, u) + (h - 0.5) * min(0.035, far * 0.05);
    float edge = smoothstep(0.0, 0.15, u) * smoothstep(1.0, 0.85, u);
    return place(p, 0.007 + 0.010 * h.z * h.z, mix(link.start.rgb, link.end.rgb, u) * edge * link.to.w * 0.75, s);
}
"""
