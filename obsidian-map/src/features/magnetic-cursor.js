// Magnetic cursor: a thin reticle snaps onto the nearest star within 24 px of the cursor, and that star breathes.
// The snap is real: a click on empty space inside the reticle's pull selects the star it holds.
// The reticle glides between stars on a fast critically damped spring, so it never wobbles.

const SNAP = 24; // px from the star's edge
const KEEP = 30; // a held star is kept until the cursor is this far away (no flicker between neighbours)

export default {
  id: 'magnetic-cursor',
  name: 'Magnetic cursor',
  group: 'Interaction',
  description: 'A thin reticle snaps onto the nearest star within 24 px of the cursor and the star breathes; clicking selects it even if you missed by a little.',
  setup(api) {
    let target = null; // page index under the reticle
    const ret = {x: 0, y: 0, r: 0, a: 0, vx: 0, vy: 0, vr: 0};
    let last = null;

    function choose(f, pointer) {
      if (!pointer || api.dragging || (f.moving && api.moving && f.visibility.size && pick() === null)) return null;
      let best = null, bestD = Infinity;
      for (const p of f.points) {
        if ((f.visibility.get(api.nodes[p.i].region) ?? 1) < .5) continue;
        const d = Math.hypot(p.x - pointer.x, p.y - pointer.y) - p.radius;
        if (d < bestD) { bestD = d; best = p.i; }
      }
      if (target !== null && f.points[target]) {
        const p = f.points[target];
        const held = Math.hypot(p.x - pointer.x, p.y - pointer.y) - p.radius;
        // Stay on the held star unless it is out of range or another star is clearly closer.
        if (held <= KEEP && !(bestD < held - 6)) return target;
      }
      return bestD <= SNAP ? best : null;
    }
    // During a scripted flight the host ignores clicks, so the reticle should not promise one.
    const pick = () => (api.pointer ? api.pick(api.pointer.x, api.pointer.y) : null);

    // A click that missed every star but sat inside the reticle selects the held star, after the host has
    // finished handling the empty click (it clears the selection first).
    api.on('click-empty', () => {
      const held = target;
      if (held === null || api.moving) return;
      queueMicrotask(() => api.select(held));
    });

    return {
      frame(dt) {
        last = dt;
        return ret.a > .01 || Math.abs(ret.vx) + Math.abs(ret.vy) > .5;
      },
      draw(f) {
        const pointer = api.pointer;
        target = choose(f, pointer);
        const p = target === null ? null : f.points[target];
        const dt = Math.min(.05, last ?? f.dt ?? .016);
        // Spring the reticle toward its star: ω = 38 rad/s, critically damped (a crisp snap, no overshoot).
        const w = 38, k = w * w, c = 2 * w;
        if (p) {
          const r = p.radius * 1.25 + 7;
          if (ret.a < .02) { ret.x = p.x; ret.y = p.y; ret.r = r * 1.6; ret.vx = ret.vy = ret.vr = 0; }
          if (api.reducedMotion) { ret.x = p.x; ret.y = p.y; ret.r = r; } else {
            for (const [key, v, goal] of [['x', 'vx', p.x], ['y', 'vy', p.y], ['r', 'vr', r]]) {
              ret[v] += ((goal - ret[key]) * k - ret[v] * c) * dt;
              ret[key] += ret[v] * dt;
            }
          }
        }
        ret.a += ((p ? 1 : 0) - ret.a) * (api.reducedMotion ? 1 : 1 - Math.exp(-dt * (p ? 22 : 14)));
        if (ret.a < .01) return;
        const {fx} = f, a = ret.a, R = ret.r;
        // Four thin arcs with gaps on the diagonals, like a camera's focus brackets.
        const arcs = 4, span = Math.PI / 2 * .56, seg = 7;
        for (let q = 0; q < arcs; q++) {
          const mid = q * Math.PI / 2;
          for (let s = 0; s < seg; s++) {
            const a0 = mid - span / 2 + span * s / seg, a1 = mid - span / 2 + span * (s + 1) / seg;
            fx.line(ret.x + Math.cos(a0) * R, ret.y + Math.sin(a0) * R, ret.x + Math.cos(a1) * R, ret.y + Math.sin(a1) * R,
              .85, .9, .95, 1, .62 * a, .62 * a);
          }
          // A short tick pointing in, at the middle of each arc.
          const cx = Math.cos(mid), cy = Math.sin(mid);
          fx.line(ret.x + cx * (R + 4), ret.y + cy * (R + 4), ret.x + cx * (R - 1), ret.y + cy * (R - 1), .9, .9, .95, 1, 0, .7 * a);
        }
      },
      // The held star breathes: a slow 2.4 s swell in size and glow. Still under reduced motion or when paused.
      star(i, st) {
        if (i !== target) return;
        const breath = api.reducedMotion || !api.motion ? .6 : .5 - .5 * Math.cos(api.time * Math.PI * 2 / 2.4);
        st.size *= 1.06 + .16 * breath;
        st.glow *= 1.15 + .6 * breath;
        st.alpha *= 1.08;
      },
    };
  },
};
