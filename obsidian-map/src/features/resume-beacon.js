// Resume beacon: the newest session of each project carries a slow amber beacon and a small tag. Click the tag
// for a card with `cd <cwd> && claude --resume <session>` (one click copies it) and that session's Open list.
import { analyze, ago } from './_D-text.js';
import { useStyles, el, router, copyText, place, starVisibility, approach, still, cardSpot } from './_D-ui.js';

const AMBER = [1, .74, .38];

// A shell-safe `cd`: keeps "~/" expandable and quotes the rest only when it needs quoting.
function cdPart(cwd) {
  if (/^[\w./~+-]+$/.test(cwd)) return cwd;
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  return cwd.startsWith('~/') ? '~/' + q(cwd.slice(2)) : q(cwd);
}

export default {
  id: 'resume-beacon',
  name: 'Resume beacon',
  group: 'Smart',
  description: 'The newest session of each project carries a beacon; click its tag to copy the resume command and see what was left open.',
  setup(api) {
    const unstyle = useStyles(api);
    const route = router(api);
    let beacons = [], open = null, card = null, cardH = 0;
    const fade = new Map();

    function rebuild() {
      for (const b of beacons) b.tag.remove();
      card?.remove(); card = null; open = null;
      const a = analyze(api.nodes);
      beacons = [];
      for (const [project, list] of a.projects) {
        const last = list.reduce((best, s) => (s.end > best.end ? s : best), list[0]);
        if (!last?.f.session) continue;
        const tag = el(api, 'button', 'sbd sbd-pill is-amber');
        tag.type = 'button';
        tag.setAttribute('aria-label', `Resume ${project}`);
        tag.append(el(api, 'span', 'sbd-dot'), el(api, 'b', '', project), el(api, 'i', '', ago(last.end, a.now)));
        const items = a.openItems.filter(x => x.session === last.i);
        const beacon = {i: last.i, s: last, project, tag, items};
        route.act(tag, () => toggle(beacon));
        api.layer.append(tag);
        beacons.push(beacon);
      }
    }

    function toggle(beacon) {
      card?.remove(); card = null;
      if (open === beacon) { open = null; for (const b of beacons) b.tag.classList.remove('is-on'); return; }
      open = beacon;
      for (const b of beacons) b.tag.classList.toggle('is-on', b === beacon);
      const {s, items, project} = beacon;
      const command = `cd ${cdPart(s.f.cwd || '~')} && claude --resume ${/^[0-9a-f-]{8,64}$/i.test(String(s.f.session)) ? s.f.session : "''"}`;
      card = el(api, 'div', 'sbd sbd-card');
      const title = String(api.nodes[s.i].title).replace(/^Record:\s*/i, '');
      const head = el(api, 'h4', '', title);
      const sub = el(api, 'div', 'sbd-sub');
      const bits = [`${ago(s.end)} ago`, s.f.prompts ? `${s.f.prompts} prompts` : '', s.f.toolCalls ? `${s.f.toolCalls} tool calls` : ''].filter(Boolean);
      sub.append(el(api, 'b', '', project), ` · ${bits.join(' · ')}`);
      const code = el(api, 'div', 'sbd-code');
      const button = el(api, 'button', 'sbd-btn', 'Copy');
      button.type = 'button';
      route.act(button, async () => {
        const ok = await copyText(api, command);
        button.textContent = ok ? 'Copied' : 'Copy failed';
        button.classList.toggle('is-done', ok);
      });
      code.append(el(api, 'span', '', command), button);
      code.title = command;
      card.append(head, sub, code);
      const pending = items.filter(x => x.resolvedBy < 0), done = items.filter(x => x.resolvedBy >= 0);
      if (items.length) {
        card.append(el(api, 'div', 'sbd-label', pending.length ? `Open · ${pending.length}` : 'Open · all likely done'));
        const list = el(api, 'ul');
        for (const x of [...pending, ...done].slice(0, 5)) {
          const li = el(api, 'li', x.resolvedBy >= 0 ? 'is-done' : '', x.text.length > 140 ? x.text.slice(0, 137) + '…' : x.text);
          list.append(li);
        }
        if (items.length > 5) list.append(el(api, 'li', 'is-done', `+${items.length - 5} more in the note`));
        card.append(list);
      }
      // Opening the note itself stays one click away: the title selects the star.
      route.act(head, () => api.select(s.i));
      api.layer.append(card);
      card.hidden = false;
      cardH = card.offsetHeight;
      api.win.requestAnimationFrame(() => card?.classList.add('is-open'));
      api.requestFrame();
    }
    const close = () => { if (open) toggle(open); };

    rebuild();
    api.on('update', rebuild);
    api.on('click-empty', close);
    api.listen(api.doc, 'keydown', event => { if (event.key === 'Escape' && open) close(); });

    return {
      draw(f) {
        const t = still(api) ? 0 : f.time;
        for (const b of beacons) {
          const v = starVisibility(f, api.nodes, b.i, 40);
          if (!v) continue;
          const p = f.points[b.i], r = 7 * Math.sqrt(p.perspective);
          const lit = b === open || route.hover === b.tag ? 1.4 : 1;
          // A steady warm core light, and a ring that swells outward every few seconds like a lighthouse sweep.
          f.fx.glow(p.x, p.y, r * 4.5, ...AMBER, .22 * v * lit, f.MASKED);
          f.fx.star(p.x, p.y, r * 1.4, ...AMBER, .5 * v * lit, f.MASKED);
          const phase = t ? (t / 3.2 + b.i * .37) % 1 : .45;
          const ring = r * (1.2 + 3.2 * phase), alpha = .55 * v * lit * (1 - phase) ** 1.6;
          const seg = 28;
          for (let k = 0; k < seg; k++) {
            const a0 = k / seg * Math.PI * 2, a1 = (k + .62) / seg * Math.PI * 2;
            f.fx.line(p.x + Math.cos(a0) * ring, p.y + Math.sin(a0) * ring, p.x + Math.cos(a1) * ring, p.y + Math.sin(a1) * ring,
              1.1, ...AMBER, alpha, alpha, f.MASKED);
          }
        }
      },
      overlay(f) {
        let busy = false;
        for (const b of beacons) {
          const p = f.points[b.i];
          const goal = starVisibility(f, api.nodes, b.i) * (f.moving ? .4 : 1);
          const a = approach(fade.get(b) ?? 0, goal, f.dt || .016, 10);
          if (Math.abs(a - goal) > .01) busy = true;
          fade.set(b, a);
          if (p) place(b.tag, p.x + 12, p.y + 8, a);
          if (b === open && card && p) {
            const [x, y] = cardSpot(f, p.x + 4, p.y + 30, 292, cardH);
            place(card, x, y, a > .05 ? 1 : 0);
          }
        }
        if (busy) api.requestFrame();
      },
      dispose() {
        for (const b of beacons) b.tag.remove();
        card?.remove();
        unstyle();
      },
    };
  },
};
