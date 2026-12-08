// Circadian ring: a thin 24-hour dial around the black hole. Its heat band is when you actually work (session
// time spread over the clock, local time), midnight at the top, turning clockwise; a bright mark is now.
// Hover the ring for the hour's numbers.
import { analyze } from './_D-text.js';
import { useStyles, el, place, approach, smooth, measure } from './_D-ui.js';

const BINS = 96; // quarter hours
const AMBER = [1, .7, .34], WHITE = [1, 1, 1];

export default {
  id: 'circadian-ring',
  name: 'Circadian ring',
  group: 'Smart',
  description: 'A thin 24-hour ring around the black hole shows your working hours as a heat band, with the current time marked.',
  setup(api) {
    const unstyle = useStyles(api);
    let heat = new Float32Array(BINS), starts = new Uint16Array(24), minutes = new Float32Array(24), total = 0;
    const labels = ['00', '06', '12', '18'].map(text => { const n = el(api, 'div', 'sbd sbd-hour', text); api.layer.append(n); return n; });
    const tip = el(api, 'div', 'sbd sbd-pill is-amber');
    api.layer.append(tip);
    let tipHour = -1, tipW = 0, alpha = 0, tipAlpha = 0;

    function rebuild() {
      const a = analyze(api.nodes);
      const raw = new Float32Array(BINS);
      starts = new Uint16Array(24); minutes = new Float32Array(24); total = a.sessions.length;
      for (const s of a.sessions) {
        const start = new Date(s.start);
        starts[start.getHours()]++;
        // Spread the session over the quarter hours it covered (at least ten minutes, at most six hours).
        const length = Math.min(6 * 36e5, Math.max(10 * 6e4, s.end - s.start));
        for (let t = s.start; t < s.start + length; t += 15 * 6e4) {
          const d = new Date(t), q = d.getHours() * 4 + Math.floor(d.getMinutes() / 15);
          const part = Math.min(15 * 6e4, s.start + length - t);
          raw[q] += part;
          minutes[d.getHours()] += part / 6e4;
        }
      }
      // A soft circular blur, so the band reads as a glow and not a bar chart.
      const out = new Float32Array(BINS);
      let peak = 0;
      for (let q = 0; q < BINS; q++) {
        let sum = 0;
        for (let k = -3; k <= 3; k++) sum += raw[(q + k + BINS) % BINS] * Math.exp(-k * k / 4.5);
        out[q] = sum;
        peak = Math.max(peak, sum);
      }
      for (let q = 0; q < BINS; q++) out[q] = peak ? Math.sqrt(out[q] / peak) : 0;
      heat = out;
      tipHour = -1;
    }
    rebuild();
    api.on('update', rebuild);

    const angleOf = hours => -Math.PI / 2 + hours / 24 * Math.PI * 2;
    let ring = null; // {x, y, r} this frame

    return {
      under(f) {
        // Sized to the hole, so it keeps its place as you zoom; it fades when it would leave the screen or vanish.
        const r = Math.max(46, f.shadowRadius * 2.75);
        const fit = Math.min(f.width, f.height) / 2;
        const goal = total ? (1 - smooth(r / fit, .78, .98)) * (f.region === null ? 1 : .35) : 0;
        alpha = approach(alpha, goal, f.dt || .016, 6);
        ring = alpha > .01 ? {x: f.home.x, y: f.home.y, r} : null;
        if (!ring) return;
        const {x, y} = ring, fx = f.fx;
        for (let q = 0; q < BINS; q++) {
          const a0 = angleOf(q / 4), a1 = angleOf((q + 1) / 4), h = heat[q];
          const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
          // A hairline track everywhere, a warm band where you work.
          fx.line(x + c0 * r, y + s0 * r, x + c1 * r, y + s1 * r, 1, ...WHITE, .06 * alpha, .06 * alpha);
          if (h > .02) {
            // Each quarter hour is pulled in by its own round caps, so neighbours meet instead of doubling up.
            const w = 1.2 + 2.6 * h, a = alpha * (.12 + .6 * h), trim = Math.min(.45, w * .5 / (r * (a1 - a0)));
            const b0 = a0 + (a1 - a0) * trim, b1 = a1 - (a1 - a0) * trim;
            fx.line(x + Math.cos(b0) * r, y + Math.sin(b0) * r, x + Math.cos(b1) * r, y + Math.sin(b1) * r, w,
              AMBER[0], AMBER[1] * (.85 + .15 * h), AMBER[2] * (.8 + .4 * h), a, a);
          }
        }
        for (let hr = 0; hr < 24; hr++) {
          const ang = angleOf(hr), major = hr % 6 === 0, c = Math.cos(ang), s = Math.sin(ang);
          const r0 = r + 4, r1 = r + (major ? 9 : 6);
          fx.line(x + c * r0, y + s * r0, x + c * r1, y + s * r1, major ? 1 : .8, ...WHITE, alpha * (major ? .4 : .18), alpha * (major ? .4 : .18));
        }
        // Now: a short bright needle across the band.
        const now = new Date(), hours = now.getHours() + now.getMinutes() / 60;
        const ang = angleOf(hours), c = Math.cos(ang), s = Math.sin(ang);
        fx.line(x + c * (r - 7), y + s * (r - 7), x + c * (r + 7), y + s * (r + 7), 1.6, ...WHITE, alpha * .95, alpha * .95);
        fx.glow(x + c * r, y + s * r, 12, ...WHITE, alpha * .35);
      },
      overlay(f) {
        let busy = false;
        labels.forEach((n, k) => {
          if (!ring) { place(n, 0, 0, 0); return; }
          const ang = angleOf(k * 6), d = ring.r + 20;
          place(n, ring.x + Math.cos(ang) * d - 12, ring.y + Math.sin(ang) * d - 12, alpha * .8);
        });
        // Hover: the hour under the pointer, when it is on the band.
        let hour = -1;
        const pt = api.pointer;
        if (ring && pt && !f.moving) {
          const rect = api.container.getBoundingClientRect();
          const dx = pt.x - rect.left - ring.x, dy = pt.y - rect.top - ring.y;
          if (Math.abs(Math.hypot(dx, dy) - ring.r) < 9) {
            const turn = (Math.atan2(dy, dx) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
            hour = Math.floor(turn / (Math.PI * 2) * 24) % 24;
          }
        }
        if (hour >= 0 && hour !== tipHour) {
          tipHour = hour;
          const h = String(hour).padStart(2, '0');
          tip.replaceChildren(el(api, 'b', '', `${h}:00–${h}:59`),
            el(api, 'i', '', `${starts[hour]} session${starts[hour] === 1 ? '' : 's'} started · ${(minutes[hour] / 60).toFixed(1)} h worked`));
          tipW = measure(tip).w;
        }
        const goal = hour >= 0 ? alpha : 0;
        tipAlpha = approach(tipAlpha, goal, f.dt || .016, 16);
        if (Math.abs(tipAlpha - goal) > .01) busy = true;
        if (ring && tipHour >= 0) {
          const ang = angleOf(tipHour + .5), d = ring.r + 34;
          const x = ring.x + Math.cos(ang) * d, y = ring.y + Math.sin(ang) * d;
          place(tip, Math.cos(ang) < -.25 ? x - tipW : Math.cos(ang) < .25 ? x - tipW / 2 : x, y - 9, tipAlpha);
        } else place(tip, 0, 0, 0);
        if (busy) api.requestFrame();
      },
      dispose() { for (const n of labels) n.remove(); tip.remove(); unstyle(); },
    };
  },
};
