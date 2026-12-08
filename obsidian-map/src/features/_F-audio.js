// Shared sound engine for the Sound features (pulsar-sonification, spatial-score).
// One AudioContext per map, made only when the user turns sound on (browsers require a gesture anyway), and one
// small speaker button that both features share. Sound always starts off and is never remembered between visits.
//
// Graph: voices -> dry bus ----------------------> master -> compressor -> speakers
//                -> reverb send -> convolver -> wet ^
// master ramps (no clicks) and the context is suspended while sound is off or the page is hidden.

import { useStyle, visibleArea, placeAt } from './_F-ui.js';

const engines = new WeakMap(); // map container -> engine

const ICON_ON = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3.5 7.5h2.6L10 4.4v11.2l-3.9-3.1H3.5z" fill="currentColor"/><path d="M13 7.2a3.6 3.6 0 0 1 0 5.6M15.2 5a6.6 6.6 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const ICON_OFF = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3.5 7.5h2.6L10 4.4v11.2l-3.9-3.1H3.5z" fill="currentColor"/><path d="M13.2 8l4 4m0-4l-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

const STYLE = `
.sbbh .sbbhF-sound { position: absolute; z-index: 4; left: 0; top: 0; width: 34px; height: 34px; padding: 0; margin: 0;
  display: inline-flex; align-items: center; justify-content: center; border-radius: 999px; pointer-events: auto;
  color: rgba(235, 235, 240, .55); background: rgba(14, 14, 17, .55); border: 1px solid rgba(255, 255, 255, .1);
  backdrop-filter: blur(10px); box-shadow: none; transition: color .2s, background .2s, border-color .2s; }
.sbbh .sbbhF-sound:hover, .sbbh .sbbhF-sound:focus-visible { color: #fff; background: rgba(255, 255, 255, .08); border-color: rgba(255, 255, 255, .22); }
.sbbh .sbbhF-sound[aria-pressed="true"] { color: #f4efe6; border-color: rgba(255, 214, 160, .35); }
.sbbh .sbbhF-sound svg { display: block; }
@media (prefers-reduced-motion: reduce) { .sbbh .sbbhF-sound { transition: none; } }`;

// A soft stereo hall: decaying noise, darker as it fades (high frequencies die first, like a real room).
function makeImpulse(ctx, seconds = 2.8) {
  const rate = ctx.sampleRate, length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length, white = Math.random() * 2 - 1;
      const k = .25 + .7 * t; // more smoothing later in the tail
      low += (white - low) * (1 - k);
      data[i] = low * Math.pow(1 - t, 2.6) * (i < rate * .012 ? i / (rate * .012) : 1);
    }
  }
  return buffer;
}

function createEngine(api) {
  const {doc, win} = api;
  const engine = {
    on: false, ctx: null, master: null, dry: null, send: null, clients: new Set(), listeners: new Set(), button: null,
  };
  const unstyle = useStyle(doc, 'F-sound', STYLE);

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'sbbhF-sound';
  engine.button = button;
  // Feature layers sit below the map's pointer canvas, so a clickable control has to live on the container itself.
  api.container.append(button);
  const paint = () => {
    button.replaceChildren(doc.importNode(new api.win.DOMParser().parseFromString((engine.on ? ICON_ON : ICON_OFF).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml').documentElement, true));
    button.setAttribute('aria-pressed', String(engine.on));
    button.setAttribute('aria-label', engine.on ? 'Turn map sound off' : 'Turn map sound on');
    button.title = engine.on ? 'Sound on' : 'Sound off';
  };
  paint();

  function build() {
    const Ctx = win.AudioContext || win.webkitAudioContext;
    if (!Ctx) return false;
    const ctx = new Ctx({latencyHint: 'interactive'});
    const master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = .01; comp.release.value = .25;
    master.connect(comp).connect(ctx.destination);
    const dry = ctx.createGain();
    dry.connect(master);
    const send = ctx.createGain();
    const reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = .8;
    send.connect(reverb).connect(wet).connect(master);
    Object.assign(engine, {ctx, master, dry, send});
    return true;
  }

  function setOn(on) {
    if (on === engine.on) return;
    if (on && !engine.ctx && !build()) return;
    engine.on = on;
    const {ctx, master} = engine;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    if (on) {
      ctx.resume();
      master.gain.linearRampToValueAtTime(.9, now + .6);
    } else {
      master.gain.linearRampToValueAtTime(0, now + .25);
      // Suspend once the fade is done, so a muted map costs no audio thread at all.
      win.setTimeout(() => { if (!engine.on && engine.ctx?.state === 'running') engine.ctx.suspend(); }, 320);
    }
    paint();
    for (const fn of engine.listeners) fn(on);
  }
  engine.setOn = setOn;
  button.addEventListener('click', () => setOn(!engine.on));
  // A hidden tab goes quiet; it comes back on its own only if sound was on.
  const onVisibility = () => {
    if (!engine.ctx || !engine.on) return;
    if (doc.hidden) engine.ctx.suspend(); else engine.ctx.resume();
  };
  doc.addEventListener('visibilitychange', onVisibility);

  // Keep the button in the visible bottom-left corner (the container can be wider than the window).
  let placedAt = -1;
  engine.place = now => {
    if (now === placedAt) return;
    placedAt = now;
    const box = visibleArea(api);
    placeAt(button, box.left + 16, box.bottom - 50);
  };

  engine.destroy = () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    button.remove();
    unstyle();
    engine.ctx?.close();
    engine.ctx = null;
  };
  return engine;
}

// Join the shared engine. Returns a small handle for one feature:
//   on, ctx, dry, send (reverb input), onChange(fn) -> off, leave()
export function joinSound(api) {
  let engine = engines.get(api.container);
  if (!engine) { engine = createEngine(api); engines.set(api.container, engine); engine.place(-1); }
  const client = {};
  engine.clients.add(client);
  const mine = new Set();
  return {
    get on() { return engine.on; },
    get ctx() { return engine.ctx; },
    get dry() { return engine.dry; },
    get send() { return engine.send; },
    // Call from a frame hook: keeps the shared button in place.
    place: now => engine.place(now),
    onChange(fn) { engine.listeners.add(fn); mine.add(fn); return () => { engine.listeners.delete(fn); mine.delete(fn); }; },
    leave() {
      for (const fn of mine) engine.listeners.delete(fn);
      engine.clients.delete(client);
      if (engine.clients.size === 0) { engine.destroy(); engines.delete(api.container); }
    },
  };
}

// Musical helpers: a minor pentatonic over A, so any set of notes played together stays consonant.
const PENTA = [0, 3, 5, 7, 10];
export function pentatonic(step, base = 110) {
  const octave = Math.floor(step / PENTA.length), k = ((step % PENTA.length) + PENTA.length) % PENTA.length;
  return base * Math.pow(2, octave + PENTA[k] / 12);
}
