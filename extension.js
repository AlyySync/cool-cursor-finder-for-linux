import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Two lone Ctrl taps within this window trigger the finder
const DOUBLE_TAP_MS = 400;
const DURATION_MS = 1100;

// Each design is drawn in one GPU
// fragment shader, so each frame costs only a few uniform updates.
const DECL = `
uniform vec2 center;
uniform vec2 size;
uniform float t;
uniform float maxr;
uniform float aa;
uniform vec2 src;
uniform vec3 body;
uniform float layer;

float ease(float x) { float k = 1.0 - x; return 1.0 - k * k * k; }

float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 q) {
    vec2 i = floor(q), f = fract(q);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

// antialiased band of half-width hw around distance 0
float band(float dist, float hw) {
    return clamp((hw - abs(dist)) / aa + 0.5, 0.0, 1.0);
}

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}

float hexd(vec2 p, float r) {
    vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
    p = abs(p);
    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
}

vec4 over(vec4 dst, vec3 rgb, float a) {
    return vec4(rgb * a, a) + dst * (1.0 - a);
}
`;

const NEON = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);

// 1) spotlight closing in on the cursor
float close = ease(clamp(t / 0.55, 0.0, 1.0));
float hole = maxr * (1.0 - close) + 110.0 * close;
float dim = 0.6 * (t < 0.6 ? 1.0 : 1.0 - (t - 0.6) / 0.4);
c = over(c, vec3(0.0, 0.0, 0.05), smoothstep(hole * 0.75, hole * 1.25, d) * dim);

// 2) three neon rings collapsing one after another
if (d < 320.0) {
    for (int i = 0; i < 3; i++) {
        float fi = float(i);
        vec3 col = i == 0 ? vec3(0.0, 0.95, 1.0)
                 : (i == 1 ? vec3(1.0, 0.2, 0.85) : vec3(0.55, 0.35, 1.0));
        float local = clamp((t - fi * 0.12) / 0.6, 0.0, 1.0);
        if (local > 0.0 && local < 1.0) {
            float r = 260.0 * (1.0 - ease(local)) + 28.0;
            float al = sin(local * 3.14159265);
            c = over(c, col, 0.18 * al * band(d - r, 9.0));
            c = over(c, col, 0.95 * al * band(d - r, 1.5));
        }
    }

    // 3) rotating reticle that locks on
    float lock = ease(clamp(t / 0.7, 0.0, 1.0));
    float fade = t < 0.75 ? 1.0 : 1.0 - (t - 0.75) / 0.25;
    float rot = (1.0 - lock) * 4.71238898;
    float inner = 40.0 * (1.0 - lock) + 14.0;
    float outer = inner + 22.0;
    float sd = 1e6;
    for (int k = 0; k < 4; k++) {
        float a = rot + float(k) * 1.57079633;
        vec2 dir = vec2(cos(a), sin(a));
        sd = min(sd, seg(p, center + dir * inner, center + dir * outer));
    }
    c = over(c, vec3(1.0), 0.25 * fade * band(sd, 4.5));
    c = over(c, vec3(0.0, 0.95, 1.0), 0.95 * fade * band(sd, 1.75));

    // 4) flash pulse on lock
    if (t > 0.55) {
        float q = (t - 0.55) / 0.45;
        float pr = 20.0 + 90.0 * ease(q);
        float w = 4.0 * (1.0 - q) + 0.5;
        c = over(c, vec3(1.0), 0.8 * (1.0 - q) * band(d - pr, w * 0.5));
    }
}

`;

// Green radar: sweeping beam, range rings and sonar pings
const SONAR = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);
vec3 g = vec3(0.2, 1.0, 0.45);
float fade = t < 0.7 ? 1.0 : 1.0 - (t - 0.7) / 0.3;
float grow = ease(clamp(t / 0.35, 0.0, 1.0));
c = over(c, vec3(0.0, 0.03, 0.01), 0.55 * fade * smoothstep(170.0 * grow, 260.0 * grow + 1.0, d));
if (d < 300.0) {
    float R = 220.0 * grow;
    float inside = 1.0 - smoothstep(R - 2.0, R, d);
    c = over(c, vec3(0.0, 0.08, 0.03), 0.6 * fade * inside);
    float ang = atan(p.y - center.y, p.x - center.x);
    float diff = mod(t * 12.5663706 - ang, 6.2831853);
    c = over(c, g, 0.5 * fade * exp(-diff * 3.0) * inside);
    for (int i = 1; i <= 3; i++)
        c = over(c, g, 0.35 * fade * band(d - R * float(i) / 3.0, 0.6));
    vec2 q = abs(p - center);
    c = over(c, g, 0.25 * fade * inside * max(band(q.x, 0.5), band(q.y, 0.5)));
    for (int i = 0; i < 3; i++) {
        float local = clamp((t - float(i) * 0.22) / 0.55, 0.0, 1.0);
        if (local > 0.0 && local < 1.0) {
            float r = 240.0 * ease(local);
            c = over(c, g, 0.2 * (1.0 - local) * band(d - r, 8.0));
            c = over(c, vec3(0.7, 1.0, 0.8), 0.9 * (1.0 - local) * band(d - r, 1.5));
        }
    }
    float blink = 0.6 + 0.4 * sin(t * 40.0);
    c = over(c, vec3(0.7, 1.0, 0.8), fade * blink * band(d, 5.0));
    c = over(c, g, 0.3 * fade * band(d, 14.0));
}
`;

