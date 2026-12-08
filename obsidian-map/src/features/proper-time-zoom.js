// Proper-time zoom: press T (pointer over the map) to re-lay the map by age. Each note keeps its direction from
// the hole, but its distance becomes its age on a log scale: the newest work hugs the horizon, old notes drift
// out and redden, like light climbing out of a gravity well. Faint isochrone rings mark 1 day, 1 week, 1 month.
// T or Esc leaves; the layout blends back over a second.
import { addStyle, clamp, DAY, mapKey, noteTimes, smoother, visibleBox, CHIP_CSS } from './_c-util.js';

const BLEND = 1.3;          // seconds to morph in or out
const INNER = .2, OUTER = 1.18; // world radius of the newest and the oldest note
const RINGS = [[DAY, '1 day'], [7 * DAY, '1 week'], [14 * DAY, '2 weeks'], [30 * DAY, '1 month'], [91 * DAY, '3 months'], [365 * DAY, '1 year']];

export default {
  id: 'proper-time-zoom',
  name: 'Proper-time zoom',
  group: 'Time',
  description: 'Press T over the map to lay notes out by age: newest near the hole, oldest far out and redshifted, with rings at a day, a week and a month.',
  setup(api) {
    let on = false, amount = 0, latest = 0, maxAge = DAY;
    let radius = new Float32Array(0), age = new Float32Array(0);
    const out = [];

    // Log time: a day ago and a month ago both get room, the way proper time stretches near a horizon.
    const radiusOf = ageMs => INNER + (OUTER - INNER) * Math.log1p(ageMs / maxAge * 4) / Math.log(5);
    function plan() {
      const times = noteTimes(api.nodes, api.neighbors);
      latest = Math.max(0, ...times);
      const oldest = Math.min(...times.filter(Boolean), latest);
      maxAge = Math.max(DAY, latest - oldest);
      age = Float32Array.from(times, t => (t ? (latest - t) / maxAge : 1));
      radius = Float32Array.from(times, t => radiusOf(t ? latest - t : maxAge));
      for (let i = out.length; i < times.length; i++) out.push([0, 0, 0]);
      buildRings();
    }

    addStyle(api, `
      .c-ptz-ring { position: absolute; left: 0; top: 0; font: 500 10px/1 -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
        letter-spacing: .04em; text-transform: uppercase; color: rgba(255, 196, 160, .75); text-shadow: 0 0 6px #000;
        will-change: transform, opacity; opacity: 0; white-space: nowrap; }
      .c-ptz-chip { position: absolute; left: 50%; top: 74px; transform: translateX(-50%); ${CHIP_CSS} transition: opacity .5s; opacity: 0; }
      .c-ptz-chip em { font-style: normal; color: rgba(255, 255, 255, .5); margin-left: 6px; }`);
    const chip = api.doc.createElement('div');
    chip.className = 'c-ptz-chip';
    const em = api.doc.createElement('em');
    em.textContent = 'T to leave';
    chip.append('Proper time: distance is age', em);
    api.layer.append(chip);
    let rings = [];
    function buildRings() {
      for (const r of rings) r.el.remove();
      rings = RINGS.filter(([ms]) => ms < maxAge * .98).map(([ms, text]) => {
        const el = api.doc.createElement('div');
        el.className = 'c-ptz-ring';
        el.textContent = text;
        api.layer.append(el);
        return {r: radiusOf(ms), el, shown: ''};
      });
    }
    plan();
    api.on('update', plan);

    const toggle = next => {
      on = next;
      if (on) chip.style.left = `${Math.round(visibleBox(api).x)}px`;
      chip.style.opacity = on ? '1' : '0';
      api.requestFrame();
    };
    api.listen(api.doc, 'keydown', event => {
      if (!mapKey(api, event)) return;
      if (event.key === 't' || event.key === 'T') { toggle(!on); event.preventDefault(); }
      else if (event.key === 'Escape' && on) toggle(false);
    });

    return {
      frame(dt) {
        const goal = on ? 1 : 0;
        if (amount === goal) return false;
        const step = api.reducedMotion ? 1 : dt / BLEND;
        amount = goal > amount ? Math.min(1, amount + step) : Math.max(0, amount - step);
        return true;
      },
      // Keep the direction (so each group stays in its own wedge), swap the distance for age.
      position(i, p) {
        if (amount === 0) return undefined;
        const k = smoother(amount), r0 = Math.hypot(p[0], p[1]) || 1e-6, goal = radius[i] ?? r0;
        const r = r0 + (goal - r0) * k, o = out[i];
        o[0] = p[0] / r0 * r; o[1] = p[1] / r0 * r;
        // Flatten the disc a little so the rings read cleanly.
        o[2] = p[2] * (1 - .55 * k);
        return o;
      },
      // Older light arrives stretched: tint toward deep red and dim with age; the newest burns blue-white.
      star(i, s) {
        if (amount === 0) return;
        const k = smoother(amount) * (age[i] ?? 1), fresh = smoother(amount) * clamp(1 - (age[i] ?? 1) * 12);
        const [r, g, b] = s.tint;
        s.tint = [r * (1 + .1 * k), g * (1 - .42 * k) * (1 + .05 * fresh), b * (1 - .68 * k) * (1 + .18 * fresh)];
        s.alpha *= 1 - .35 * k;
        s.size *= 1 - .2 * k + .25 * fresh;
      },
      idea(n, s) {
        if (amount === 0) return;
        const k = smoother(amount) * (age[api.ideas[n]?.page] ?? 1);
        s.alpha *= 1 - .5 * k;
        s.tint = [1, 1 - .35 * k, 1 - .6 * k];
      },
      // Isochrones: thin rings in the disc plane, warmer the further back they reach.
      under(f) {
        if (amount === 0) { for (const ring of rings) if (ring.shown !== '0') ring.el.style.opacity = ring.shown = '0'; return; }
        const a = smoother(amount), steps = 96;
        for (let k = 0; k < rings.length; k++) {
          const ring = rings[k], warm = k / Math.max(1, rings.length - 1);
          let prev = f.project([ring.r, 0, 0]), best = prev;
          for (let s = 1; s <= steps; s++) {
            const ang = s / steps * 6.2832;
            const q = f.project([ring.r * Math.cos(ang), ring.r * Math.sin(ang), 0]);
            const lit = .5 + .5 * Math.max(q.perspective - .85, 0) * 4;
            f.fx.line(prev.x, prev.y, q.x, q.y, .9, 1, .82 - .3 * warm, .7 - .45 * warm, .24 * a * lit, .24 * a * lit, f.MASKED);
            if (q.y > best.y) best = q;
            prev = q;
          }
          // Label sits where the ring is lowest on screen (nearest the viewer).
          ring.el.style.transform = `translate3d(${(best.x + 6).toFixed(1)}px, ${(best.y + 3).toFixed(1)}px, 0)`;
          const shown = a.toFixed(2);
          if (ring.shown !== shown) ring.el.style.opacity = ring.shown = shown;
        }
      },
      dispose() { for (const r of rings) r.el.remove(); },
    };
  },
};
