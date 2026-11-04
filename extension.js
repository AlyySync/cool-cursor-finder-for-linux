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

// Everything (spotlight, neon rings, reticle, flash) is drawn in one GPU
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

vec4 over(vec4 dst, vec3 rgb, float a) {
    return vec4(rgb * a, a) + dst * (1.0 - a);
}
`;

const CODE = `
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

cogl_color_out = c * cogl_color_in.a;
`;

const FinderEffect = GObject.registerClass(
class FinderEffect extends Shell.GLSLEffect {
    vfunc_build_pipeline() {
        this.add_glsl_snippet(Shell.SnippetHook.FRAGMENT, DECL, CODE, true);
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

export default class BigCursorFinder extends Extension {
    enable() {
        this._lastTap = 0;
        this._actor = null;
        this._timeline = null;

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
        const fx = new FinderEffect();
        actor.add_effect(fx);
        Main.uiGroup.add_child(actor);
        Main.uiGroup.set_child_above_sibling(actor, null);
        this._actor = actor;

        const update = t => {
            const [x, y] = global.get_pointer();
            fx.update(x, y, sw, sh, t, maxR, aa);
        };
        update(0);

        const timeline = new Clutter.Timeline({actor, duration: DURATION_MS});
        timeline.connect('new-frame', () => update(timeline.get_progress()));
        timeline.connect('completed', () => this._stop());
        this._timeline = timeline;
        timeline.start();
    }
}
