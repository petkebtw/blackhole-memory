// Next best session: every Open item no later session resolved is scored by age x project activity x how often
// its subject comes up elsewhere. The top three (one per session) shine as numbered beacons; hover one for the
// item and why it ranked, click to fly to its session.
import { analyze, ago, DAY } from './_D-text.js';
import { useStyles, el, router, place, starVisibility, approach, still, cardSpot, measure } from './_D-ui.js';

const WHITE = [1, .96, .9];

// Ripe after a few days, stale after a couple of months: the sweet spot is "left a while ago, still relevant".
const ageWeight = days => (1 - Math.exp(-(days + .5) / 4)) * Math.exp(-days / 60);

export function rankOpenItems(nodes, now = Date.now()) {
  const a = analyze(nodes);
  const recent = new Map();
  for (const [project, list] of a.projects) recent.set(project, list.filter(s => now - s.end < 14 * DAY).length);
  const busiest = Math.max(1, ...recent.values());
  const ranked = [];
  for (const item of a.openItems) {
    if (item.resolvedBy >= 0) continue;
    const s = a.byIndex.get(item.session);
    const days = (now - s.end) / DAY;
    const activity = .15 + .85 * Math.log1p(recent.get(s.project) ?? 0) / Math.log1p(busiest);
    const echo = 1 + Math.log1p(item.mentions);
    ranked.push({item, s, days, activity, recent: recent.get(s.project) ?? 0, score: ageWeight(days) * activity * echo});
  }
  return ranked.sort((x, y) => y.score - x.score);
}

export default {
  id: 'next-best',
  name: 'Next best session',
  group: 'Smart',
  description: 'The three open items most worth picking up (age x project activity x how often they come up) shine as beacons; click one to fly there.',
  setup(api) {
    const unstyle = useStyles(api);
    const route = router(api);
    let top = [], hover = null;
    const fade = new Map();
    const card = el(api, 'div', 'sbd sbd-card');
    card.hidden = true;
    api.layer.append(card);
    let cardH = 0, cardAlpha = 0;

    function rebuild() {
      for (const t of top) t.tag.remove();
      top = [];
      const seen = new Set();
      for (const r of rankOpenItems(api.nodes)) {
        if (seen.has(r.s.i)) continue;
        seen.add(r.s.i);
        const rank = top.length + 1;
        const tag = el(api, 'button', 'sbd sbd-pill is-amber');
        tag.type = 'button';
        tag.setAttribute('aria-label', `Next best item ${rank}: ${r.item.text}`);
        tag.append(el(api, 'b', '', String(rank)), el(api, 'i', '', `${r.s.project} · ${ago(r.s.end)}`));
        api.layer.append(tag);
        const entry = {...r, rank, tag};
        route.act(tag, () => { api.select(r.s.i); api.camera.flyTo(r.s.i); }, {enter: () => show(entry), leave: () => show(null)});
        top.push(entry);
        if (top.length === 3) break;
      }
    }
    function show(entry) {
      hover = entry;
      if (!entry) return;
      const title = String(api.nodes[entry.s.i].title).replace(/^Record:\s*/i, '');
      const sub = el(api, 'div', 'sbd-sub');
      sub.append(el(api, 'b', '', `#${entry.rank} next`), ` · ${entry.s.project} · open ${ago(entry.s.end)}`);
      const why = [`${entry.recent} session${entry.recent === 1 ? '' : 's'} in this project in 14 d`];
      if (entry.item.mentions) why.push(`comes up in ${entry.item.mentions} other session${entry.item.mentions === 1 ? '' : 's'}`);
      const list = el(api, 'ul');
      list.append(el(api, 'li', '', entry.item.text));
      card.replaceChildren(el(api, 'h4', '', title), sub, list, el(api, 'div', 'sbd-label', why.join(' · ')));
      cardH = measure(card).h;
    }

    rebuild();
    api.on('update', () => { rebuild(); show(null); });
    const timer = api.win.setInterval(() => { rebuild(); api.requestFrame(); }, 30 * 60e3);

    return {
      draw(f) {
        const t = still(api) ? 0 : f.time;
        for (const e of top) {
          const v = starVisibility(f, api.nodes, e.s.i, 60);
          if (!v) continue;
          const p = f.points[e.s.i], gain = (hover === e ? 1.5 : 1) * (1.15 - .15 * e.rank) * v;
          const breathe = t ? .85 + .15 * Math.sin(t * 1.4 + e.rank * 2) : 1;
          // A beam of light rising from the star, like a beacon fire seen from far away, and a low flare across it.
          const beam = (78 - 14 * e.rank) * Math.min(1.4, Math.sqrt(api.view.zoom));
          f.fx.line(p.x, p.y, p.x, p.y - beam, 2.4, ...WHITE, .5 * gain * breathe, 0, f.MASKED);
          f.fx.line(p.x, p.y, p.x, p.y - beam * .55, 1, 1, 1, 1, .9 * gain, 0, f.MASKED);
          f.fx.line(p.x - 26, p.y, p.x + 26, p.y, 1, ...WHITE, 0, 0, f.MASKED);
          for (const dir of [-1, 1]) f.fx.line(p.x, p.y, p.x + dir * 30 * breathe, p.y, 1.2, ...WHITE, .55 * gain, 0, f.MASKED);
          f.fx.glow(p.x, p.y, 30, ...WHITE, .2 * gain * breathe, f.MASKED);
          f.fx.star(p.x, p.y, 12, ...WHITE, .8 * gain, f.MASKED);
          e.beam = beam;
        }
      },
      overlay(f) {
        let busy = false;
        for (const e of top) {
          const p = f.points[e.s.i];
          const goal = starVisibility(f, api.nodes, e.s.i) * (f.moving ? 0 : 1);
          const a = approach(fade.get(e) ?? 0, goal, f.dt || .016, 9);
          if (Math.abs(a - goal) > .01) busy = true;
          fade.set(e, a);
          if (p) place(e.tag, p.x + 6, p.y - (e.beam ?? 60) - 10, a);
        }
        const goal = hover && (fade.get(hover) ?? 0) > .3 ? 1 : 0;
        cardAlpha = approach(cardAlpha, goal, f.dt || .016, 16);
        if (Math.abs(cardAlpha - goal) > .01) busy = true;
        const p = hover && f.points[hover.s.i];
        if (p) { const [x, y] = cardSpot(f, p.x + 14, p.y - 2, 292, cardH); place(card, x, y, cardAlpha); }
        else if (cardAlpha < .02) place(card, 0, 0, 0);
        if (busy) api.requestFrame();
      },
      dispose() {
        api.win.clearInterval(timer);
        for (const t of top) t.tag.remove();
        card.remove();
        unstyle();
      },
    };
  },
};
