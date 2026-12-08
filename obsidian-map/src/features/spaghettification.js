// Spaghettification: a note with Problems is pulled into a thin radial streak, as a body near a black hole is
// stretched by the tide. More problems, longer streak; the tide is stronger closer to the hole, so inner notes
// stretch more. The streak points both ways along the radius (the far side is pulled less), and a faint
// bead of light slides down it toward the hole.
import { hash01 } from './_E-util.js';

const MAX_PROBLEMS = 6; // streak length stops growing past this many problems

export default {
  id: 'spaghettification',
  name: 'Spaghettification',
  group: 'Gravity',
  description: 'Notes with Problems are stretched into radial streaks toward the hole; more problems make longer streaks.',
  setup(api) {
    let stretched = [];
    function build() {
      stretched = [];
      (api.nodes ?? []).forEach((node, i) => {
        const count = node.facts?.problems?.length ?? 0;
        if (count) stretched.push({i, load: Math.min(count, MAX_PROBLEMS) / MAX_PROBLEMS, phase: hash01(i * 97 + 5), speed: .1 + .08 * hash01(i * 31 + 2)});
      });
    }
    build();
    api.on('update', build);
    const inner = [0, 0, 0];

    return {
      // Under the stars, so each star's core sits on top of its own streak.
      under(f) {
        const {fx, world, points, visibility, time, MASKED} = f, nodes = api.nodes;
        const zoomScale = Math.min(1.6, Math.sqrt(Math.sqrt(api.view.zoom)));
        for (const s of stretched) {
          const shown = visibility.get(nodes[s.i].region);
          if (!shown) continue;
          const P = world[s.i], r = Math.hypot(P[0], P[1], P[2]) || 1;
          // Tidal stretch goes as 1/r^3; softened so the outer rim still shows a short streak.
          const tide = Math.min(2, Math.pow(.6 / r, 1.5));
          // Direction only from the world: the radial line through the star, as seen from the camera.
          for (let a = 0; a < 3; a++) inner[a] = P[a] * .97;
          const p = points[s.i], q = f.project(inner);
          let dx = q.x - p.x, dy = q.y - p.y;
          const d = Math.hypot(dx, dy);
          // Seen end-on, a radial streak would point at the camera: it shortens naturally, like a real one.
          const foreshorten = Math.min(1, d / (Math.min(f.width, f.height) * .46 * api.view.zoom * p.perspective * r * .03 + 1e-6));
          if (d < 1e-3) continue;
          dx /= d; dy /= d;
          // Length in screen pixels tied to the star's own size, so streaks stay streaks when zoomed in.
          const length = (7 + 30 * s.load) * tide * foreshorten * Math.sqrt(p.perspective) * zoomScale;
          const focus = s.i === f.selected || s.i === f.hovered ? 1.8 : f.selected === null ? 1 : .45;
          const o = shown * focus * (.25 + .35 * s.load);
          const w = Math.max(.8, Math.sqrt(p.perspective) * (1 + .8 * s.load) * zoomScale);
          const ax = p.x + dx * length, ay = p.y + dy * length, bx = p.x - dx * length * .4, by = p.y - dy * length * .4;
          // Tidally heated: white at the star, warming toward the tip that falls inward; a cooler, shorter tail outward.
          fx.line(p.x, p.y, ax, ay, w * 1.8, 1, .62, .42, o * .35, 0, MASKED);
          fx.line(p.x, p.y, ax, ay, w * .55, 1, .9, .8, o * 1.1, 0, MASKED);
          fx.line(p.x, p.y, bx, by, w * .9, .8, .88, 1, o * .55, 0, MASKED);
          // A bead of light sliding down the streak toward the hole.
          const t = (time * s.speed + s.phase) % 1;
          fx.glow(p.x + dx * length * t, p.y + dy * length * t, 2 + 3 * s.load, 1, .75, .55, o * .6 * Math.sin(Math.PI * t), MASKED);
        }
      },
    };
  },
};
