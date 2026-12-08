// Decision wells: a note with Decisions is a heavier mass. Each linked note is drawn part of the way toward the
// decision notes it links to, so decisions gather their context into tighter orbits. Pull follows mass: a
// heavy hub barely moves toward a light session, a light note moves a lot. Faint contour rings show the depth
// of the wells; the hovered or selected well shows its rings clearly.
import { ease } from './_E-util.js';

const PULL = .42;        // at most this share of the way toward the wells' weighted centre
const MAX_STEP = .16;    // and never more than this far (world units), so the map keeps its shape
const RING_WELLS = 14;   // deepest wells that always show a faint contour

export default {
  id: 'decision-wells',
  name: 'Decision wells',
  group: 'Gravity',
  description: 'Notes with Decisions become gravity wells that draw their linked notes into tighter orbits.',
  setup(api) {
    let depth = new Float32Array(0), mass = new Float32Array(0), raw = new Float32Array(0), offset = new Float32Array(0);
    let pulls = [], deepest = [], fresh = false;
    let blend = 0; // eases the pull in when the feature starts, so nothing jumps

    function build() {
      const nodes = api.nodes ?? [], n = nodes.length;
      depth = new Float32Array(n); mass = new Float32Array(n);
      raw = new Float32Array(n * 3); offset = new Float32Array(n * 3);
      const maxD = Math.max(1, ...nodes.map(node => node.facts?.decisions?.length ?? 0));
      nodes.forEach((node, i) => {
        depth[i] = (node.facts?.decisions?.length ?? 0) / maxD;
        mass[i] = .35 + Math.sqrt(node.degree || 0) * .5;
      });
      // For each note, the wells it links to and how strongly each pulls it.
      // For each note, the wells it links to and how strongly each pulls it. Well-linked notes (hubs) are heavy
      // and hardly move; a light session is drawn well into the orbit of the decisions it links to.
      pulls = nodes.map((_, j) => {
        const light = 1 / (1 + ((nodes[j].degree || 0) / 9) ** 2);
        return (api.neighbors[j] ?? []).filter(i => depth[i] > 0).map(i => ({i, w: depth[i] * mass[i] / (mass[i] + mass[j]) * light}));
      });
      deepest = nodes.map((_, i) => i).filter(i => depth[i] > 0)
        .sort((a, b) => depth[b] * mass[b] - depth[a] * mass[a]).slice(0, RING_WELLS);
      fresh = false;
    }
    build();
    api.on('update', build);

    // Offsets for the next frame, from this frame's unpulled positions. Positions drift slowly, so a frame of lag
    // is invisible and keeps the hook a plain lookup.
    function solve() {
      const n = pulls.length;
      for (let j = 0; j < n; j++) {
        let sx = 0, sy = 0, sz = 0, sw = 0;
        for (const {i, w} of pulls[j]) {
          sx += (raw[i * 3] - raw[j * 3]) * w; sy += (raw[i * 3 + 1] - raw[j * 3 + 1]) * w; sz += (raw[i * 3 + 2] - raw[j * 3 + 2]) * w; sw += w;
        }
        if (!sw) { offset[j * 3] = offset[j * 3 + 1] = offset[j * 3 + 2] = 0; continue; }
        // Toward the weighted centre of the wells, more of the way the deeper they are in total.
        const share = PULL / (sw + .35);
        let ox = sx * share, oy = sy * share, oz = sz * share;
        const len = Math.hypot(ox, oy, oz);
        if (len > MAX_STEP) { const k = MAX_STEP / len; ox *= k; oy *= k; oz *= k; }
        offset[j * 3] = ox; offset[j * 3 + 1] = oy; offset[j * 3 + 2] = oz;
      }
    }

    return {
      position(i, p) {
        if (i * 3 + 2 >= raw.length) return p;
        raw[i * 3] = p[0]; raw[i * 3 + 1] = p[1]; raw[i * 3 + 2] = p[2];
        if (!fresh) return p;
        const k = ease(blend);
        return [p[0] + offset[i * 3] * k, p[1] + offset[i * 3 + 1] * k, p[2] + offset[i * 3 + 2] * k];
      },
      frame(dt) {
        if (!fresh) return false;
        const before = blend;
        blend = api.reducedMotion ? 1 : Math.min(1, blend + dt / 2.4);
        return blend !== before;
      },
      under(f) {
        // The first frame after a (re)build only records positions; offsets start with the next one.
        solve();
        if (!fresh) { fresh = true; api.requestFrame(); }
        const {fx, world, visibility, time, MASKED} = f, nodes = api.nodes;
        const ring = (i, strength) => {
          const shown = visibility.get(nodes[i].region);
          if (!shown || strength < .01) return;
          const P = world[i];
          // Contours in the disc plane around the well, closer together toward its centre.
          // Contours of a funnel: inner rings sit lower, so a tilted view shows the well's depth.
          for (let k = 1; k <= 4; k++) {
            const radius = (.012 + .022 * depth[i]) * k ** 1.5 * (1 + .03 * Math.sin(time * .5 + i + k));
            const z = P[2] - .05 * depth[i] / k;
            const c = f.project([P[0], P[1], z]), e = f.project([P[0] + radius, P[1], z]), g = f.project([P[0], P[1] + radius, z]);
            const size = Math.max(Math.hypot(e.x - c.x, e.y - c.y), Math.hypot(g.x - c.x, g.y - c.y));
            ellipse(fx, c.x, c.y, e.x - c.x, e.y - c.y, g.x - c.x, g.y - c.y, size, shown * strength * (1.15 - k * .2), MASKED);
          }
        };
        const k = ease(blend);
        for (const i of deepest) if (i !== f.selected && i !== f.hovered) ring(i, .22 * depth[i] * k);
        for (const i of [f.selected, f.hovered]) if (i !== null && depth[i] > 0) ring(i, .8 * k);
      },
    };
  },
};

// A projected circle: centre plus two screen-space axis vectors. Drawn as short segments, cool violet.
function ellipse(fx, cx, cy, ax, ay, bx, by, size, alpha, flags) {
  const steps = Math.max(18, Math.min(48, Math.round(size / 2)));
  let px = cx + ax, py = cy + ay;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps * 6.2832, x = cx + ax * Math.cos(t) + bx * Math.sin(t), y = cy + ay * Math.cos(t) + by * Math.sin(t);
    fx.line(px, py, x, y, .8, .62, .7, 1, alpha * .5, alpha * .5, flags);
    px = x; py = y;
  }
}