// Sniper HUD: crosshair lines slide in from the edges, corner brackets lock on
const CROSSHAIR = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 v = p - center;
float d = length(v);
vec4 c = vec4(0.0);
vec3 red = vec3(1.0, 0.22, 0.15);
float fade = t < 0.75 ? 1.0 : 1.0 - (t - 0.75) / 0.25;
float lock = ease(clamp(t / 0.6, 0.0, 1.0));
c = over(c, vec3(0.05, 0.0, 0.0), 0.4 * fade * smoothstep(120.0, 400.0, d));
float inner = mix(maxr, 46.0, lock);
float lines = band(v.y, 0.9) * smoothstep(inner, inner + 2.0, abs(v.x))
            + band(v.x, 0.9) * smoothstep(inner, inner + 2.0, abs(v.y));
c = over(c, red, 0.85 * fade * clamp(lines, 0.0, 1.0));
if (d < 400.0) {
    float s = mix(220.0, 30.0, lock);
    float a = (1.0 - lock) * 0.78539816;
    vec2 q = abs(mat2(cos(a), -sin(a), sin(a), cos(a)) * v);
    float edge = max(q.x, q.y) - s;
    float corner = step(s * 0.55, min(q.x, q.y));
    c = over(c, red, 0.25 * fade * corner * band(edge, 5.0));
    c = over(c, vec3(1.0, 0.5, 0.4), 0.95 * fade * corner * band(edge, 1.25));
    for (int k = 0; k < 24; k++) {
        float ta = float(k) * 0.26179939 + t * 2.0;
        vec2 dir = vec2(cos(ta), sin(ta));
        float tick = band(seg(p, center + dir * 58.0, center + dir * 64.0), 0.8);
        c = over(c, red, 0.6 * fade * lock * tick);
    }
    float pulse = t > 0.6 ? (1.0 - (t - 0.6) / 0.4) : 0.0;
    c = over(c, red, 0.5 * pulse * band(d - (6.0 + 60.0 * (1.0 - pulse)), 1.5));
    c = over(c, vec3(1.0, 0.85, 0.8), fade * band(d, 2.5));
}
`;

// Golden honeycomb: three hexagons spin in opposite directions and snap shut
const HEXAGON = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 v = p - center;
float d = length(v);
vec4 c = vec4(0.0);
float fade = t < 0.7 ? 1.0 : 1.0 - (t - 0.7) / 0.3;
float close = ease(clamp(t / 0.6, 0.0, 1.0));
c = over(c, vec3(0.04, 0.02, 0.0), 0.5 * fade * smoothstep(90.0, 300.0 * (1.0 - close) + 160.0, d));
if (d < 420.0) {
    for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float local = ease(clamp((t - fi * 0.08) / 0.6, 0.0, 1.0));
        float r = mix(300.0 - fi * 40.0, 22.0 + fi * 14.0, local);
        float dirn = (i == 1) ? -1.0 : 1.0;
        float a = dirn * (1.0 - local) * 3.14159265;
        vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * v;
        vec3 col = i == 0 ? vec3(1.0, 0.75, 0.15) : (i == 1 ? vec3(1.0, 0.45, 0.05) : vec3(1.0, 0.92, 0.55));
        float h = hexd(q, r);
        c = over(c, col, 0.2 * fade * band(h, 7.0));
        c = over(c, col, 0.95 * fade * band(h, 1.4));
    }
    if (t > 0.55) {
        float q = (t - 0.55) / 0.45;
        float h = hexd(v, 30.0 + 140.0 * ease(q));
        c = over(c, vec3(1.0, 0.85, 0.4), 0.7 * (1.0 - q) * band(h, 2.5 * (1.0 - q) + 0.5));
    }
    c = over(c, vec3(1.0, 0.9, 0.6), fade * band(hexd(v, 4.0), 2.0));
}
`;

