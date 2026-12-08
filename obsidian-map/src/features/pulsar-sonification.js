// Pulsar sonification: focus a group and its busiest sessions become pulsars. Each spins at a rate set by its
// tool calls per minute; its beam sweeps past you once per turn (a sharp flash, plus a weaker interpulse half a
// turn later), and with sound on each main pulse is a soft tuned thump panned to where the star sits.
// Visual pulses run on the map clock, so they stop when motion is paused; reduced motion keeps a steady glow.
import { joinSound, pentatonic } from './_F-audio.js';
import { useStyle, visibleArea, placeAt, GLASS, FONT } from './_F-ui.js';

const MAX_PULSARS = 9;
const CSS = `
.sbbh .sbbhF-pulsar-note { position: absolute; left: 0; top: 0; padding: 5px 10px; font: 500 11px/16px ${FONT};
  letter-spacing: -.005em; color: rgba(236, 236, 240, .82); white-space: nowrap; opacity: 0; transition: opacity .4s; ${GLASS}
  border-radius: 999px; box-shadow: none; }
.sbbh .sbbhF-pulsar-note.is-shown { opacity: 1; }
.sbbh .sbbhF-pulsar-note b { font-weight: 600; color: #fff; }
@media (prefers-reduced-motion: reduce) { .sbbh .sbbhF-pulsar-note { transition: none; } }`;

