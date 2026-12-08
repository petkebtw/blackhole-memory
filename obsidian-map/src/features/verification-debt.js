// Verification debt: notes whose Summary or Open items admit something was never checked ("not verified",
// "untested", "never watched", "Verify that ...") wear a slow dashed halo; each region's label gains a count.
import { useStyles, el, place, starVisibility, approach, still, smooth } from './_D-ui.js';

// A negation close before a checking verb, or one of the un- words. Kept to one clause (no '.' or ';' between).
const ADMITS = /\b(not|never|wasn't|weren't|isn't|hasn't|haven't|could ?n[o']t|can ?n[o']t|did ?n[o']t|without)\b[^.;]{0,40}?\b(verif\w*|test\w*|watch\w*|check\w*|confirm\w*|tried|run|ran|seen|viewed|played|launched|measured|reproduc\w*)\b|\b(unverified|untested|unconfirmed|unchecked|unwatched|untried|unmeasured)\b/i;
// An Open item that is itself a check still to do.
const TODO = /^(verify|test|confirm|watch)\b/i;
const TINT = [.92, .9, 1];

export default {
  id: 'verification-debt',
  name: 'Verification debt',
  group: 'Smart',
  description: 'Notes that admit something was never verified, tested or watched wear a dashed halo, with a count per region.',
  setup(api) {
    const unstyle = useStyles(api);
    let debt = new Map(), tags = [];
    const tip = el(api, 'div', 'sbd sbd-pill');
    api.layer.append(tip);
    let tipFor = null, tipAlpha = 0, tagAlpha = 0;

    function rebuild() {
      for (const t of tags) t.el.remove();
      debt = new Map();
      const perRegion = new Map();
      api.nodes.forEach((node, i) => {
        const f = node?.facts;
        if (!f) return;
        const phrases = [];
        for (const text of [f.summary, ...f.open]) { const m = String(text).match(ADMITS); if (m) phrases.push(m[0]); }
        const todos = f.open.filter(o => TODO.test(o)).length;
        if (!phrases.length && !todos) return;
        // Admissions weigh more than a to-do: they say a claim in the note stands unchecked.
        debt.set(i, {weight: Math.min(1, .45 * phrases.length + .2 * todos), phrase: phrases[0] ?? '', todos});
        perRegion.set(node.region, (perRegion.get(node.region) ?? 0) + 1);
      });
      tags = [...perRegion].map(([region, count]) => {
        const tag = el(api, 'div', 'sbd sbd-pill');
        tag.append(el(api, 'span', 'sbd-dot'), el(api, 'b', '', String(count)), el(api, 'i', '', 'unverified'));
        api.layer.append(tag);
        return {el: tag, region, half: tag.offsetWidth / 2};
      });
    }
    function setTip(i) {
      tipFor = i;
      const d = debt.get(i);
      const bits = [];
      if (d.phrase) bits.push(el(api, 'i', '', `“${d.phrase.length > 44 ? d.phrase.slice(0, 42) + '…' : d.phrase}”`));
      if (d.todos) bits.push(el(api, 'i', '', `${d.phrase ? '· ' : ''}${d.todos} check${d.todos > 1 ? 's' : ''} to do`));
      tip.replaceChildren(el(api, 'span', 'sbd-dot'), el(api, 'b', '', 'Unverified'), ...bits);
    }

    rebuild();
    api.on('update', () => { rebuild(); tipFor = null; });

    return {
      draw(f) {
        const t = still(api) ? 0 : f.time;
        const focus = f.hovered ?? f.selected;
        for (const [i, d] of debt) {
          const v = starVisibility(f, api.nodes, i, 30);
          if (!v) continue;
          const p = f.points[i], lit = focus === i ? 1.7 : 1;
          // Notes with only a to-do check join in as you zoom closer; admissions show from afar.
          const near = Math.max(d.phrase ? 1 : smooth(api.view.zoom, 1.3, 2.2), focus === i ? 1 : 0);
          if (near < .02) continue;
          const r = 5 + 4.5 * Math.sqrt(p.perspective) * Math.min(2.2, Math.sqrt(api.view.zoom));
          const a = v * near * (.1 + .3 * d.weight) * lit;
          // Twelve dashes turning slowly: something that is still moving, not settled.
          const turn = t * .12 + i * .7;
          for (let k = 0; k < 12; k++) {
            const a0 = turn + k * Math.PI / 6, a1 = a0 + Math.PI / 6 * .5;
            f.fx.line(p.x + Math.cos(a0) * r, p.y + Math.sin(a0) * r, p.x + Math.cos(a1) * r, p.y + Math.sin(a1) * r,
              1, ...TINT, a, a, f.MASKED);
          }
        }
      },
      overlay(f) {
        let busy = false;
        // Region counts sit under the map's own region labels and leave with them.
        const goal = f.region === null && !f.moving ? 1 : 0;
        tagAlpha = approach(tagAlpha, goal, f.dt || .016, 9);
        if (Math.abs(tagAlpha - goal) > .01) busy = true;
        for (const tag of tags) {
          const cluster = api.clusters.find(c => c.name === tag.region);
          const at = cluster && f.project(api.spinPos(cluster.center));
          const v = f.visibility.get(tag.region) ?? 0;
          if (at) place(tag.el, at.x - tag.half, at.y + 24, tagAlpha * v);
        }
        const want = focus(f);
        if (want !== null && want !== tipFor) setTip(want);
        const tipGoal = want !== null ? starVisibility(f, api.nodes, want) : 0;
        tipAlpha = approach(tipAlpha, tipGoal, f.dt || .016, 14);
        if (Math.abs(tipAlpha - tipGoal) > .01) busy = true;
        const p = tipFor !== null ? f.points[tipFor] : null;
        place(tip, p ? p.x - 12 : 0, p ? p.y + 18 : 0, p ? tipAlpha : 0);
        if (busy) api.requestFrame();
      },
      dispose() { tip.remove(); for (const t of tags) t.el.remove(); unstyle(); },
    };
    function focus(f) {
      const i = f.hovered ?? f.selected;
      return i !== null && debt.has(i) && !f.moving ? i : null;
    }
  },
};
