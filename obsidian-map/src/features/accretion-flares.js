// Accretion flares: every session of the last 14 days is a hot spot orbiting in the accretion disc. Its size and
// brightness follow the session's tool calls; newer sessions orbit closer in (hotter, faster), older ones have
// drifted outward. Now and then a flare erupts and decays, like the X-ray flares of a real disc. The spots are
// drawn by the accretion shader itself (src/accretion.js reads scene.flares), so they are lensed with the disc,
// and show up in its lensed image above and below the hole. Hover the hole to read what they are.
import { DAY, activityNow, floating, place, sessionsOf, LABEL_CSS } from './_A-util.js';
import { MAX_FLARES } from '../accretion.js';

const WINDOW = 14 * DAY;

export default {
  id: 'accretion-flares',
  name: 'Accretion flares',
  group: 'Spacetime',
  description: 'Each session from the last 14 days is a hot spot orbiting in the accretion disc, sized by its tool calls; busy days burn brightest.',
  setup(api) {
    const flares = new Float32Array(MAX_FLARES * 4);
    let base = [];        // [{radius, angle, strength, width, period, offset}]
    const label = floating(api, 'sbbh-flare-label', LABEL_CSS + 'text-align:center;color:rgba(255,214,170,.88);');
    let labelAlpha = 0, pointer = null;
    api.listen(api.container, 'pointermove', e => { const r = api.container.getBoundingClientRect(); pointer = {x: e.clientX - r.left, y: e.clientY - r.top}; });
    api.listen(api.container, 'pointerleave', () => { pointer = null; });

    function measure() {
      const sessions = sessionsOf(api.nodes), now = activityNow(sessions, WINDOW);
      const recent = sessions.filter(s => s.facts.started > now - WINDOW && s.facts.started <= now).slice(-MAX_FLARES);
      const most = Math.max(1, ...recent.map(s => s.facts.toolCalls));
      base = recent.map(s => {
        const age = (now - s.facts.started) / WINDOW;            // 0 = just now, 1 = two weeks ago
        const weight = Math.sqrt(s.facts.toolCalls / most);
        const h = Math.sin(s.facts.started * 1e-7 + s.i * 12.9898) * 43758.5453;
        const rand = h - Math.floor(h);
        return {radius: 5.2 + 5.6 * age ** .8, angle: rand * 6.2832, strength: .4 + 1.4 * weight, width: .3 + .5 * weight,
          period: 7 + 9 * rand, offset: rand * 40};
      });
      const tools = recent.reduce((sum, s) => sum + s.facts.toolCalls, 0);
      label.textContent = base.length
        ? `${base.length} flare${base.length === 1 ? '' : 's'}  ·  ${tools.toLocaleString('en-US')} tool calls in 14 days`
        : 'No sessions in the last 14 days';
      fill(api.time);
    }
    function fill(t) {
      const erupt = !api.reducedMotion;
      base.forEach((b, k) => {
        // Eruption: a quick rise and a slow exponential decay, once per period, staggered per flare.
        const phase = ((t + b.offset) % b.period) / b.period;
        const burst = erupt ? Math.min(1, phase * 25) * Math.exp(-phase * 7) : 0;
        flares.set([b.radius, b.angle, b.strength * (.65 + 1.3 * burst), b.width * (1 + .35 * burst)], k * 4);
      });
      api.scene.flares = base.length ? flares.subarray(0, base.length * 4) : null;
    }
    measure();
    api.win.__dbgA = api;
    api.on('update', measure);

    return {
      frame() { fill(api.time); },
      overlay(f) {
        const near = pointer && Math.hypot(pointer.x - f.home.x, pointer.y - f.home.y) < Math.max(26, f.shadowRadius * 1.6);
        labelAlpha += ((near && !f.moving ? 1 : 0) - labelAlpha) * .18;
        if (labelAlpha < .01) { if (label._o !== '0.00') place(label, 0, 0, 0); return; }
        place(label, f.home.x, f.home.y - Math.max(30, f.shadowRadius * 1.9), labelAlpha, ' translate(-50%, -100%)');
        if (Math.abs((near ? 1 : 0) - labelAlpha) > .01) api.requestFrame();
      },
      dispose() { delete api.scene.flares; },
    };
  },
};