// Supernova: colourful sparks spiral in, then the cursor bursts into light rays
const NOVA = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 v = p - center;
float d = length(v);
vec4 c = vec4(0.0);
float fade = t < 0.75 ? 1.0 : 1.0 - (t - 0.75) / 0.25;
c = over(c, vec3(0.02, 0.0, 0.05), 0.5 * fade * smoothstep(100.0, 380.0, d));
if (d < 420.0) {
    float pull = ease(clamp(t / 0.55, 0.0, 1.0));
    for (int k = 0; k < 16; k++) {
        float fk = float(k);
        float r = mix(320.0 + 30.0 * mod(fk, 3.0), 0.0, pull);
        float a = fk * 0.39269908 + pull * 4.0;
        vec2 sp = center + vec2(cos(a), sin(a)) * r;
        float sd = distance(p, sp);
        vec3 col = 0.5 + 0.5 * cos(6.2831853 * (fk / 16.0 + vec3(0.0, 0.33, 0.67)));
        float vis = 1.0 - smoothstep(0.85, 1.0, pull);
        c = over(c, col, 0.35 * vis * band(sd, 7.0));
        c = over(c, mix(col, vec3(1.0), 0.5), vis * band(sd, 3.0));
    }
    if (t > 0.5) {
        float q = (t - 0.5) / 0.5;
        float ang = atan(v.y, v.x);
        float rays = pow(abs(cos(ang * 6.0 + t * 2.0)), 30.0);
        float reach = 40.0 + 220.0 * ease(q);
        float ray = rays * (1.0 - smoothstep(0.0, reach, d)) * (1.0 - q);
        c = over(c, vec3(1.0, 0.85, 1.0), 0.8 * ray);
        float rr = 10.0 + 170.0 * ease(q);
        c = over(c, vec3(0.8, 0.6, 1.0), 0.8 * (1.0 - q) * band(d - rr, 3.0 * (1.0 - q) + 0.5));
    }
    float glow = exp(-d / (12.0 + 18.0 * pull)) * (0.4 + 0.6 * pull);
    c = over(c, vec3(1.0, 0.95, 1.0), clamp(glow, 0.0, 1.0) * fade);
}
`;

// Presenter spotlight: screen dims, a neon-rimmed circle stays on the cursor
const SPOTLIGHT = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);
float fout = t < 0.82 ? 1.0 : 1.0 - (t - 0.82) / 0.18;
float k = ease(clamp(t / 0.12, 0.0, 1.0)) * fout;
float R = mix(maxr, 130.0, ease(clamp(t / 0.3, 0.0, 1.0)));
c = over(c, vec3(0.0, 0.0, 0.03), 0.65 * k * smoothstep(R - 6.0, R + 6.0, d));
float breathe = 0.65 + 0.35 * sin(t * 18.0);
c = over(c, vec3(0.0, 0.95, 1.0), 0.22 * k * band(d - R, 8.0));
c = over(c, vec3(0.0, 0.95, 1.0), 0.9 * k * breathe * band(d - R, 1.25));
`;

// Attention pulse: neon rings keep radiating out of the cursor
const PULSE = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);
float fade = t < 0.8 ? 1.0 : 1.0 - (t - 0.8) / 0.2;
if (d < 260.0) {
    for (int i = 0; i < 4; i++) {
        float fi = float(i);
        float local = clamp((t - fi * 0.18) / 0.45, 0.0, 1.0);
        if (local > 0.0 && local < 1.0) {
            float r = 10.0 + 150.0 * ease(local);
            vec3 col = mod(fi, 2.0) < 0.5 ? vec3(0.0, 0.95, 1.0) : vec3(1.0, 0.2, 0.85);
            float al = 1.0 - local;
            c = over(c, col, 0.2 * al * band(d - r, 10.0));
            c = over(c, col, 0.95 * al * band(d - r, 1.5));
        }
    }
    c = over(c, vec3(0.0, 0.95, 1.0), 0.35 * fade * band(d, 16.0));
    c = over(c, vec3(1.0), fade * band(d, 4.0));
}
`;

// Neon box: brackets shrink onto the cursor to frame a button or field
const NEONBOX = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 q = abs(p - center);
vec4 c = vec4(0.0);
float fade = t < 0.8 ? 1.0 : 1.0 - (t - 0.8) / 0.2;
float lock = ease(clamp(t / 0.5, 0.0, 1.0));
float s = mix(260.0, 60.0, lock);
float box = max(q.x, q.y) - s;
c = over(c, vec3(0.0, 0.0, 0.05), 0.5 * fade * smoothstep(0.0, 60.0, box));
float corner = step(s * 0.5, min(q.x, q.y));
c = over(c, vec3(0.0, 0.95, 1.0), 0.25 * fade * corner * band(box, 7.0));
c = over(c, vec3(0.0, 0.95, 1.0), 0.95 * fade * corner * band(box, 1.5));
float s2 = mix(300.0, 72.0, ease(clamp((t - 0.08) / 0.5, 0.0, 1.0)));
float box2 = max(q.x, q.y) - s2;
float corner2 = step(s2 * 0.62, min(q.x, q.y));
c = over(c, vec3(1.0, 0.2, 0.85), 0.8 * fade * corner2 * band(box2, 1.25));
if (t > 0.5) {
    float f = (t - 0.5) / 0.5;
    c = over(c, vec3(1.0), 0.6 * (1.0 - f) * band(max(q.x, q.y) - (60.0 + 40.0 * ease(f)), 1.0));
}
`;

