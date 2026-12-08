// Infall of Open items: every unresolved bullet under a note's "Open" heading is a small mass that leaves its note
// and spirals slowly into the hole, reddening and speeding up as it falls (gravitational redshift, Kepler's law).
// Items a later session of the same project seems to have done (most of the item's words reappear in that
// session's What we did / Decisions / Summary) are resolved: they circle their note in a quiet, stable orbit.
import { contentWords, hash01 } from './_E-util.js';

const RESOLVED_SHARE = .6; // share of an Open item's words a later session must mention to count as done

export default {
  id: 'open-infall',
  name: 'Infall of Open items',
  group: 'Gravity',
  description: 'Unresolved Open bullets spiral slowly into the hole as small masses; ones a later session resolved circle their note in a stable orbit.',
  setup(api) {
    let falling = [], orbiting = [];
    const pos = [0, 0, 0], prev = [0, 0, 0];

    function build() {
      falling = []; orbiting = [];
      const nodes = api.nodes ?? [];
      // Later sessions per project, as word sets, to test whether an Open item was taken up afterwards.
      const sessions = nodes.map((node, i) => ({i, f: node.facts})).filter(s => s.f?.type === 'session');
      const keyOf = f => f.project || f.cwd || '';
      const words = new Map(sessions.map(s => [s.i, contentWords([...s.f.did, ...s.f.decisions, s.f.summary].join(' '))]));
      nodes.forEach((node, i) => {
        const f = node.facts;
        if (!f?.open?.length) return;
        const later = sessions.filter(s => s.i !== i && keyOf(s.f) === keyOf(f) && keyOf(f) && s.f.started > (f.ended || f.started));
        f.open.forEach((text, k) => {
          const w = [...contentWords(text)];
          const done = w.length >= 2 && later.some(s => { const set = words.get(s.i); return w.filter(x => set.has(x)).length / w.length >= RESOLVED_SHARE; });
          const seed = i * 131 + k * 17;
          if (done) orbiting.push({i, phase: hash01(seed) * 6.2832, tilt: (hash01(seed + 3) - .5) * 1.6, radius: .022 + .012 * hash01(seed + 5), period: 16 + 10 * hash01(seed + 7)});
          // Long, staggered journeys: each note sends its items one after another, never as a burst.
          else falling.push({i, phase: (k / f.open.length + .37 * hash01(seed)) % 1, period: 80 + 50 * hash01(seed + 1), swirl: 1.3 + .6 * hash01(seed + 2)});
        });
      });
    }
    build();
    api.on('update', build);

    // Where an item is at journey fraction u, starting from its note at P: radius shrinks ever faster toward the
    // horizon, angle winds faster as it gets closer (Kepler), and it settles into the disc plane.
    function path(P, u, swirl, horizon, out) {
      const R0 = Math.max(horizon * 1.05, Math.hypot(P[0], P[1])), a0 = Math.atan2(P[1], P[0]);
      const r = horizon + (R0 - horizon) * Math.pow(1 - u, .62);
      const a = a0 + swirl * (Math.sqrt(R0 / r) - 1);
      out[0] = r * Math.cos(a); out[1] = r * Math.sin(a); out[2] = P[2] * Math.pow(r / R0, 1.5);
      return out;
    }

    return {
      under(f) {
        const {fx, world, time, visibility, MASKED} = f, nodes = api.nodes, horizon = api.lensRadius * .92;
        const scale = Math.min(f.width, f.height) / 900 * Math.min(1.5, Math.sqrt(api.view.zoom));
        // Zoomed in, the stream thins out so it does not read as rain over the notes.
        const thin = 1 / (1 + Math.max(0, api.view.zoom - 1.4) * .45);
        for (const item of falling) {
          const shown = visibility.get(nodes[item.i].region);
          if (!shown) continue;
          const u = (time / item.period + item.phase) % 1;
          const P = world[item.i];
          const a = path(P, u, item.swirl, horizon, pos), b = path(P, Math.max(0, u - .03), item.swirl, horizon, prev);
          const s = f.project(a), q = f.project(b);
          // Fade in leaving the note, out before the horizon (the shadow mask hides the rest).
          const life = Math.min(1, u / .06) * Math.min(1, (1 - u) / .12);
          const focus = item.i === f.selected || item.i === f.hovered ? 2.4 : (f.selected === null ? 1 : .5) * thin;
          const alpha = Math.min(1, shown * life * focus * .7);
          if (alpha < .01) continue;
          // Redshift: warm amber leaving the note, deep red near the hole.
          const red = u * u;
          const r = 1, g = .72 - .45 * red, bl = .42 - .32 * red;
          const size = (1 + .5 * (focus > 1)) * Math.max(.6, Math.sqrt(s.perspective)) * scale;
          fx.line(q.x, q.y, s.x, s.y, 1.2 * size, r, g, bl, 0, alpha * .7, MASKED);
          fx.glow(s.x, s.y, 6 * size, r, g, bl, alpha * .4, MASKED);
          fx.disc(s.x, s.y, 1.05 * size, r, g + .15, bl + .2, alpha, MASKED);
        }
        // Resolved items: cool points on small tilted circles around their note.
        for (const item of orbiting) {
          const shown = visibility.get(nodes[item.i].region);
          if (!shown) continue;
          const P = world[item.i], a = item.phase + time * 6.2832 / item.period;
          const c = Math.cos(a) * item.radius, sn = Math.sin(a) * item.radius;
          pos[0] = P[0] + c; pos[1] = P[1] + sn * Math.cos(item.tilt); pos[2] = P[2] + sn * Math.sin(item.tilt);
          const s = f.project(pos);
          const focus = item.i === f.selected || item.i === f.hovered ? 2 : f.selected === null ? 1 : .5;
          const alpha = shown * focus * .5;
          const size = Math.max(.6, Math.sqrt(s.perspective)) * scale;
          fx.glow(s.x, s.y, 4 * size, .55, .75, 1, alpha * .3, MASKED);
          fx.disc(s.x, s.y, .75 * size, .75, .88, 1, alpha, MASKED);
        }
      },
    };
  },
};
