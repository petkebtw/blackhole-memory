// Hawking evaporation: sessions that nothing else points at (no links to other notes besides their topic and
// project hubs, never named in a later session's Related list) and that are old for this vault slowly
// evaporate. They dim toward ember red and shed a thin stream of particles. Opening one re-ignites it with a
// flash, and it stays lit (remembered in this browser for 30 days).
import { clamp, DAY, hash, isSession, smooth } from './_c-util.js';

const KEY = 'sbbh-hawking-revisits';
const REMEMBER = 30 * DAY;
const PARTICLES = 9;

export default {
  id: 'hawking-evaporation',
  name: 'Hawking evaporation',
  group: 'Time',
  description: 'Old sessions that nothing links to slowly dim and shed particles; opening one re-ignites it.',
  setup(api) {
    let loss = new Float32Array(0); // 0 healthy .. 1 nearly evaporated
    let list = [];                  // indexes with loss > 0
    const flashes = new Map();      // index -> seconds since re-ignition
    let revisits = {};
    try { revisits = JSON.parse(api.win.localStorage.getItem(KEY) || '{}') || {}; } catch { revisits = {}; }
    const save = () => { try { api.win.localStorage.setItem(KEY, JSON.stringify(revisits)); } catch { /* storage off */ } };

    function plan() {
      const nodes = api.nodes, hub = i => nodes[i].category === 'Topic' || nodes[i].category === 'Project';
      const cited = new Uint8Array(nodes.length);
      for (const n of nodes) for (const r of n.facts?.related ?? []) if (r.index >= 0) cited[r.index] = 1;
      const times = nodes.map(n => (isSession(n) ? n.facts.ended || n.facts.started : 0));
      const latest = Math.max(0, ...times), oldest = Math.min(...times.filter(Boolean), latest);
      // "Old" is relative to this vault's own history: the older half starts to go, the oldest fifth is dust.
      const span = Math.max(7 * DAY, latest - oldest), now = Date.now();
      for (const [path, at] of Object.entries(revisits)) if (now - at > REMEMBER) delete revisits[path];
      loss = Float32Array.from(nodes, (n, i) => {
        if (!times[i] || cited[i] || (n.facts.related ?? []).some(r => r.index >= 0)) return 0;
        if (api.neighbors[i].some(j => !hub(j))) return 0;
        if (revisits[n.path]) return 0;
        return smooth((latest - times[i]) / span, .5, .95);
      });
      list = [];
      loss.forEach((v, i) => { if (v > .02) list.push(i); });
    }
    plan();
    api.on('update', plan);

    // Opening an evaporating note re-ignites it: the loss drains away under a bright flash.
    api.on('select', i => {
      if (i === null || !(loss[i] > .02) || flashes.has(i)) return;
      flashes.set(i, 0);
      revisits[api.nodes[i].path] = Date.now();
      save();
    });

    const level = i => {
      const t = flashes.get(i);
      return t === undefined ? loss[i] : loss[i] * (1 - smooth(t, 0, 1.2));
    };

    return {
      frame(dt) {
        if (!flashes.size) return false;
        for (const [i, t] of flashes) {
          if (t > 2.5) { flashes.delete(i); loss[i] = 0; list = list.filter(j => j !== i); } else flashes.set(i, t + dt);
        }
        return true;
      },
      star(i, s) {
        const e = level(i);
        if (!(e > 0)) return;
        // Dimming toward a dull ember: what is left of a small hole's light is red and faint.
        s.alpha *= 1 - .55 * e;
        s.size *= 1 - .3 * e;
        s.glow *= 1 - .5 * e;
        const [r, g, b] = s.tint;
        s.tint = [r, g * (1 - .45 * e), b * (1 - .72 * e)];
      },
      idea(n, s) {
        const e = level(api.ideas[n]?.page);
        if (e > 0) s.alpha *= 1 - .7 * e;
      },
      link(a, b, s) {
        const e = Math.max(level(a) || 0, level(b) || 0);
        if (e > 0) s.alpha *= 1 - .5 * e;
      },
      // Particles leave each evaporating star on slow straight paths and fade out; no state, just time.
      draw(f) {
        const time = api.motion && !api.reducedMotion ? f.time : 0;
        for (const i of list) {
          const p = f.points[i], e = level(i);
          if (!p || !(e > .02)) continue;
          const vis = f.visibility.get(api.nodes[i].region) ?? 1;
          if (!vis) continue;
          const reach = (16 + 14 * e) * Math.sqrt(p.perspective);
          // A faint ember haze: the dust it is turning into.
          f.fx.glow(p.x, p.y, reach * 1.1, 1, .45, .25, .1 * e * vis, f.MASKED);
          for (let k = 0; k < PARTICLES; k++) {
            const seed = i * 31 + k, life = 3.2 + 2.4 * hash(seed);
            const u = (time / life + hash(seed + 7)) % 1;
            // A fresh direction each cycle, so the stream never repeats the same spoke.
            const cycle = Math.floor(time / life + hash(seed + 7));
            const ang = hash(seed * 13 + cycle * 977) * 6.2832;
            const d = reach * (.3 + u * 1.3), x = p.x + Math.cos(ang) * d, y = p.y + Math.sin(ang) * d - u * 4;
            const a = vis * Math.min(1, e * 1.3) * .95 * Math.sin(Math.PI * u) * (1 - u * .4);
            f.fx.glow(x, y, 7, 1, .55, .3, a * .55, f.MASKED);
            f.fx.disc(x, y, .75 + .5 * (1 - u), 1, .75, .55, a, f.MASKED);
          }
        }
        // Re-ignition: a white-hot flash and a thin ring of light racing outward.
        if (!api.reducedMotion) for (const [i, t] of flashes) {
          const p = f.points[i];
          if (!p) continue;
          const k = clamp(t / 1.6), a = (1 - k) ** 2;
          f.fx.glow(p.x, p.y, 30 + 70 * k, 1, .9, .75, .9 * a);
          f.fx.star(p.x, p.y, 26, 1.4, 1.3, 1.2, a);
          const ring = 8 + 90 * (1 - (1 - k) ** 3);
          for (let s = 0; s < 40; s++) {
            const a0 = s / 40 * 6.2832, a1 = (s + 1) / 40 * 6.2832;
            f.fx.line(p.x + Math.cos(a0) * ring, p.y + Math.sin(a0) * ring, p.x + Math.cos(a1) * ring, p.y + Math.sin(a1) * ring,
              1.2, 1, .85, .7, .5 * a, .5 * a);
          }
        }
      },
    };
  },
};