// Arrows: four neon arrows fly in from the corners and bounce at the cursor
const ARROWS = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);
float fade = t < 0.82 ? 1.0 : 1.0 - (t - 0.82) / 0.18;
float fly = ease(clamp(t / 0.35, 0.0, 1.0));
float bob = t > 0.35 ? abs(sin((t - 0.35) * 22.0)) * 14.0 : 0.0;
float dist = mix(420.0, 34.0, fly) + bob;
if (d < 500.0) {
    float sd = 1e6;
    mat2 r1 = mat2(cos(0.55), -sin(0.55), sin(0.55), cos(0.55));
    mat2 r2 = mat2(cos(0.55), sin(0.55), -sin(0.55), cos(0.55));
    for (int k = 0; k < 4; k++) {
        float a = 0.78539816 + float(k) * 1.57079633;
        vec2 dir = vec2(cos(a), sin(a));
        vec2 tip = center + dir * dist;
        sd = min(sd, seg(p, tip, tip + r1 * dir * 26.0));
        sd = min(sd, seg(p, tip, tip + r2 * dir * 26.0));
        sd = min(sd, seg(p, tip, tip + dir * 48.0));
    }
    c = over(c, vec3(1.0, 0.2, 0.85), 0.3 * fade * band(sd, 6.0));
    c = over(c, vec3(1.0, 0.75, 0.95), 0.95 * fade * band(sd, 2.0));
}
`;

// Highlighter: a yellow marker circle is hand-drawn around the cursor
const MARKER = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 v = p - center;
vec4 c = vec4(0.0);
float fade = t < 0.8 ? 1.0 : 1.0 - (t - 0.8) / 0.2;
if (length(v) < 200.0) {
    float draw = ease(clamp(t / 0.45, 0.0, 1.0)) * 1.08;
    float ang = atan(v.y, v.x);
    float u = mod(ang + 2.4, 6.2831853) / 6.2831853;
    float rr = 72.0 + 5.0 * sin(ang * 3.0 + 1.0) + 12.0 * u;
    float de = length(v * vec2(1.0, 1.3));
    float stroke = band(de - rr, 5.5) * step(u, draw);
    c = over(c, vec3(1.0, 0.95, 0.3), 0.08 * fade * (1.0 - smoothstep(rr - 4.0, rr, de)));
    c = over(c, vec3(1.0, 0.85, 0.1), 0.7 * fade * stroke);
}
`;

