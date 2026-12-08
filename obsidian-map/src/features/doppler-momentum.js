// Doppler momentum: each group's sessions in the last 15 days are compared with the 15 days before. Groups
// gaining pace blue-shift (coming toward you), groups slowing down red-shift (receding), with the strength of
// the shift set by how sharp the change is. A small spectral tag under each group label gives the number.
// "Now" is the newest session in the vault, so an old export still reads sensibly.
import { addStyle, DAY, isSession, CHIP_CSS } from './_c-util.js';

const WINDOW = 15 * DAY;
const BLUE = [.6, .78, 1.3], RED = [1.3, .62, .42];

export default {
  id: 'doppler-momentum',
  name: 'Doppler momentum',
  group: 'Time',
  description: 'Groups with more sessions in the last 15 days than the 15 before turn blue; slowing ones turn red.',
  setup(api) {
    let shift = new Float32Array(0); // per note: -1 (red) .. 1 (blue)
    let groups = [];
    addStyle(api, `
      .c-doppler { position: absolute; left: 0; top: 0; ${CHIP_CSS} padding: 3px 8px 3px 7px; font-size: 10px; font-weight: 500;
        display: flex; align-items: center; gap: 6px; will-change: transform, opacity; opacity: 0; transition: opacity .4s; }
      .c-doppler i { width: 34px; height: 5px; border-radius: 3px; position: relative;
        background: linear-gradient(90deg, #6f86ff, #b9d0ff 30%, #fff1d8 55%, #ff9a6b 80%, #d9452c); }
      .c-doppler i::after { content: ''; position: absolute; top: -2px; bottom: -2px; width: 1.5px; border-radius: 1px; background: #fff;
        box-shadow: 0 0 4px #fff; left: var(--x); }`);

    function plan() {
      for (const g of groups) g.el.remove();
      const nodes = api.nodes;
      const latest = Math.max(0, ...nodes.map(n => (isSession(n) ? n.facts.started : 0)));
      const counts = new Map();
      for (const n of nodes) {
        if (!isSession(n) || !n.facts.started) continue;
        const age = latest - n.facts.started, c = counts.get(n.region) ?? [0, 0];
        if (age < WINDOW) c[0]++; else if (age < 2 * WINDOW) c[1]++;
        counts.set(n.region, c);
      }
      const momentum = new Map();
      groups = [];
      for (const [name, [now, before]] of counts) {
        if (now + before < 3) continue;
        // Relative change, softened for small groups so two sessions do not read as a revolution.
        const m = (now - before) / (now + before + 4);
        momentum.set(name, m);
        const el = api.doc.createElement('div');
        el.className = 'c-doppler';
        const bar = api.doc.createElement('i'), text = api.doc.createElement('span');
        // The marker sits on the spectrum: left of the middle is blue, right is red.
        bar.style.setProperty('--x', `${(50 - 46 * Math.max(-1, Math.min(1, m * 1.5))).toFixed(0)}%`);
        const pct = before ? Math.round((now - before) / before * 100) : null;
        text.textContent = `${m >= 0 ? 'blueshift' : 'redshift'} ${pct === null ? `+${now}` : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`}`;
        el.title = `${now} sessions in the last 15 days, ${before} in the 15 before`;
        el.append(bar, text);
        api.layer.append(el);
        groups.push({name, el, shown: ''});
      }
      shift = Float32Array.from(nodes, n => Math.max(-1, Math.min(1, (momentum.get(n.region) ?? 0) * 2)));
    }
    plan();
    api.on('update', plan);

    return {
      star(i, s) {
        const m = shift[i];
        if (!m) return;
        const [cr, cg, cb] = m > 0 ? BLUE : RED, k = Math.abs(m) * .9, [r, g, b] = s.tint;
        s.tint = [r * (1 + (cr - 1) * k), g * (1 + (cg - 1) * k), b * (1 + (cb - 1) * k)];
      },
      idea(n, s) {
        const m = shift[api.ideas[n]?.page];
        if (!m) return;
        const [cr, cg, cb] = m > 0 ? BLUE : RED, k = Math.abs(m) * .6;
        s.tint = [1 + (cr - 1) * k, 1 + (cg - 1) * k, 1 + (cb - 1) * k];
      },
      link(a, b, s) {
        const m = (shift[a] + shift[b]) / 2;
        if (!m || shift[a] * shift[b] <= 0) return;
        const [cr, cg, cb] = m > 0 ? BLUE : RED, k = Math.abs(m) * .7;
        s.tint = [1 + (cr - 1) * k, 1 + (cg - 1) * k, 1 + (cb - 1) * k];
      },
      // Tags ride under the group labels and leave with them (a focused group or an open panel hides them).
      overlay(f) {
        const hide = f.region !== null || api.overlayOpen;
        for (const g of groups) {
          const r = api.regions[g.name];
          const show = hide || !r ? '0' : String(Math.round((f.visibility.get(g.name) ?? 1) * 100) / 100);
          if (g.shown !== show) g.el.style.opacity = g.shown = show;
          if (show === '0') continue;
          const p = f.project(api.spinPos(r.center));
          const x = Math.min(f.width - 60, Math.max(60, p.x)), y = Math.min(f.height - 70, Math.max(70, p.y));
          g.el.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + 22).toFixed(1)}px, 0) translateX(-50%)`;
        }
      },
      dispose() { for (const g of groups) g.el.remove(); },
    };
  },
};
