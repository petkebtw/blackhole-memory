// Spatial score: a low drone tuned to the hole, and a soft glass ping when the cursor finds a star. The ping is
// panned by the star's screen x and sent to the reverb by its depth (far stars sound far). Selecting a star rings
// a low fifth. Shares the muted-by-default sound engine and its speaker button with pulsar-sonification.
import { joinSound, pentatonic } from './_F-audio.js';

export default {
  id: 'spatial-score',
  name: 'Spatial score',
  group: 'Sound',
  description: 'A low drone tuned to the black hole; hovering a star rings a soft ping placed in stereo by where it sits, with more echo the farther away it is. Off until you press the speaker button.',
  setup(api) {
    const sound = joinSound(api);
    let drone = null, width = 1, lastPing = 0, lastStar = null, lastStarAt = 0;
    const rings = []; // visual echo of each ping: {x, y, born, r}

    // The drone: two low sines a fifth apart, beating slowly against detuned twins, through a breathing low-pass.
    function startDrone() {
      const {ctx} = sound;
      const out = ctx.createGain();
      out.gain.value = 0;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 260; filter.Q.value = .7;
      filter.connect(out);
      out.connect(sound.dry);
      const verb = ctx.createGain();
      verb.gain.value = .35;
      out.connect(verb).connect(sound.send);
      const oscs = [];
      for (const [freq, pan, level] of [[55, -.35, .5], [55.18, .35, .5], [82.41, -.15, .22], [82.62, .15, .22], [110.1, 0, .06]]) {
        const osc = ctx.createOscillator(), g = ctx.createGain(), p = ctx.createStereoPanner();
        osc.type = 'sine'; osc.frequency.value = freq; g.gain.value = level; p.pan.value = pan;
        osc.connect(g).connect(p).connect(filter);
        osc.start();
        oscs.push(osc);
      }
      // Very slow breathing on the filter, about one breath every 14 s.
      const lfo = ctx.createOscillator(), depth = ctx.createGain();
      lfo.frequency.value = .07; depth.gain.value = 90;
      lfo.connect(depth).connect(filter.frequency);
      lfo.start();
      oscs.push(lfo);
      out.gain.setTargetAtTime(.11, ctx.currentTime, 1.2);
      drone = {out, filter, oscs};
    }
    function stopDrone() {
      if (!drone || !sound.ctx) return;
      const d = drone, t = sound.ctx.currentTime;
      drone = null;
      d.out.gain.setTargetAtTime(0, t, .15);
      for (const o of d.oscs) o.stop(t + 1);
    }
    sound.onChange(on => { if (on) startDrone(); else stopDrone(); });

    // A glass ping: a sine plus an inharmonic partial (x2.76, like a struck glass) that dies faster.
    function ping(freq, pan, far, level = .2) {
      const {ctx} = sound, t = ctx.currentTime + .005;
      const out = ctx.createGain(), panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-.9, Math.min(.9, pan));
      out.connect(panner);
      const dry = ctx.createGain(), wet = ctx.createGain();
      dry.gain.value = 1 - .65 * far; wet.gain.value = .25 + .75 * far;
      panner.connect(dry).connect(sound.dry);
      panner.connect(wet).connect(sound.send);
      for (const [ratio, gain, decay] of [[1, level, 1.5], [2.76, level * .28, .45], [5.4, level * .07, .18]]) {
        const osc = ctx.createOscillator(), g = ctx.createGain();
        osc.frequency.value = freq * ratio;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(gain, t + .006);
        g.gain.exponentialRampToValueAtTime(.0001, t + decay);
        osc.connect(g).connect(out);
        osc.start(t); osc.stop(t + decay + .05);
      }
    }
    // Heavier stars (more links) ring lower, like bigger bells; each group gets its own register.
    const regionStep = new Map();
    function noteOf(i) {
      const node = api.nodes[i];
      if (!regionStep.has(node.region)) regionStep.set(node.region, regionStep.size % 3);
      const mass = Math.min(6, Math.round(Math.log2(1 + node.degree) * 1.5));
      return pentatonic(10 - mass + regionStep.get(node.region), 220);
    }
    function placeOf(i) {
      const p = api.screenOf(i);
      if (!p) return {pan: 0, far: .4, p};
      // perspective is about .75 (far side of the disc) to 1.4 (near side).
      return {pan: (p.x / width) * 2 - 1, far: Math.max(0, Math.min(1, (1.25 - p.perspective) / .5)), p};
    }

    api.on('hover', i => {
      if (i === null || !sound.on || api.dragging) return;
      const now = performance.now();
      // Sweeping across a crowd plays a gentle run, not a burst; the same star does not re-ring at once.
      if (now - lastPing < 70 || (i === lastStar && now - lastStarAt < 600)) return;
      lastPing = lastStarAt = now; lastStar = i;
      const {pan, far, p} = placeOf(i);
      ping(noteOf(i), pan, far);
      if (p && !api.reducedMotion) rings.push({i, born: now, r: p.radius});
    });
    api.on('select', i => {
      if (i === null || !sound.on) return;
      const {pan, far} = placeOf(i), f = noteOf(i) / 2;
      ping(f, pan * .5, far * .5, .16);
      ping(f * 1.5, pan * .5, far * .5, .1);
    });

    return {
      // The drone leans lower and a little louder as you fall toward the hole (gravitational redshift).
      frame(dt, now) {
        sound.place(now);
        if (!drone) return;
        const zoom = api.view.zoom, t = sound.ctx.currentTime;
        drone.out.gain.setTargetAtTime(.09 + .05 * Math.min(1, Math.log(Math.max(1, zoom)) / 2.3), t, .5);
        drone.filter.frequency.setTargetAtTime(300 - 70 * Math.min(1, Math.log(Math.max(1, zoom)) / 2.3), t, .5);
        return rings.length > 0;
      },
      // Each ping leaves a faint ring that widens and fades, so you can see which star you heard.
      draw(f) {
        width = f.width;
        if (!rings.length) return;
        const now = performance.now();
        for (let k = rings.length - 1; k >= 0; k--) {
          const ring = rings[k], age = (now - ring.born) / 900;
          const p = f.points[ring.i];
          if (age >= 1 || !p) { rings.splice(k, 1); continue; }
          const r = p.radius + 3 + 22 * (1 - (1 - age) ** 3), a = .32 * (1 - age) ** 2;
          const n = 28;
          for (let s = 0; s < n; s++) {
            const a0 = s / n * Math.PI * 2, a1 = (s + 1) / n * Math.PI * 2;
            f.fx.line(p.x + Math.cos(a0) * r, p.y + Math.sin(a0) * r, p.x + Math.cos(a1) * r, p.y + Math.sin(a1) * r,
              .7, .85, .92, 1, a, a);
          }
        }
      },
      dispose() { stopDrone(); sound.leave(); },
    };
  },
};