// Click ripple: soft blue ripples like a tap indicator in screen recordings
const RIPPLE = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float d = distance(p, center);
vec4 c = vec4(0.0);
vec3 b = vec3(0.35, 0.7, 1.0);
if (d < 120.0) {
    for (int i = 0; i < 2; i++) {
        float local = clamp((t - float(i) * 0.25) / 0.65, 0.0, 1.0);
        if (local > 0.0 && local < 1.0) {
            float r = 8.0 + 70.0 * ease(local);
            float al = 1.0 - local;
            c = over(c, b, 0.22 * al * clamp((r - d) / aa + 0.5, 0.0, 1.0));
            c = over(c, b, 0.85 * al * band(d - r, 1.5));
        }
    }
    float fade = t < 0.7 ? 1.0 : 1.0 - (t - 0.7) / 0.3;
    c = over(c, vec3(1.0), 0.9 * fade * band(d, 5.0));
}
`;

// Kamehameha: a fighter pops in, charges an energy orb and fires a beam at the cursor.
// layer 0 is drawn below the fighter sprite (dim + aura), layer 1 above it (orb, beam, impact).
const KAME_FIRE = 0.52;   // beam leaves the hands
const KAME_HIT = 0.60;    // beam reaches the cursor
const KAME_END = 0.84;    // beam starts shrinking
const KAMEHAMEHA = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec4 c = vec4(0.0);
float TF = ${KAME_FIRE}, TH = ${KAME_HIT}, TE = ${KAME_END};
float time = t * 3.4;
float fade = t < 0.86 ? 1.0 : 1.0 - (t - 0.86) / 0.14;
float shrink = t < TE ? 1.0 : clamp(1.0 - (t - TE) / 0.13, 0.0, 1.0);

if (layer < 0.5) {
    // deep blue dim behind everything
    c = over(c, vec3(0.0, 0.02, 0.08), 0.5 * clamp(t / 0.1, 0.0, 1.0) * fade);

    // flickering ki aura around the fighter
    vec2 bq = (p - body.xy) / vec2(body.z * 0.8, body.z);
    float bd = length(bq);
    if (bd < 1.6) {
        float ba = atan(bq.y, bq.x);
        vec2 cs = vec2(cos(ba), sin(ba));
        float fl = noise(cs * 3.0 + vec2(time * 10.0 - bd * 4.0, 0.0));
        float rise = noise(cs * 5.0 + vec2(3.0, time * 16.0 + bq.y * 6.0));
        float edge = 1.0 + 0.3 * fl + 0.25 * rise * (1.0 - smoothstep(-0.8, 0.2, bq.y));
        float on = clamp(t / 0.12, 0.0, 1.0) * fade;
        float charge = clamp((t - 0.05) / (TF - 0.05), 0.0, 1.0);
        float k = on * (0.45 + 0.35 * charge);
        c = over(c, vec3(0.15, 0.5, 1.0), 0.55 * k * (1.0 - smoothstep(edge * 0.55, edge, bd)));
        c = over(c, vec3(0.6, 0.9, 1.0), 0.6 * k * (1.0 - smoothstep(0.0, 0.035, abs(bd - edge * 0.82))));
    }
} else {
    float sc = body.z / 250.0;   // beam/orb scale follows the fighter's size
    float ds = distance(p, src);
    float charge = ease(clamp((t - 0.05) / (TF - 0.05), 0.0, 1.0));
    float orbVis = (t < 0.05 ? 0.0 : 1.0) * shrink;
    float R = sc * (8.0 + 40.0 * charge + (t > TF ? 12.0 : 0.0)) * (0.9 + 0.1 * sin(time * 60.0));

    // ---- charging sparks spiralling into the hands
    if (t < TF && ds < 260.0) {
        for (int k = 0; k < 14; k++) {
            float fk = float(k);
            float local = fract(time * 1.4 + hash(vec2(fk, 1.3)));
            float r = 230.0 * (1.0 - local) + R * 0.7;
            float a = fk * 0.4487989 + local * 3.0;
            vec2 sp = src + vec2(cos(a), sin(a)) * r;
            float sd = distance(p, sp);
            float al = sin(local * 3.14159265) * charge;
            c = over(c, vec3(0.4, 0.8, 1.0), 0.4 * al * band(sd, 6.0));
            c = over(c, vec3(1.0), al * band(sd, 2.2));
        }
    }

    // ---- electric arcs crackling around the orb
    if (t > 0.08 && ds < R * 3.2 + 10.0) {
        float seedT = floor(time * 14.0);
        for (int k = 0; k < 4; k++) {
            float fk = float(k);
            float a = hash(vec2(fk, seedT)) * 6.2831853;
            vec2 dir = vec2(cos(a), sin(a));
            vec2 v = p - src;
            float along = dot(v, dir);
            float off = dot(v, vec2(-dir.y, dir.x));
            float jit = (noise(vec2(along * 0.09, fk * 7.0 + seedT)) - 0.5) * 26.0;
            float inside = step(R * 0.7, along) * step(along, R * (2.0 + hash(vec2(seedT, fk)) * 1.0));
            float arc = band(off - jit, 1.1) * inside;
            c = over(c, vec3(0.5, 0.85, 1.0), 0.35 * orbVis * band(off - jit, 4.0) * inside);
            c = over(c, vec3(1.0), orbVis * arc);
        }
    }

    // ---- the energy orb in the hands
    if (orbVis > 0.0) {
        float oa = atan(p.y - src.y, p.x - src.x);
        float sp = noise(vec2(cos(oa), sin(oa)) * 4.0 + vec2(time * 14.0, 0.0));
        float edge = R * (1.0 + 0.35 * sp * charge);
        c = over(c, vec3(0.1, 0.45, 1.0), 0.75 * orbVis * exp(-max(ds - edge * 0.6, 0.0) / (edge * 0.6)));
        c = over(c, vec3(0.5, 0.88, 1.0), orbVis * (1.0 - smoothstep(edge * 0.55, edge, ds)));
        c = over(c, vec3(1.0), orbVis * (1.0 - smoothstep(R * 0.2, R * 0.6, ds)));
    }

    // ---- the beam
    if (t > TF) {
        float fire = ease(clamp((t - TF) / (TH - TF), 0.0, 1.0));
        vec2 dv = center - src;
        float L = max(length(dv), 1.0);
        vec2 dir = dv / L;
        vec2 v = p - src;
        float along = dot(v, dir);
        float perp = dot(v, vec2(-dir.y, dir.x));
        float hl = L * fire;
        float dB = length(vec2(along - clamp(along, 0.0, hl), perp));
        float W = sc * 46.0 * clamp((t - TF) / 0.03, 0.0, 1.0) * shrink;
        if (W > 0.01 && dB < W * 7.0 + 40.0) {
            float wob = noise(vec2(along * 0.03 - time * 25.0, 1.7));
            float w = W * (0.82 + 0.3 * wob + 0.08 * sin(along * 0.08 - time * 70.0));
            w *= 1.0 + 0.45 * exp(-abs(along - hl) / 45.0);
            c = over(c, vec3(0.1, 0.42, 1.0), 0.7 * exp(-max(dB - w, 0.0) / (w * 0.9 + 1.0)));
            c = over(c, vec3(0.45, 0.85, 1.0), (1.0 - smoothstep(w * 0.72, w, dB)));
            float streak = noise(vec2(along * 0.025 - time * 45.0, perp * 0.22));
            c = over(c, vec3(0.85, 0.97, 1.0), 0.5 * streak * (1.0 - smoothstep(w * 0.3, w * 0.9, dB)));
            c = over(c, vec3(0.95, 1.0, 1.0), (1.0 - smoothstep(w * 0.3, w * 0.5, dB)));
        }
    }

    // ---- impact on the cursor
    if (t > TH) {
        float q = (t - TH) / (1.0 - TH);
        float dc = distance(p, center);
        if (dc < 420.0) {
            float ac = atan(p.y - center.y, p.x - center.x);
            float n = noise(vec2(cos(ac), sin(ac)) * 3.5 + vec2(time * 12.0, 0.0));
            float bE = ((62.0 + 10.0 * sin(time * 50.0)) * shrink + 6.0) * (1.0 + 0.4 * n);
            c = over(c, vec3(0.2, 0.55, 1.0), 0.8 * fade * exp(-max(dc - bE * 0.5, 0.0) / (bE * 0.7)));
            c = over(c, vec3(0.7, 0.95, 1.0), fade * (1.0 - smoothstep(bE * 0.6, bE, dc)));
            c = over(c, vec3(1.0), fade * (1.0 - smoothstep(bE * 0.25, bE * 0.55, dc)));
            float reach = 300.0 * ease(min(q * 3.0, 1.0));
            float rays = pow(abs(sin(ac * 7.0 + time * 3.0)), 30.0);
            c = over(c, vec3(0.8, 0.95, 1.0), 0.6 * rays * shrink * (1.0 - smoothstep(0.0, reach, dc)));
            for (int i = 0; i < 3; i++) {
                float local = clamp((q - float(i) * 0.12) / 0.5, 0.0, 1.0);
                if (local > 0.0 && local < 1.0) {
                    float r = 30.0 + 300.0 * ease(local);
                    c = over(c, vec3(0.5, 0.85, 1.0), 0.25 * (1.0 - local) * band(dc - r, 10.0));
                    c = over(c, vec3(1.0), 0.9 * (1.0 - local) * band(dc - r, 1.6));
                }
            }
            // lock-on ring so the cursor is easy to spot as it all fades
            if (t > TE) {
                float f = (t - TE) / (1.0 - TE);
                float rr = 26.0 + 30.0 * (1.0 - ease(f));
                c = over(c, vec3(0.4, 0.85, 1.0), 0.3 * (1.0 - f) * band(dc - rr, 7.0));
                c = over(c, vec3(1.0), 0.95 * (1.0 - f) * band(dc - rr, 1.5));
            }
        }
        // white-blue flash at the moment of impact
        if (t < TH + 0.06)
            c = over(c, vec3(0.75, 0.92, 1.0), 0.3 * (1.0 - (t - TH) / 0.06));
    }
}
`;

