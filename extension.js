import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import GLib from 'gi://GLib';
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

float ease(float x) { float k = 1.0 - x; return 1.0 - k * k * k; }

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
];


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

        update(x, y, w, h, t, maxR, aa) {
            this.set_uniform_float(this._u('center'), 2, [x, y]);
            this.set_uniform_float(this._u('size'), 2, [w, h]);
            this.set_uniform_float(this._u('t'), 1, [t]);
            this.set_uniform_float(this._u('maxr'), 1, [maxR]);
            this.set_uniform_float(this._u('aa'), 1, [aa]);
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

    _stop() {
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
    }

    _play() {
        this._stop();

        const sw = global.stage.width, sh = global.stage.height;
        const maxR = Math.hypot(sw, sh) * 0.6;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const aa = 1 / scale;

        const actor = new St.Widget({
            reactive: false,
            x: 0, y: 0, width: sw, height: sh,
            style: 'background-color: black;',
        });
        const design = this._settings.get_string('design');
        let idx;
        if (design === 'cycle') {
            idx = this._next % STYLES.length;
            this._next = idx + 1;
        } else {
            idx = Math.max(0, STYLES.findIndex(s => s.id === design));
        }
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
