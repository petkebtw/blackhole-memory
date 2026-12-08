// Open resolution: each session's Open items are checked against later sessions of the same project. An item
// whose distinctive words show up in a later "What we did" is marked likely resolved and joined to that session
// by a faint cool thread; the rest stay as small ember ticks around the star. See _D-text.js for the inference.
import { analyze } from './_D-text.js';
import { useStyles, el, place, starVisibility, approach, smooth } from './_D-ui.js';

const EMBER = [1, .36, .2], COOL = [.62, .8, 1];

export default {
  id: 'open-resolution',
  name: 'Open resolution',
  group: 'Smart',
  description: 'Open items a later session of the same project most likely finished get a thread to that session; the rest glow as ember ticks.',
  setup(api) {
    const unstyle = useStyles(api);
    let stats = new Map(), links = [];
    const tip = el(api, 'div', 'sbd sbd-pill is-red');
    api.layer.append(tip);
    let tipFor = null, tipAlpha = 0;

    function rebuild() {
      const a = analyze(api.nodes);
      stats = new Map();
      links = [];
      for (const item of a.openItems) {
        let s = stats.get(item.session);
        if (!s) stats.set(item.session, s = {open: 0, done: 0, ticks: [], closes: 0});
        s.ticks.push(item.resolvedBy >= 0);
        if (item.resolvedBy >= 0) {
          s.done++;
          links.push([item.session, item.resolvedBy]);
          const r = stats.get(item.resolvedBy) ?? {open: 0, done: 0, ticks: [], closes: 0};
          r.closes++;
          stats.set(item.resolvedBy, r);
        } else s.open++;
      }
      // Still-open ticks first (top of the dial), resolved ones after.
      for (const s of stats.values()) s.ticks.sort((x, y) => x - y);
    }

    function setTip(i) {
      tipFor = i;
      if (i === null) return;
      const s = stats.get(i);
      tip.replaceChildren(el(api, 'span', 'sbd-dot'));
      if (s.ticks.length) tip.append(el(api, 'b', '', `${s.open} open`), el(api, 'i', '', s.done ? `${s.done} likely resolved later` : 'none resolved later'));
      if (s.closes) tip.append(el(api, 'i', '', `${s.ticks.length ? '· ' : ''}closed ${s.closes} earlier item${s.closes > 1 ? 's' : ''}`));
    }

    rebuild();
    api.on('update', () => { rebuild(); setTip(null); });

    return {
      draw(f) {
        const close = smooth(api.view.zoom, 1.15, 2.1);
        const focus = f.hovered ?? f.selected;
        // Threads: from the session that left the item open to the one that most likely did it.
        for (const [a, b] of links) {
          const va = starVisibility(f, api.nodes, a, 200), vb = starVisibility(f, api.nodes, b, 200);
          const v = Math.min(va, vb);
          if (!v) continue;
          const lit = focus === a || focus === b;
          const pa = f.points[a], pb = f.points[b];
          const alpha = v * (lit ? .7 : focus === null ? .16 : .05);
          f.fx.line(pa.x, pa.y, pb.x, pb.y, lit ? 1.2 : .8, ...COOL, alpha * .25, alpha, f.MASKED);
          if (lit) f.fx.glow(pb.x, pb.y, 14, ...COOL, .35 * v, f.MASKED);
        }
        for (const [i, s] of stats) {
          const n = s.ticks.length;
          if (!n) continue;
          const v = starVisibility(f, api.nodes, i, 20);
          if (!v) continue;
          const p = f.points[i], lit = focus === i ? 1.6 : 1;
          // Unfinished business smoulders: a faint ember glow that grows with the number of open items.
          f.fx.glow(p.x, p.y, 10 + 3 * s.open, ...EMBER, v * Math.min(.22, .045 * s.open) * (1 - .4 * close) * lit, f.MASKED);
          // Up close, a dial: one tick per Open item. Ember = still open, cool = likely resolved.
          const show = Math.max(close, focus === i ? 1 : 0);
          if (show < .02) continue;
          const r = 7 + 5 * Math.sqrt(p.perspective) * Math.min(2, api.view.zoom / 2);
          for (let k = 0; k < n; k++) {
            const ang = -Math.PI / 2 + (k + .5 - n / 2) * Math.min(.42, 5.2 / n);
            const c = Math.cos(ang), sn = Math.sin(ang), done = s.ticks[k];
            const col = done ? COOL : EMBER, a = v * show * (done ? .45 : .85) * lit;
            f.fx.line(p.x + c * r, p.y + sn * r, p.x + c * (r + 4), p.y + sn * (r + 4), 1.4, ...col, a, a, f.MASKED);
            if (!done) f.fx.glow(p.x + c * (r + 2), p.y + sn * (r + 2), 4, ...col, a * .5, f.MASKED);
          }
        }
      },
      overlay(f) {
        const focus = f.hovered ?? f.selected;
        const want = focus !== null && stats.has(focus) && !f.moving ? focus : null;
        if (want !== null && want !== tipFor) setTip(want);
        const goal = want !== null ? starVisibility(f, api.nodes, want) : 0;
        tipAlpha = approach(tipAlpha, goal, f.dt || .016, 14);
        const p = tipFor !== null ? f.points[tipFor] : null;
        if (p) place(tip, p.x - 12, p.y + 16, tipAlpha);
        else place(tip, 0, 0, 0);
        if (Math.abs(tipAlpha - goal) > .01) api.requestFrame();
      },
      dispose() { tip.remove(); unstyle(); },
    };
  },
};