// All designs. The one shown is picked in the extension's settings (default: neon).
const STYLES = [
    {id: 'neon', name: 'Neon Lock-on', code: NEON},
    {id: 'sonar', name: 'Radar Sonar', code: SONAR},
    {id: 'sniper', name: 'Sniper HUD', code: CROSSHAIR},
    {id: 'hexagon', name: 'Golden Hexagon', code: HEXAGON},
    {id: 'supernova', name: 'Supernova', code: NOVA},
    {id: 'spotlight', name: 'Presenter Spotlight', code: SPOTLIGHT, ms: 2200},
    {id: 'pulse', name: 'Neon Pulse', code: PULSE, ms: 1800},
    {id: 'box', name: 'Neon Box', code: NEONBOX, ms: 1600},
    {id: 'arrows', name: 'Neon Arrows', code: ARROWS, ms: 1800},
    {id: 'highlighter', name: 'Highlighter Circle', code: MARKER, ms: 2000},
    {id: 'ripple', name: 'Click Ripple', code: RIPPLE, ms: 900},
    {id: 'kamehameha', name: 'Kamehameha', code: KAMEHAMEHA, ms: 3400, fighter: true},
];

// Fighter sprite frames: 52x52 pixel-art grids. Points are in grid units.
const GRID = 52;
const FRAMES = ['goku-idle.svg', 'goku-charge.svg', 'goku-fire.svg'];
const HAND_CHARGE = [7.5, 32];    // cupped hands at the hip while charging
const HAND_FIRE = [34, 26.5];     // palms thrust forward when firing
const BODY = [15, 26];
const FRAME_CHARGE = 0.1;         // idle -> charge pose


