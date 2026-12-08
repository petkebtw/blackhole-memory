// Big Bang boot: on load every note starts at the singularity and flies out to its place in the order it was
// written, so the opening seconds replay the vault's history. About 6 s, then the map is exactly as normal.
// Any input (click, drag, wheel, key) fast-forwards to the end in half a second. Off with reduced motion.
import { addStyle, clamp, hash, noteTimes, onUserInput, shortDate, smooth, visibleBox, CAPTION_CSS } from './_c-util.js';

const BIRTHS = [0.35, 4.3];   // seconds: first and last note leave the singularity
const FLIGHT = 1.5;           // seconds each note takes to reach its place
const END = BIRTHS[1] + FLIGHT + .2;
const SKIP = .5;              // fast-forward length after input

export default {
  id: 'big-bang',
  name: 'Big Bang boot',
  group: 'Time',
  description: 'On load every note bursts out of the singularity in the order it was written, replaying your history in about 6 seconds (any input skips).',
  setup(api) {
    if (api.reducedMotion || !api.motion) return {};
    let clock = 0, skipAt = null, done = false;
    let birth = [], growth = new Float32Array(0), cache = [], times = [], span = [0, 0];

    // Birth time of each note: half its rank, half its real date, so busy weeks burst and quiet gaps breathe.
    function plan() {
      const nodes = api.nodes, t = noteTimes(nodes, api.neighbors);
      const dated = t.filter(Boolean).sort((a, b) => a - b);
      span = dated.length ? [dated[0], dated.at(-1)] : [0, 0];
      const order = nodes.map((_, i) => i).sort((a, b) => (t[a] || span[0]) - (t[b] || span[0]) || a - b);
      const rank = new Float32Array(nodes.length);
      order.forEach((i, r) => { rank[i] = nodes.length > 1 ? r / (nodes.length - 1) : 0; });
      birth = nodes.map((_, i) => {
        const real = span[1] > span[0] && t[i] ? (t[i] - span[0]) / (span[1] - span[0]) : rank[i];
        return BIRTHS[0] + (BIRTHS[1] - BIRTHS[0]) * (.5 * rank[i] + .5 * real);
      });
      times = order.map(i => ({at: birth[i], time: t[i]})).filter(x => x.time);
      cache = nodes.map(() => [0, 0, 0]);
      growth = Float32Array.from(nodes, (_, i) => grow(i));
    }

    // Fast-forward: everything still in flight finishes in SKIP seconds.
    const skip = () => { if (!done && skipAt === null) skipAt = clock; };
    onUserInput(api, skip);
    // New data mid-replay: just finish, so no note is ever left displaced.
    api.on('update', () => { if (!done) skipAt ??= clock; plan(); });

    // A date ticker under the map while history replays: text changes once per day, not per frame.
    addStyle(api, `
      .c-bang { position: absolute; left: 50%; top: 74px; transform: translateX(-50%); text-align: center; ${CAPTION_CSS}
        transition: opacity .6s; opacity: 0; }
      .c-bang { transition: opacity .6s; }
      .c-bang.is-fading { opacity: 0; }
      .c-bang b { display: block; font-weight: 500; font-size: 13px; color: #fff; letter-spacing: .02em; }
      .c-bang i { display: block; margin: 7px auto 0; width: 160px; height: 1px; background: rgba(255,255,255,.14); overflow: hidden; font-style: normal; }
      .c-bang i::after { content: ''; display: block; height: 100%; background: linear-gradient(90deg, rgba(150,190,255,.2), #fff);
        transform-origin: 0 0; transform: scaleX(var(--p, 0)); }`);
    const ticker = api.doc.createElement('div');
    ticker.className = 'c-bang';
    const dateEl = api.doc.createElement('b'), noteEl = api.doc.createElement('span'), bar = api.doc.createElement('i');
    ticker.append(dateEl, noteEl, bar);
    api.layer.append(ticker);
    ticker.style.left = `${Math.round(visibleBox(api).x)}px`;
    let shownDay = '', shownCount = -1;

    // How far note i has travelled out (0 at the singularity, 1 home), with an ease-out like a real expansion.
    function grow(i) {
      const local = clamp((clock - birth[i]) / FLIGHT);
      let g = 1 - (1 - local) ** 3;
      if (skipAt !== null) g += (1 - g) * smooth(clock, skipAt, skipAt + SKIP);
      return g;
    }
    plan();

    return {
      frame(dt) {
        if (done) return false;
        clock += Math.min(dt, .05);
        if (clock > END || (skipAt !== null && clock > skipAt + SKIP)) {
          done = true;
          ticker.classList.add('is-fading');
          api.win.setTimeout(() => ticker.remove(), 800);
          return true;
        }
        for (let i = 0; i < growth.length; i++) growth[i] = grow(i);
        // Ticker: the date the replay has reached, and how many notes exist by then.
        const at = skipAt !== null ? END : clock;
        let k = 0;
        while (k < times.length && times[k].at <= at) k++;
        const day = k ? shortDate(times[k - 1].time) : '';
        if (day !== shownDay) dateEl.textContent = shownDay = day;
        if (k !== shownCount) { noteEl.textContent = `${k} note${k === 1 ? '' : 's'}`; shownCount = k; }
        ticker.style.setProperty('--p', (clamp((at - BIRTHS[0]) / (BIRTHS[1] - BIRTHS[0]))).toFixed(3));
        ticker.style.opacity = skipAt !== null ? '0' : String(smooth(clock, .2, .8) * (1 - smooth(clock, END - 1, END - .2)));
        return true;
      },
      // Scale each note's position toward the singularity. Ideas follow their page on their own.
      position(i, p) {
        if (done) return undefined;
        const g = growth[i] ?? 1, c = cache[i];
        if (!c) return undefined;
        // A slight outward overshoot as it arrives, then settle: the expansion "breathes" once.
        const s = g * (1 + .06 * Math.sin(Math.PI * clamp((g - .55) / .45)));
        c[0] = p[0] * s; c[1] = p[1] * s; c[2] = p[2] * s;
        return c;
      },
      ideaPosition(n, p) {
        if (done) return undefined;
        const page = api.ideas[n]?.page, g = growth[page] ?? 1;
        if (g >= 1) return undefined;
        // Pull the idea's offset in too, so each page unfolds its ideas as it lands.
        const c = cache[page], k = smooth(g, .55, 1);
        return [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k, c[2] + (p[2] - c[2]) * k];
      },
      star(i, s) {
        if (done) return;
        const g = growth[i] ?? 1;
        if (g <= 0) { s.hidden = true; return; }
        // Newborn stars burn hot and blue-white, then cool to their normal colour as they arrive.
        const heat = 1 - smooth(g, .05, .9);
        s.alpha *= smooth(g, 0, .08) * (1 + 1.4 * heat);
        s.size *= 1 + .9 * heat;
        s.glow *= 1 + 1.5 * heat;
        s.tint = [s.tint[0] * (1 - .25 * heat), s.tint[1] * (1 - .1 * heat), s.tint[2] * (1 + .2 * heat)];
      },
      idea(n, s) {
        if (done) return;
        const g = growth[api.ideas[n]?.page] ?? 1;
        if (g <= .5) { s.hidden = true; return; }
        s.alpha *= smooth(g, .5, 1);
      },
      link(a, b, s) {
        if (done) return;
        const g = Math.min(growth[a] ?? 1, growth[b] ?? 1);
        if (g <= 0) { s.hidden = true; return; }
        s.alpha *= smooth(g, .6, 1);
      },
      // The first instant: a white flash at the singularity and a faint expanding shell.
      draw(f) {
        if (done) return;
        const flash = Math.exp(-clock * 2.2) * (skipAt === null ? 1 : 1 - smooth(clock, skipAt, skipAt + SKIP));
        if (flash < .01) return;
        const {x, y} = f.home, base = Math.min(f.width, f.height);
        f.fx.glow(x, y, base * (.08 + .25 * (1 - flash)), 1, .95, .9, .55 * flash);
        f.fx.star(x, y, 30 + 60 * (1 - flash), 1.4, 1.35, 1.3, flash);
        const shell = base * .12 * (1 + clock * 1.6);
        for (let k = 0; k < 48; k++) {
          const a0 = k / 48 * 6.2832, a1 = (k + 1) / 48 * 6.2832, wobble = 1 + .03 * (hash(k) - .5);
          f.fx.line(x + Math.cos(a0) * shell * wobble, y + Math.sin(a0) * shell * .55 * wobble,
            x + Math.cos(a1) * shell, y + Math.sin(a1) * shell * .55, 1.4, .8, .88, 1, .35 * flash, .35 * flash);
        }
      },
      dispose() { ticker.remove(); },
    };
  },
};
