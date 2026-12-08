// Named constellations: tight groups of strongly linked notes (links whose two notes also share neighbours) are
// drawn as star-chart figures (thin pale line art between their stars) and given an atlas-style name built from
// the group's most telling topic plus a classical figure, such as "The Remotion Archer". Figures fade in as you zoom
// toward them; names follow a little later.
import { ease, hash01, labelStyle } from './_E-util.js';

const MIN_SIZE = 4, MAX_SIZE = 9, MAX_FIGURES = 12;
const FIGURES = ['Archer', 'Lyre', 'Crane', 'Hound', 'Serpent', 'Compass', 'Lantern', 'Anchor', 'Phoenix', 'Kite', 'Harp',
  'Sextant', 'Whale', 'Fox', 'Crown', 'Key', 'Raven', 'Ship', 'Scales', 'Hare', 'Loom', 'Bellows', 'Chisel', 'Heron'];

const CSS = `
.sbbh-feature .sbE-figure { position: absolute; left: 0; top: 0; will-change: transform, opacity; pointer-events: none; opacity: 0;
  transform: translate(-50%, -50%); white-space: nowrap; font: italic 400 13px/1 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif;
  letter-spacing: .06em; color: #e9dcc0; text-shadow: 0 0 8px #000, 0 0 3px #000; }
`;

const titleCase = text => String(text).replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();

export default {
  id: 'named-constellations',
  name: 'Named constellations',
  group: 'Gravity',
  description: "Groups of strongly linked notes get star-chart line art and atlas names ('The Remotion Archer') that fade in as you zoom.",
  setup(api) {
    const removeStyle = labelStyle(api, 'sbE-figure-style', CSS);
    let figures = [];

    function build() {
      for (const fig of figures) fig.label.remove();
      figures = [];
      const nodes = api.nodes ?? [], hood = (api.neighbors ?? []).map(list => new Set(list));
      if (!nodes.length) return;
      // Hubs link to everything, so they would melt every figure into one: leave the top few percent out.
      const degrees = nodes.map(n => n.degree).sort((a, b) => b - a);
      const hubCut = Math.max(10, degrees[Math.floor(nodes.length * .06)] ?? 10);
      const open = i => nodes[i].degree < hubCut;
      // Link strength: how much the two notes' neighbourhoods overlap (Jaccard).
      const links = [];
      for (const [a, b] of api.edges ?? []) {
        if (!open(a) || !open(b)) continue;
        let both = 0;
        for (const x of hood[a]) if (hood[b].has(x)) both++;
        const strength = both / (hood[a].size + hood[b].size - both);
        if (strength >= .05) links.push({a, b, strength});
      }
      links.sort((x, y) => y.strength - x.strength);
      // Join the strongest links first (Kruskal), capping figure size; the joins are the figure's lines.
      const parent = nodes.map((_, i) => i), size = nodes.map(() => 1), lines = new Map();
      const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
      for (const {a, b, strength} of links) {
        const ra = root(a), rb = root(b);
        if (ra === rb || size[ra] + size[rb] > MAX_SIZE) continue;
        parent[rb] = ra; size[ra] += size[rb];
        const merged = [...(lines.get(ra) ?? []), ...(lines.get(rb) ?? []), {a, b, strength}];
        lines.delete(rb); lines.set(ra, merged);
      }
      const groups = [...lines.entries()].map(([r, art]) => ({members: nodes.map((_, i) => i).filter(i => root(i) === r), art}))
        .filter(g => g.members.length >= MIN_SIZE)
        .sort((x, y) => y.art.reduce((s, l) => s + l.strength, 0) - x.art.reduce((s, l) => s + l.strength, 0))
        .slice(0, MAX_FIGURES);
      // Names: the topic most particular to the group (common in it, rare elsewhere), then a figure not used yet.
      const everywhere = new Map();
      for (const n of nodes) for (const t of n.facts?.topics ?? []) everywhere.set(t, (everywhere.get(t) ?? 0) + 1);
      const usedFigures = new Set();
      groups.forEach((g, k) => {
        const here = new Map();
        for (const i of g.members) for (const t of nodes[i].facts?.topics ?? []) here.set(t, (here.get(t) ?? 0) + 1);
        let topic = '', best = 0;
        for (const [t, c] of here) { const s = c * c / everywhere.get(t); if (s > best) { best = s; topic = t; } }
        if (!topic) topic = nodes[g.members[0]].region ?? '';
        let pick = Math.floor(hash01(g.members[0] * 7 + k) * FIGURES.length);
        while (usedFigures.has(pick)) pick = (pick + 1) % FIGURES.length;
        usedFigures.add(pick);
        const label = api.doc.createElement('div');
        label.className = 'sbE-figure';
        label.textContent = `The ${titleCase(topic)} ${FIGURES[pick]}`.replace(/\s+/g, ' ');
        api.layer.append(label);
        figures.push({...g, label});
      });
    }
    build();
    api.on('update', build);

    return {
      under(f) {
        const {fx, points, visibility, MASKED} = f, nodes = api.nodes, zoom = api.view.zoom;
        const art = ease((zoom - .95) / .6), names = ease((zoom - 1.25) / .6) * (1 - ease((zoom - 4.2) / 1.5));
        for (const fig of figures) {
          const vis = visibility.get(nodes[fig.members[0]].region);
          const focus = f.selected !== null && fig.members.includes(f.selected) ? 1 : f.hovered !== null && fig.members.includes(f.hovered) ? .8 : 0;
          const quiet = f.selected !== null && !focus ? .4 : 1;
          const lineAlpha = vis * quiet * Math.max(art, focus) * (focus ? .55 : .3);
          if (lineAlpha > .005) {
            // Star-chart line art: thin, warm parchment-white, stopping short of each star like an engraved atlas.
            for (const {a, b} of fig.art) {
              const pa = points[a], pb = points[b], dx = pb.x - pa.x, dy = pb.y - pa.y, len = Math.hypot(dx, dy);
              const gap = 5 + 2 * Math.sqrt(zoom);
              if (len < gap * 2.4) continue;
              const ux = dx / len, uy = dy / len;
              fx.line(pa.x + ux * gap, pa.y + uy * gap, pb.x - ux * gap, pb.y - uy * gap, .9, 1, .9, .72, lineAlpha, lineAlpha, MASKED);
            }
            // A fine ring around each member, as atlases mark their stars.
            for (const i of fig.members) {
              const p = points[i], r = 3.2 + 1.3 * Math.sqrt(zoom);
              for (let s = 0; s < 16; s++) {
                const a0 = s / 16 * 6.2832, a1 = (s + 1) / 16 * 6.2832;
                fx.line(p.x + r * Math.cos(a0), p.y + r * Math.sin(a0), p.x + r * Math.cos(a1), p.y + r * Math.sin(a1), .6, 1, .9, .72, lineAlpha * .6, lineAlpha * .6, MASKED);
              }
            }
          }
          // The name sits just below the figure's lowest star, centred on the figure.
          let cx = 0, low = -Infinity;
          for (const i of fig.members) { cx += points[i].x; low = Math.max(low, points[i].y); }
          cx /= fig.members.length;
          const o = vis * quiet * Math.max(names, focus) * .8;
          const value = String(Math.round(o * 100) / 100);
          if (fig.label.style.opacity !== value) fig.label.style.opacity = value;
          if (o > 0) fig.label.style.transform = `translate3d(${cx.toFixed(1)}px, ${(low + 18).toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      },
      dispose() {
        for (const fig of figures) fig.label.remove();
        removeStyle();
      },
    };
  },
};
