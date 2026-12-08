// Cursor has mass: idea points near the cursor lean toward it, as if it had a little gravity. Move the cursor
// fast (a flick) and the nearby ideas get dragged along, overshoot, and spring back to their orbits.
// The physics runs in screen pixels on a sparse set (only ideas near the cursor or still moving), then the
// offset is turned back into a world shift in ideaPosition, so picking and spokes follow the moved points.

const REACH = 130; // px: ideas farther than this from the cursor feel nothing
const SOFT = 26; // px: softens the pull near the cursor so ideas never collapse onto it
const MAX_LEAN = 14; // px: the furthest a resting idea leans

export default {
  id: 'cursor-mass',
  name: 'Cursor has mass',
  group: 'Interaction',
  description: 'Idea points near the cursor lean toward it; flick the cursor and they are flung along with it, then spring back.',
  setup(api) {
    const moving = new Map(); // idea -> {x, y, vx, vy} offset (px) and velocity (px/s)
    let size = 1, prev = null, cursorV = {x: 0, y: 0};

    return {
      frame(dt) {
        if (!dt) return moving.size > 0;
        const pointer = api.dragging ? null : api.pointer;
        // Cursor velocity, smoothed over a few frames so a single jittery event does not throw anything.
        if (pointer && prev) {
          const blend = 1 - Math.exp(-dt * 30);
          cursorV.x += ((pointer.x - prev.x) / dt - cursorV.x) * blend;
          cursorV.y += ((pointer.y - prev.y) / dt - cursorV.y) * blend;
        } else cursorV = {x: 0, y: 0};
        prev = pointer;
        const calm = api.reducedMotion;
        // Pick up ideas that just came within reach.
        if (pointer) {
          const n = api.ideas.length;
          for (let k = 0; k < n; k++) {
            if (moving.has(k)) continue;
            const q = api.ideaScreenOf(k);
            if (!q || Math.abs(q.x - pointer.x) > REACH || Math.abs(q.y - pointer.y) > REACH) continue;
            moving.set(k, {x: 0, y: 0, vx: 0, vy: 0});
          }
        }
        // A spring toward the lean target. Underdamped (ζ ≈ .45) so flicks overshoot a little and settle;
        // critically damped under reduced motion.
        const stiff = 90, damp = calm ? 2 * Math.sqrt(stiff) : 2 * .45 * Math.sqrt(stiff);
        const speed = Math.hypot(cursorV.x, cursorV.y);
        const steps = Math.ceil(dt / (1 / 120)), h = dt / steps;
        for (const [k, s] of moving) {
          const q = api.ideaScreenOf(k);
          if (!q) { moving.delete(k); continue; }
          // Rest position (where the host would draw it without us) is the drawn position minus our offset.
          const rx = q.x - s.x, ry = q.y - s.y;
          let tx = 0, ty = 0, near = 0;
          if (pointer) {
            const dx = pointer.x - rx, dy = pointer.y - ry, d = Math.hypot(dx, dy);
            if (d < REACH) {
              // Softened inverse-square pull, faded to nothing at the edge of reach.
              const edge = 1 - (d / REACH) ** 2;
              const pull = Math.min(MAX_LEAN, d * .5, 900 / (d * d + SOFT * SOFT) * d) * edge;
              near = edge;
              if (d > 1e-3) { tx = dx / d * pull; ty = dy / d * pull; }
            }
          }
          for (let j = 0; j < steps; j++) {
            let ax = (tx - s.x) * stiff - s.vx * damp, ay = (ty - s.y) * stiff - s.vy * damp;
            // Slingshot: a fast cursor drags nearby ideas along its path (friction with the moving mass).
            if (!calm && near > 0 && speed > 400) {
              const drag = 16 * near * near;
              ax += (cursorV.x * .3 - s.vx) * drag; ay += (cursorV.y * .3 - s.vy) * drag;
            }
            s.vx += ax * h; s.vy += ay * h;
            s.x += s.vx * h; s.y += s.vy * h;
          }
          // Keep flung ideas on a leash, then let them go once at rest.
          const r = Math.hypot(s.x, s.y);
          if (r > 60) { s.x *= 60 / r; s.y *= 60 / r; }
          if (near === 0 && r < .05 && Math.hypot(s.vx, s.vy) < .5) moving.delete(k);
        }
        return moving.size > 0;
      },
      draw(f) { size = Math.min(f.width, f.height); },
      ideaPosition(n, p) {
        const s = moving.get(n);
        if (!s || (s.x === 0 && s.y === 0)) return;
        // Screen px -> world: the screen's right and down axes (see blackhole.js project()) over the pixel scale.
        const {yaw, pitch, zoom} = api.view;
        const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
        const scale = size * .46 * zoom * (api.ideaScreenOf(n)?.perspective ?? 1);
        const ox = s.x / scale, oy = s.y / scale;
        return [p[0] + cy * ox - sy * sp * oy, p[1] + cp * oy, p[2] - sy * ox - cy * sp * oy];
      },
      dispose() { moving.clear(); },
    };
  },
};
