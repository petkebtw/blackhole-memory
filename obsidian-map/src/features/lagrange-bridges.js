// Lagrange bridges: a few notes sit at the balance point between two big hubs: they share about as much with one
// hub's neighbourhood as with the other's, and the two hubs otherwise have little in common. Like a body at a
// Lagrange point, they hold the two systems together. Each gets a small stable-orbit marker (a thin ring with a
// tiny satellite), faint guide lines to both hubs, and a small "bridge" label once you zoom in a little.
import { ease, labelStyle } from './_E-util.js';

const MAX_BRIDGES = 10;
const MIN_SCORE = .28;

const CSS = `
.sbbh-feature .sbE-bridge { position: absolute; left: 0; top: 0; will-change: transform, opacity; pointer-events: none;
  font: 500 9.5px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .16em; text-transform: uppercase; white-space: nowrap;
  color: #cfe6ff; text-shadow: 0 0 6px #000, 0 0 2px #000; opacity: 0; transition: none; }
.sbbh-feature .sbE-bridge small { display: block; margin-top: 3px; font-size: 9px; letter-spacing: .02em; text-transform: none; color: #9fb4cc; }
`;

export default {
  id: 'lagrange-bridges',
  name: 'Lagrange bridges',
  group: 'Gravity',
  description: "Notes that tie two hubs together about equally get a small stable-orbit marker labelled 'bridge'.",
  setup(api) {
    const removeStyle = labelStyle(api, 'sbE-bridge-style', CSS);
    let bridges = [];
    const short = text => { text = String(text ?? ''); return text.length > 26 ? text.slice(0, 25) + '…' : text; };

    function build() {
      for (const b of bridges) b.label.remove();
      const nodes = api.nodes ?? [], hood = (api.neighbors ?? []).map(list => new Set(list));
      const ranked = nodes.map((n, i) => i).sort((a, b) => nodes[b].degree - nodes[a].degree);
      const cut = Math.max(8, nodes[ranked[Math.min(ranked.length - 1, 24)]]?.degree ?? 8);
      const hub = new Set(ranked.filter(i => nodes[i].degree >= cut));
      const shared = (a, b) => { let k = 0; for (const x of hood[a]) if (hood[b].has(x)) k++; return k; };
      const found = [];
      nodes.forEach((node, j) => {
        if (hub.has(j)) return;
        const near = [...hood[j]].filter(i => hub.has(i));
        let best = null;
        for (let x = 0; x < near.length; x++) for (let y = x + 1; y < near.length; y++) {
          const A = near[x], B = near[y];
          // How much of j's neighbourhood each hub reaches (plus the direct link), and how alike the two hubs are.
          const ca = shared(j, A) + 1, cb = shared(j, B) + 1;
          const balance = Math.min(ca, cb) / Math.max(ca, cb);
          const overlap = shared(A, B) / Math.max(1, Math.min(hood[A].size, hood[B].size));
          const score = balance * (1 - overlap) * Math.min(1, (ca + cb) / 6);
          if (!best || score > best.score) best = {j, A, B, score};
        }
        if (best && best.score >= MIN_SCORE) found.push(best);
      });
      found.sort((a, b) => b.score - a.score);
      // One bridge per hub pair: the best one stands for that pair.
      const pairs = new Set();
      bridges = [];
      for (const b of found) {
        const key = Math.min(b.A, b.B) + ':' + Math.max(b.A, b.B);
        if (pairs.has(key)) continue;
        pairs.add(key);
        const label = api.doc.createElement('div');
        label.className = 'sbE-bridge';
        label.textContent = 'bridge';
        const names = api.doc.createElement('small');
        names.textContent = `${short(nodes[b.A].title)} · ${short(nodes[b.B].title)}`;
        label.append(names);
        api.layer.append(label);
        bridges.push({...b, label, shown: 0, phase: b.j * 1.7});
        if (bridges.length >= MAX_BRIDGES) break;
      }
    }
    build();
    api.on('update', build);

    return {
      draw(f) {
        const {fx, points, visibility, time, MASKED} = f, nodes = api.nodes;
        const zoomIn = ease((api.view.zoom - .8) / .7);
        for (const b of bridges) {
          const vis = Math.min(visibility.get(nodes[b.j].region), visibility.get(nodes[b.A].region), visibility.get(nodes[b.B].region));
          const focus = f.selected === b.j || f.hovered === b.j || f.selected === b.A || f.selected === b.B;
          const quiet = f.selected !== null && !focus ? .35 : 1;
          b.shown = vis * quiet;
          if (!vis) continue;
          const p = points[b.j], pa = points[b.A], pb = points[b.B];
          const o = vis * quiet * (focus ? 1 : .7);
          // The stable orbit: a thin ring, and a small satellite moving around it.
          const R = (7 + 4 * Math.sqrt(p.perspective)) * Math.min(1.5, Math.sqrt(api.view.zoom));
          const steps = 28;
          for (let s = 0; s < steps; s++) {
            const a0 = s / steps * 6.2832, a1 = (s + 1) / steps * 6.2832;
            fx.line(p.x + R * Math.cos(a0), p.y + R * .55 * Math.sin(a0), p.x + R * Math.cos(a1), p.y + R * .55 * Math.sin(a1), .7, .62, .85, 1, o * .45, o * .45, MASKED);
          }
          const sa = time * .9 + b.phase;
          const sx = p.x + R * Math.cos(sa), sy = p.y + R * .55 * Math.sin(sa);
          fx.glow(sx, sy, 5, .7, .88, 1, o * .5, MASKED);
          fx.disc(sx, sy, 1.1, .85, .95, 1, o, MASKED);
          // Guide lines to both hubs, dashed, brightest near the bridge.
          for (const q of [pa, pb]) {
            const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
            if (len < R * 2) continue;
            const dashes = Math.min(40, Math.floor(len / 9));
            for (let k = 0; k < dashes; k++) {
              const t0 = (k + .15) / dashes, t1 = (k + .6) / dashes;
              const fade = (1 - t0) * (focus ? .55 : .22) * o;
              fx.line(p.x + dx * t0, p.y + dy * t0, p.x + dx * t1, p.y + dy * t1, .8, .62, .85, 1, fade, fade, MASKED);
            }
          }
        }
        // Labels only once the map is close enough to read them, and always for the focused bridge.
        for (const b of bridges) {
          const p = points[b.j];
          const focus = f.selected === b.j || f.hovered === b.j;
          const target = b.shown * Math.max(zoomIn, focus ? 1 : 0) * .85;
          const value = String(Math.round(target * 100) / 100);
          if (b.label.style.opacity !== value) b.label.style.opacity = value;
          if (target > 0) b.label.style.transform = `translate3d(${(p.x + 12).toFixed(1)}px, ${(p.y + 9).toFixed(1)}px, 0)`;
        }
      },
      dispose() {
        for (const b of bridges) b.label.remove();
        removeStyle();
      },
    };
  },
};
