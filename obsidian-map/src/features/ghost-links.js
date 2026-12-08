// Dark-matter ghost links: notes that share rare topics and code terms but have no link between them are joined by a
// faint arc of dark matter: a thin, slowly shimmering violet filament. It shows relatedness the links miss.
// Selecting a note brings its ghost links forward, so you can see what it should probably link to.
import { hash01 } from './_E-util.js';

const PER_NOTE = 2;    // ghost links kept per note (its strongest)
const MAX_LINKS = 48;  // across the whole map
const MIN_SCORE = .2;  // cosine similarity of topic/term weights below this is noise

export default {
  id: 'ghost-links',
  name: 'Dark-matter ghost links',
  group: 'Gravity',
  description: 'Notes that share topics and terms but have no link are joined by faint shimmering arcs of dark matter.',
  setup(api) {
    let ghosts = [];

    function build() {
      const nodes = api.nodes ?? [], n = nodes.length;
      // Feature weights: topics count double; rare features (seen in few notes) weigh more (inverse document frequency).
      const bags = nodes.map(node => {
        const bag = new Map();
        for (const t of node.facts?.topics ?? []) bag.set('t:' + t.toLowerCase(), 2);
        for (const t of node.facts?.terms ?? []) if (t.length > 2) bag.set('c:' + t.toLowerCase(), 1);
        return bag;
      });
      const seen = new Map();
      for (const bag of bags) for (const key of bag.keys()) seen.set(key, (seen.get(key) ?? 0) + 1);
      const vectors = bags.map(bag => {
        const v = new Map();
        let norm = 0;
        for (const [key, w] of bag) {
          const count = seen.get(key);
          if (count < 2 || count > n * .3) continue; // unique or everywhere: says nothing about a pair
          const x = w * Math.log(n / count);
          v.set(key, x); norm += x * x;
        }
        return {v, norm: Math.sqrt(norm)};
      });
      const hood = (api.neighbors ?? []).map(list => new Set(list));
      const common = (a, b) => { for (const k of hood[a] ?? []) if (hood[b]?.has(k)) return true; return false; };
      const linked = new Set((api.edges ?? []).map(([a, b]) => a < b ? a * n + b : b * n + a));
      const candidates = [];
      for (let a = 0; a < n; a++) {
        const va = vectors[a];
        if (!va.norm) continue;
        for (let b = a + 1; b < n; b++) {
          const vb = vectors[b];
          if (!vb.norm || linked.has(a * n + b)) continue;
          let dot = 0;
          const [small, big] = va.v.size < vb.v.size ? [va.v, vb.v] : [vb.v, va.v];
          for (const [key, x] of small) { const y = big.get(key); if (y) dot += x * y; }
          const score = dot / (va.norm * vb.norm);
          if (score < MIN_SCORE) continue;
          // Prefer the surprising ones: across groups, and not already two steps apart (those sit side by side).
          const near = (nodes[a].region === nodes[b].region ? .55 : 1) * (common(a, b) ? .6 : 1);
          candidates.push({a, b, score, rank: score * near});
        }
      }
      candidates.sort((x, y) => y.rank - x.rank);
      const used = new Map();
      ghosts = [];
      for (const c of candidates) {
        if ((used.get(c.a) ?? 0) >= PER_NOTE || (used.get(c.b) ?? 0) >= PER_NOTE) continue;
        used.set(c.a, (used.get(c.a) ?? 0) + 1); used.set(c.b, (used.get(c.b) ?? 0) + 1);
        ghosts.push({...c, phase: hash01(c.a * 977 + c.b), bend: (hash01(c.a + c.b * 31) - .5) * .5});
        if (ghosts.length >= MAX_LINKS) break;
      }
      const top = ghosts[0]?.score ?? 1;
      for (const g of ghosts) g.weight = .45 + .55 * g.score / top;
    }
    build();
    api.on('update', build);

    return {
      under(f) {
        const {fx, points, visibility, time, MASKED} = f, nodes = api.nodes;
        const focusNote = f.selected ?? f.hovered;
        for (const g of ghosts) {
          const shown = Math.min(visibility.get(nodes[g.a].region), visibility.get(nodes[g.b].region));
          if (!shown) continue;
          const mine = focusNote !== null && (g.a === focusNote || g.b === focusNote);
          const o = shown * g.weight * (mine ? 1 : f.selected === null ? .62 : .12);
          if (o < .01) continue;
          const pa = points[g.a], pb = points[g.b];
          const dx = pb.x - pa.x, dy = pb.y - pa.y, len = Math.hypot(dx, dy);
          if (len < 6) continue;
          // A gentle arc (a quadratic curve bowed sideways), so ghosts never sit on top of real links.
          const cx = (pa.x + pb.x) / 2 - dy * g.bend, cy = (pa.y + pb.y) / 2 + dx * g.bend;
          const steps = Math.max(6, Math.min(28, Math.round(len / 18)));
          let px = pa.x, py = pa.y;
          for (let k = 1; k <= steps; k++) {
            const t = k / steps, u = 1 - t;
            const x = u * u * pa.x + 2 * u * t * cx + t * t * pb.x, y = u * u * pa.y + 2 * u * t * cy + t * t * pb.y;
            // Shimmer: slow pulses of brightness run along the filament; the ends stay quiet near the stars.
            const tm = t - .5 / steps;
            const wave = .3 + .7 * Math.pow(.5 + .5 * Math.sin(tm * 8 - time * .9 + g.phase * 6.28), 4);
            const a = o * wave * Math.sin(Math.PI * tm) ** .7;
            fx.line(px, py, x, y, mine ? 5 : 3.5, .45, .38, 1, a * .1, a * .1, MASKED);
            fx.line(px, py, x, y, mine ? 1.1 : .8, .72, .66, 1, a * .75, a * .75, MASKED);
            px = x; py = y;
          }
        }
      },
    };
  },
};
