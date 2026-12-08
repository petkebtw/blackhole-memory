// Kerr spin: the hole spins as fast as you have been working. Spin a (0..1) = tool calls in the last 7 days,
// relative to your busiest 7 days on record. The accretion shader (src/accretion.js, scene.kerr) then pulls the
// disc's inner edge in, beams the approaching side harder, warps and twists the outer disc, drags passing light
// rays (a lopsided shadow) and lights a faint blue sheen just outside the horizon. On the map, frame dragging
// twists the inner stars ahead in the spin direction, and faint dust motes orbit the hole, faster the closer
// they are (Lense-Thirring precession falls off as 1/r^3). Hover the hole to read the spin.
import { DAY, activityNow, floating, place, sessionsOf, LABEL_CSS, smooth } from './_A-util.js';

const MOTES = 72;

export default {
  id: 'kerr-spin',
  name: 'Kerr spin',
  group: 'Spacetime',
  description: 'The hole spins with your tool calls from the last 7 days: a lopsided, warped disc, a faint glowing ergosphere and frame-dragged stars near the centre.',
  setup(api) {
    let spin = 0, eased = 0, tools = 0;
    const label = floating(api, 'sbbh-kerr-label', LABEL_CSS + 'text-align:center;');
    let labelAlpha = 0, pointer = null;
    // Tracked on the container: the Home button sits on the hole and would hide the pointer from the canvas.
    api.listen(api.container, 'pointermove', e => { const r = api.container.getBoundingClientRect(); pointer = {x: e.clientX - r.left, y: e.clientY - r.top}; });
    api.listen(api.container, 'pointerleave', () => { pointer = null; });

    function measure() {
      const sessions = sessionsOf(api.nodes);
      const now = activityNow(sessions, 7 * DAY);
      tools = 0;
      for (const s of sessions) if (s.facts.started > now - 7 * DAY && s.facts.started <= now) tools += s.facts.toolCalls;
      // Busiest 7-day window on record (two pointers over the sorted sessions).
      let best = 0, sum = 0, lo = 0;
      for (let hi = 0; hi < sessions.length; hi++) {
        sum += sessions[hi].facts.toolCalls;
        while (sessions[hi].facts.started - sessions[lo].facts.started > 7 * DAY) sum -= sessions[lo++].facts.toolCalls;
        best = Math.max(best, sum);
      }
      // Never fully still (a = .12) so the feature can be seen, never extremal (a = .98).
      spin = tools > 0 && best > 0 ? .12 + .86 * Math.min(1, tools / best) : .12;
      label.textContent = `Spin a = ${spin.toFixed(2)}  ·  ${tools.toLocaleString('en-US')} tool calls in 7 days`;
    }
    measure();
    api.on('update', measure);

    // Dust motes on circular orbits in the map plane, spread so more sit near the hole.
    const motes = Array.from({length: MOTES}, (_, k) => {
      const u = ((k * 0.618034) % 1), v = ((k * 0.754877 + .31) % 1);
      return {r: api.lensRadius * 1.6 + .36 * u ** 1.4, phase: v * 6.2832, z: (((k * 0.5698) % 1) - .5) * .03,
        bright: .55 + .45 * ((k * 0.381966) % 1)};
    });
    // Angular speed: the map's own slow turn plus frame dragging (~a/r^3), capped near the horizon.
    const omega = r => .05 + Math.min(1.1, eased * .0042 / (r * r * r));
    // Twist of the star layout: how far ahead frame dragging carries a star at radius r (radians).
    const twist = r => eased * Math.min(.42, .006 / (r * r * r));

    return {
      frame(dt) {
        const goal = spin;
        if (api.reducedMotion || !api.motion) eased = goal;
        else eased += (goal - eased) * (1 - Math.exp(-dt * 1.2));
        if (Math.abs(goal - eased) < 1e-4) eased = goal;
        api.scene.kerr = eased;
        return Math.abs(goal - eased) > 1e-4;
      },
      position(i, p) {
        const r = Math.hypot(p[0], p[1]);
        if (r < 1e-4) return p;
        const a = twist(r), c = Math.cos(a), s = Math.sin(a);
        return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
      },
      under(f) {
        const {fx, MASKED} = f, t = f.time, turn = api.spin;
        for (const m of motes) {
          const w = omega(m.r), head = m.phase + turn + t * w;
          // Trail length follows the speed, so the inner motes read as quick streaks and the outer as dots.
          const trail = Math.min(.55, .12 + w * .4);
          const fade = smooth(api.lensRadius * 1.3, api.lensRadius * 2.2, m.r) * (1 - smooth(.3, .5, m.r));
          // Motes are map-scale decoration: they bow out as you zoom into the hole itself.
          const alpha = .2 * m.bright * fade * eased ** .5 * (1 - smooth(2.5, 5, api.view.zoom));
          if (alpha < .004) continue;
          let prev = null;
          for (let k = 0; k <= 4; k++) {
            const a = head - trail * k / 4;
            const q = f.project([m.r * Math.cos(a), m.r * Math.sin(a) * .9, m.z]);
            if (prev) fx.line(prev.x, prev.y, q.x, q.y, .8, .72, .84, 1, alpha * (1 - (k - 1) / 4), alpha * (1 - k / 4), MASKED);
            else fx.glow(q.x, q.y, 5, .72, .84, 1, alpha * .8, MASKED);
            prev = q;
          }
        }
      },
      overlay(f) {
        // The spin readout fades in while the pointer rests on the hole.
        const ptr = pointer, near = ptr && Math.hypot(ptr.x - f.home.x, ptr.y - f.home.y) < Math.max(26, f.shadowRadius * 1.6);
        labelAlpha += ((near && !f.moving ? 1 : 0) - labelAlpha) * .18;
        if (labelAlpha < .01) { if (label._o !== '0.00') place(label, 0, 0, 0); return; }
        place(label, f.home.x, f.home.y + Math.max(30, f.shadowRadius * 1.9), labelAlpha, ' translate(-50%, 0)');
        if (Math.abs((near ? 1 : 0) - labelAlpha) > .01) api.requestFrame();
      },
      dispose() { delete api.scene.kerr; },
    };
  },
};