export default {
  id: 'pulsar-sonification',
  name: 'Pulsar sonification',
  group: 'Sound',
  description: 'Focus a group and its busiest sessions turn into pulsars that flash, and with sound on tick, at a rate set by their tool calls per minute.',
  setup(api) {
    const sound = joinSound(api);
    const unstyle = useStyle(api.doc, 'F-pulsar', CSS);
    const note = api.doc.createElement('div');
    note.className = 'sbbhF-pulsar-note';
    note.setAttribute('aria-live', 'polite');
    api.layer.append(note);

    let pulsars = [], lookup = new Set(), region = null, width = 1;
    // Sessions in a group, busiest first. Rate: tool calls per minute of session time (sessions without an end
    // time count as half an hour). Spin frequency grows with the log of that rate: 0.4 Hz idle to ~2 Hz frantic.
    function build(name) {
      const list = [];
      api.nodes.forEach((node, i) => {
        const f = node.facts;
        if (node.region !== name || f?.type !== 'session' || !(f.toolCalls > 0)) return;
        const minutes = f.ended > f.started ? Math.max(1, (f.ended - f.started) / 60000) : 30;
        const rate = f.toolCalls / minutes;
        list.push({i, rate, calls: f.toolCalls, hz: .4 + .55 * Math.log2(1 + rate)});
      });
      list.sort((a, b) => b.calls - a.calls);
      pulsars = list.slice(0, MAX_PULSARS);
      lookup = new Set(pulsars.map(p => p.i));
      // Pitch: slow pulsars low, fast ones high, on one consonant scale so the ensemble never clashes.
      const byRate = [...pulsars].sort((a, b) => a.hz - b.hz);
      byRate.forEach((p, k) => { p.freq = pentatonic(k, 110); });
      for (const p of pulsars) {
        p.phase = ((p.i * 0.6180339887) % 1); // fixed phase per star, so pulsars do not all fire together
        p.tilt = .35 + .5 * ((p.i * 0.7548776662) % 1); // how far the spin axis leans from our line of sight
        p.next = null; // next scheduled pulse (map time, s)
      }
      if (pulsars.length) {
        const fastest = byRate[byRate.length - 1];
        const b = api.doc.createElement('b');
        b.textContent = `${pulsars.length} pulsar${pulsars.length === 1 ? '' : 's'}`;
        note.replaceChildren(b, ` · up to ${fastest.rate.toFixed(fastest.rate < 10 ? 1 : 0)} tool calls / min`);
      }
      note.classList.toggle('is-shown', pulsars.length > 0);
    }
    const refresh = () => { region = api.region; if (region) build(region); else { pulsars = []; lookup = new Set(); note.classList.remove('is-shown'); } };
    api.on('update', refresh);

    // A pulse: a short tuned thump with a breath of filtered noise on top, like a radio-telescope pulse.
    let noise = null;
    function thump(when, p, level) {
      const {ctx} = sound;
      if (!noise) {
        noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * .08), ctx.sampleRate);
        const d = noise.getChannelData(0);
        for (let k = 0; k < d.length; k++) d[k] = (Math.random() * 2 - 1) * (1 - k / d.length) ** 3;
      }
      const at = api.screenOf(p.i);
      const pan = ctx.createStereoPanner();
      pan.pan.value = at ? Math.max(-.85, Math.min(.85, (at.x / width) * 2 - 1)) : 0;
      const out = ctx.createGain();
      out.gain.value = level;
      out.connect(pan).connect(sound.dry);
      const verb = ctx.createGain();
      verb.gain.value = .45;
      pan.connect(verb).connect(sound.send);
      const osc = ctx.createOscillator(), env = ctx.createGain();
      osc.frequency.setValueAtTime(p.freq * 1.5, when);
      osc.frequency.exponentialRampToValueAtTime(p.freq, when + .05);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(1, when + .003);
      env.gain.exponentialRampToValueAtTime(.0001, when + .22);
      osc.connect(env).connect(out);
      osc.start(when); osc.stop(when + .25);
      const src = ctx.createBufferSource(), band = ctx.createBiquadFilter(), ng = ctx.createGain();
      src.buffer = noise;
      band.type = 'bandpass'; band.frequency.value = p.freq * 8; band.Q.value = 2.5;
      ng.gain.value = .35;
      src.connect(band).connect(ng).connect(out);
      src.start(when);
    }

    // Beam angle at map time t: one turn per period; the main pulse is when it points at us (angle 0).
    const turn = (p, t) => t * p.hz + p.phase;
    // Flash brightness from a turn count: a sharp peak at each whole turn, a weaker one half way (interpulse).
    const flash = x => {
      const f = x - Math.floor(x);
      const main = Math.exp(-Math.min(f, 1 - f) * 38);
      const g = Math.abs(f - .5);
      return main + .35 * Math.exp(-g * 38);
    };

    return {
      frame(dt, clock) {
        sound.place(clock);
        if (api.region !== region) refresh();
        if (pulsars.length) { const box = visibleArea(api); placeAt(note, box.left + 58, box.bottom - 47); }
        // Schedule pulses a little ahead on the audio clock, from the same map clock the flashes use.
        if (!sound.on || !pulsars.length || !api.motion || !sound.ctx || sound.ctx.state !== 'running') {
          for (const p of pulsars) p.next = null;
          return;
        }
        const now = api.time, ahead = .15, base = sound.ctx.currentTime;
        for (const p of pulsars) {
          if (p.next === null) p.next = (Math.ceil(turn(p, now)) - p.phase) / p.hz;
          while (p.next < now + ahead) {
            if (p.next >= now - .02) thump(base + Math.max(0, p.next - now) + .01, p, .1 + .04 * Math.min(1, p.calls / 150));
            p.next += 1 / p.hz;
          }
        }
      },
      draw(f) {
        width = f.width;
        if (!pulsars.length) return;
        const still = api.reducedMotion, fade = f.visibility.get(region) ?? 1;
        for (const p of pulsars) {
          const at = f.points[p.i];
          if (!at) continue;
          const x = turn(p, f.time), angle = x * Math.PI * 2;
          const bright = still ? .35 : flash(x);
          const r = at.radius, cool = [.78, .88, 1];
          // The pulse itself: a cool flare on the star that snaps on and decays.
          f.fx.glow(at.x, at.y, r * 3 + 10 + 26 * bright, cool[0], cool[1], cool[2], fade * (.18 + .55 * bright), f.MASKED);
          if (bright > .15) f.fx.star(at.x, at.y, r * 1.5 + 6 + 10 * bright, 1, 1, 1, fade * .75 * bright, f.MASKED);
          // The two beams: a thin pair sweeping round a tilted axis (foreshortened), brightest as they face us.
          if (still) continue;
          const len = r * 3 + 44;
          const bx = Math.sin(angle), by = Math.cos(angle) * p.tilt;
          const a = fade * (.3 + .6 * bright);
          // Each beam: a soft wide sheath with a fine bright core, both fading out from the star.
          for (const [sx, k] of [[1, 1], [-1, .7]]) {
            const ex = at.x + sx * bx * len, ey = at.y - sx * by * len;
            f.fx.line(at.x, at.y, ex, ey, 4, .5, .72, 1, a * k * .22, 0, f.MASKED);
            f.fx.line(at.x, at.y, ex, ey, 1.1, .72, .86, 1, a * k, 0, f.MASKED);
          }
        }
      },
      // Pulsars burn blue-white (young neutron stars are hot), so they stand out in the group even between pulses.
      star(i, st) {
        if (!lookup.has(i)) return;
        st.tint = [.74, .86, 1];
        st.size *= 1.15;
      },
      dispose() { sound.leave(); unstyle(); },
    };
  },
};