function makeEffect(code, i) {
    return GObject.registerClass({GTypeName: `BigCursorFinderEffect${i}`},
    class extends Shell.GLSLEffect {
        vfunc_build_pipeline() {
            this.add_glsl_snippet(Shell.SnippetHook.FRAGMENT, DECL,
                code + '\ncogl_color_out = c * cogl_color_in.a;\n', true);
        }

        _u(name) {
            this._loc ??= {};
            this._loc[name] ??= this.get_uniform_location(name);
            return this._loc[name];
        }

        update(x, y, w, h, t, maxR, aa, extra = null) {
            this.set_uniform_float(this._u('center'), 2, [x, y]);
            this.set_uniform_float(this._u('size'), 2, [w, h]);
            this.set_uniform_float(this._u('t'), 1, [t]);
            this.set_uniform_float(this._u('maxr'), 1, [maxR]);
            this.set_uniform_float(this._u('aa'), 1, [aa]);
            if (extra) {
                this.set_uniform_float(this._u('src'), 2, extra.src);
                this.set_uniform_float(this._u('body'), 3, extra.body);
                this.set_uniform_float(this._u('layer'), 1, [extra.layer]);
            }
            this.queue_repaint();
        }
    });
}

const EFFECTS = STYLES.map((s, i) => makeEffect(s.code, i));

export default class BigCursorFinder extends Extension {
    enable() {
        this._lastTap = 0;
        this._actor = null;
        this._timeline = null;
        this._label = null;
        this._extra = [];
        this._next = 0;
        this._settings = this.getSettings();

        const lp = Main.locatePointer;
        this._origShow = lp.show;
        lp.show = () => {
            const now = GLib.get_monotonic_time() / 1000;
            if (now - this._lastTap <= DOUBLE_TAP_MS) {
                this._lastTap = 0;
                this._play();
            } else {
                this._lastTap = now;
            }
        };
    }

    disable() {
        if (Main.locatePointer && this._origShow)
            Main.locatePointer.show = this._origShow;
        this._origShow = null;
        this._stop();
        this._settings = null;
    }

    // Fullscreen / screen-covering windows (e.g. a maximized app on a monitor
    // without a top bar) are sent straight to the display ("direct scanout"),
    // which skips the shell's overlay. Inhibit that while an effect is playing.
    _inhibitUnredirect() {
        if (this._unredirectOff)
            return;
        if (typeof Meta.disable_unredirect_for_display === 'function')
            Meta.disable_unredirect_for_display(global.display);
        else
            global.compositor.disable_unredirect();
        this._unredirectOff = true;
    }

    _restoreUnredirect() {
        if (!this._unredirectOff)
            return;
        if (typeof Meta.enable_unredirect_for_display === 'function')
            Meta.enable_unredirect_for_display(global.display);
        else
            global.compositor.enable_unredirect();
        this._unredirectOff = false;
    }

