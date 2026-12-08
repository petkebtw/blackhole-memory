// Cold projects: a project whose last session ended more than 14 days ago and still has Open items cools down:
// its stars dim toward a frosty blue and a tag at its centre reads "cold 23 d · 4 open". Click the tag to fly
// to the last session. "Open" counts the project's Open items that no later session most likely resolved.
import { analyze, DAY } from './_D-text.js';
import { useStyles, el, router, place, starVisibility, approach } from './_D-ui.js';

const COLD_AFTER = 14 * DAY;
const FROST = [.68, .78, 1];

export default {
  id: 'cold-projects',
  name: 'Cold projects',
  group: 'Smart',
  description: 'Projects untouched for over 14 days that still have open items dim to a frosty blue, tagged "cold 23 d · 4 open".',
  setup(api) {
    const unstyle = useStyles(api);
    const route = router(api);
    let cold = [], chill = new Map(); // page index -> 0..1
    const fade = new Map();

    function rebuild() {
      for (const c of cold) c.tag.remove();
      cold = [];
      chill = new Map();
      const a = analyze(api.nodes), now = Date.now();
      for (const [project, list] of a.projects) {
        const last = list.reduce((best, s) => (s.end > best.end ? s : best), list[0]);
        const idle = now - last.end;
        if (idle < COLD_AFTER) continue;
        const members = new Set(list.map(s => s.i));
        const open = a.openItems.filter(x => members.has(x.session) && x.resolvedBy < 0).length;
        if (!open) continue;
        // The project's own hub note cools with it.
        api.nodes.forEach((node, i) => { if (node?.facts?.type === 'project' && node.title === project) members.add(i); });
        // Colder the longer it sits: fully frosted after about six weeks.
        const depth = Math.min(1, .55 + (idle - COLD_AFTER) / (28 * DAY) * .45);
        for (const i of members) chill.set(i, depth);
        const tag = el(api, 'button', 'sbd sbd-pill is-cold');
        tag.type = 'button';
        tag.setAttribute('aria-label', `Fly to the last ${project} session`);
        tag.append(el(api, 'span', 'sbd-dot'), el(api, 'b', '', project),
          el(api, 'i', '', `cold ${Math.round(idle / DAY)} d · ${open} open`));
        api.layer.append(tag);
        const entry = {project, members: [...members], last: last.i, tag, half: tag.offsetWidth / 2};
        route.act(tag, () => api.select(entry.last));
        cold.push(entry);
      }
    }

    rebuild();
    api.on('update', rebuild);
    // Projects go cold with the clock, not only when notes change.
    const timer = api.win.setInterval(() => { rebuild(); api.requestFrame(); }, 30 * 60e3);

    return {
      star(i, s) {
        const c = chill.get(i);
        if (!c || s.active) return;
        s.alpha *= 1 - .5 * c;
        s.glow *= 1 - .45 * c;
        s.spikes = false;
        s.tint = s.tint.map((v, k) => v + (FROST[k] - v) * c);
      },
      draw(f) {
        // A faint cold haze over the project's stars.
        for (const c of cold) for (const i of c.members) {
          const v = starVisibility(f, api.nodes, i, 20);
          if (v) f.fx.glow(f.points[i].x, f.points[i].y, 16, ...FROST, .05 * v, f.MASKED);
        }
      },
      overlay(f) {
        let busy = false;
        for (const c of cold) {
          // Centre of the project's visible stars on screen.
          let x = 0, y = 0, n = 0, v = 0;
          for (const i of c.members) {
            const vis = starVisibility(f, api.nodes, i);
            if (!vis) continue;
            x += f.points[i].x; y += f.points[i].y; n++; v = Math.max(v, vis);
          }
          const goal = n && !f.moving ? v : 0;
          const a = approach(fade.get(c) ?? 0, goal, f.dt || .016, 9);
          if (Math.abs(a - goal) > .01) busy = true;
          fade.set(c, a);
          if (n) place(c.tag, x / n - c.half, y / n + 14, a);
          else place(c.tag, 0, 0, 0);
        }
        if (busy) api.requestFrame();
      },
      dispose() {
        api.win.clearInterval(timer);
        for (const c of cold) c.tag.remove();
        unstyle();
      },
    };
  },
};