    _stop() {
        this._restoreUnredirect();
        if (this._timeline) {
            this._timeline.stop();
            this._timeline = null;
        }
        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
        }
        if (this._label) {
            this._label.destroy();
            this._label = null;
        }
        for (const a of this._extra ?? [])
            a.destroy();
        this._extra = [];
    }

    // Kamehameha: aura layer, fighter sprite and beam layer.
    // The fighter always stands at the left edge, centred vertically, facing right.
    _playFighter(style, idx, sw, sh, maxR, aa) {
        // whole multiple of the sprite grid so every art pixel stays square and sharp
        const H = GRID * Math.max(3, Math.round(Math.min(sh * 0.36, 416) / GRID));
        const u = H / GRID;
        const gx = Math.round(sw * 0.01);
        const gy = Math.round(sh / 2 - H / 2);
        const at = ([px, py]) => [gx + px * u, gy + py * u];
        const body = [...at(BODY), H * 0.55];

        const mkLayer = () => {
            const a = new St.Widget({
                reactive: false, x: 0, y: 0, width: sw, height: sh,
                style: 'background-color: black;',
            });
            const fx = new EFFECTS[idx]();
            a.add_effect(fx);
            Main.uiGroup.add_child(a);
            Main.uiGroup.set_child_above_sibling(a, null);
            return [a, fx];
        };

        const [under, fxUnder] = mkLayer();
        // all three pose frames are loaded up front and shown one at a time
        const goku = new St.Widget({
            x: gx, y: gy, width: H, height: H,
            reactive: false,
            opacity: 0,
            pivot_point: new Graphene.Point({x: 0.3, y: 0.9}),
        });
        const frames = FRAMES.map((name, i) => {
            const file = Gio.File.new_for_path(GLib.build_filenamev([this.path, name]));
            const icon = new St.Icon({
                gicon: new Gio.FileIcon({file}),
                icon_size: H, width: H, height: H,
                visible: i === 0,
            });
            goku.add_child(icon);
            return icon;
        });
        goku.set_scale(0.6, 0.6);
        Main.uiGroup.add_child(goku);
        Main.uiGroup.set_child_above_sibling(goku, null);
        goku.ease({
            opacity: 255, scale_x: 1, scale_y: 1,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });

        const [over, fxOver] = mkLayer();
        this._actor = over;
        this._extra = [under, goku];

        if (this._settings.get_boolean('show-name')) {
            this._label = new St.Label({
                text: `${idx + 1}/${STYLES.length}  ${style.name}`,
                style: 'color: white; font-size: 15px; font-weight: bold; ' +
                       'background-color: rgba(0,0,0,0.6); border-radius: 8px; padding: 4px 10px;',
            });
            Main.uiGroup.add_child(this._label);
        }

        const update = t => {
            const [x, y] = global.get_pointer();
            // pose: stand -> hands cupped at the hip -> arms thrust forward
            const pose = t < FRAME_CHARGE ? 0 : t < KAME_FIRE ? 1 : 2;
            frames.forEach((f, i) => (f.visible = i === pose));
            const src = at(pose === 2 ? HAND_FIRE : HAND_CHARGE);
            fxUnder.update(x, y, sw, sh, t, maxR, aa, {src, body, layer: 0});
            fxOver.update(x, y, sw, sh, t, maxR, aa, {src, body, layer: 1});
            this._label?.set_position(x + 30, y + 30);

            // recoil and shake while the beam is firing, then fade out
            if (t > KAME_FIRE && t < KAME_END) {
                goku.translation_x = -(4 + Math.random() * 4);
                goku.translation_y = (Math.random() - 0.5) * 4;
            } else {
                goku.translation_x = goku.translation_y = 0;
            }
            if (t > 0.86) {
                const o = Math.round(255 * Math.max(0, 1 - (t - 0.86) / 0.14));
                goku.remove_all_transitions();
                goku.opacity = o;
            }
        };
        update(0);
        return update;
    }

    _play() {
        this._stop();
        this._inhibitUnredirect();

        const sw = global.stage.width, sh = global.stage.height;
        const maxR = Math.hypot(sw, sh) * 0.6;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const aa = 1 / scale;

        const design = this._settings.get_string('design');
        let idx;
        if (design === 'cycle') {
            idx = this._next % STYLES.length;
            this._next = idx + 1;
        } else {
            idx = Math.max(0, STYLES.findIndex(s => s.id === design));
        }

        if (STYLES[idx].fighter) {
            const step = this._playFighter(STYLES[idx], idx, sw, sh, maxR, aa);
            const tl = new Clutter.Timeline({actor: this._actor, duration: STYLES[idx].ms});
            tl.connect('new-frame', () => step(tl.get_progress()));
            tl.connect('completed', () => this._stop());
            this._timeline = tl;
            tl.start();
            return;
        }

        const actor = new St.Widget({
            reactive: false,
            x: 0, y: 0, width: sw, height: sh,
            style: 'background-color: black;',
        });
        const fx = new EFFECTS[idx]();
        actor.add_effect(fx);
        Main.uiGroup.add_child(actor);
        Main.uiGroup.set_child_above_sibling(actor, null);
        this._actor = actor;

        if (this._settings.get_boolean('show-name')) {
            this._label = new St.Label({
                text: `${idx + 1}/${STYLES.length}  ${STYLES[idx].name}`,
                style: 'color: white; font-size: 15px; font-weight: bold; ' +
                       'background-color: rgba(0,0,0,0.6); border-radius: 8px; padding: 4px 10px;',
            });
            Main.uiGroup.add_child(this._label);
            Main.uiGroup.set_child_above_sibling(this._label, null);
        }

        const update = t => {
            const [x, y] = global.get_pointer();
            fx.update(x, y, sw, sh, t, maxR, aa);
            this._label?.set_position(x + 30, y + 30);
        };
        update(0);

        const timeline = new Clutter.Timeline({actor, duration: STYLES[idx].ms ?? DURATION_MS});
        timeline.connect('new-frame', () => update(timeline.get_progress()));
        timeline.connect('completed', () => this._stop());
        this._timeline = timeline;
        timeline.start();
    }
}
