// Iris open: on start, a 1.2 s aperture-blade iris opens over the map, hiding shader warm-up so the first
// visible frame is already a finished one.
//
// The iris waits closed until the map has drawn a few real frames (shaders compiled, sky and lens built),
// then opens. Its seven blades tile everything outside a regular heptagon: each blade runs from one side
// of the aperture out along the next side's line, so the seams form the pinwheel of a real lens iris.
// The aperture grows on an ease-in-out curve and turns as it opens, the way blades swing on their pivots.
// It is one SVG above the map for ~1.5 s, then removed; it never takes pointer events.
// With reduced motion there are no blades: the map simply fades in from black.

const BLADES = 7;
const OPEN_MS = 1200;
const SVG = 'http://www.w3.org/2000/svg';

export default {
  id: 'iris-open',
  name: 'Iris open',
  group: 'Light',
  description: 'On start, a 1.2 s camera iris opens over the map, so the first frame you see is already fully drawn.',
  setup(api) {
    const doc = api.doc;
    const host = api.container;
    // The overlay lives on the map's container (not the feature layer) so it also covers the group labels.
    const root = doc.createElement('div');
    root.setAttribute('aria-hidden', 'true');
    Object.assign(root.style, {position: 'absolute', inset: '0', zIndex: '6', pointerEvents: 'none', overflow: 'hidden',
      background: api.reducedMotion ? '#000' : 'transparent', willChange: 'opacity'});
    const svg = doc.createElementNS(SVG, 'svg');
    Object.assign(svg.style, {position: 'absolute', inset: '0', width: '100%', height: '100%'});
    const defs = doc.createElementNS(SVG, 'defs');
    // Brushed graphite: each blade gets the gradient in its own box, so neighbours catch the light differently.
    const gradient = doc.createElementNS(SVG, 'linearGradient');
    gradient.id = `iris-steel-${Math.random().toString(36).slice(2, 8)}`;
    for (const [k, v] of [['x1', '0'], ['y1', '0'], ['x2', '1'], ['y2', '1']]) gradient.setAttribute(k, v);
    for (const [offset, color] of [['0', '#1b1d22'], ['.45', '#0d0e11'], ['1', '#050506']]) {
      const stop = doc.createElementNS(SVG, 'stop');
      stop.setAttribute('offset', offset); stop.setAttribute('stop-color', color);
      gradient.append(stop);
    }
    defs.append(gradient);
    svg.append(defs);
    const blades = [], seams = [];
    for (let i = 0; i < BLADES; i++) {
      const blade = doc.createElementNS(SVG, 'polygon');
      blade.setAttribute('fill', `url(#${gradient.id})`);
      blade.setAttribute('stroke', '#000');
      blade.setAttribute('stroke-width', '1');
      blade.setAttribute('stroke-linejoin', 'round');
      blades.push(blade);
      // A hairline of light along each blade's leading edge, as on machined metal.
      const seam = doc.createElementNS(SVG, 'line');
      seam.setAttribute('stroke', 'rgba(255, 255, 255, .13)');
      seam.setAttribute('stroke-width', '1');
      seams.push(seam);
    }
    // Light from the map catches the aperture's rim: a faint warm line around the opening.
    const rim = doc.createElementNS(SVG, 'polygon');
    rim.setAttribute('fill', 'none');
    rim.setAttribute('stroke', 'rgba(255, 226, 190, .35)');
    rim.setAttribute('stroke-width', '1.2');
    svg.append(...blades, ...seams, rim);
    if (!api.reducedMotion) root.append(svg);
    host.append(root);

    const started = performance.now();
    let frames = 0, openAt = null, done = false;
    const ease = t => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

    function layout(progress) {
      const {width, height} = host.getBoundingClientRect();
      const cx = width / 2, cy = height / 2;
      // Fully open: the heptagon's inner circle clears the corners.
      const cover = Math.hypot(width, height) / 2 / Math.cos(Math.PI / BLADES) + 4;
      const e = ease(progress);
      const inner = cover * e;
      const corner = inner / Math.cos(Math.PI / BLADES);
      const turn = -1.1 * (1 - e) + .35; // radians: the blades swing as they open
      const far = Math.hypot(width, height) * 2 + corner * 2;
      const vertex = k => {
        const a = turn + k * 2 * Math.PI / BLADES;
        return [cx + Math.cos(a) * corner, cy + Math.sin(a) * corner];
      };
      const vertices = Array.from({length: BLADES}, (_, k) => vertex(k));
      const fmt = pts => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      for (let i = 0; i < BLADES; i++) {
        const a = vertices[i], b = vertices[(i + 1) % BLADES], prev = vertices[(i + BLADES - 1) % BLADES];
        // Side i runs a -> b; its line carries on past b to the edge of the screen (the next seam).
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        const plen = Math.hypot(a[0] - prev[0], a[1] - prev[1]) || 1, pd = [(a[0] - prev[0]) / plen, (a[1] - prev[1]) / plen];
        const outB = [b[0] + d[0] * far, b[1] + d[1] * far], outA = [a[0] + pd[0] * far, a[1] + pd[1] * far];
        blades[i].setAttribute('points', fmt([a, b, outB, outA]));
        seams[i].setAttribute('x1', b[0].toFixed(1)); seams[i].setAttribute('y1', b[1].toFixed(1));
        seams[i].setAttribute('x2', outB[0].toFixed(1)); seams[i].setAttribute('y2', outB[1].toFixed(1));
      }
      rim.setAttribute('points', fmt(vertices));
      rim.setAttribute('stroke-opacity', String(Math.min(1, e * 6) * (1 - e)));
    }
    if (!api.reducedMotion) layout(0);

    function finish() {
      if (done) return;
      done = true;
      root.remove();
    }

    return {
      draw() { frames++; },
      frame(dt, now) {
        if (done) return false;
        // Hold closed until the map has drawn three frames and at least 250 ms have passed (shader warm-up),
        // but never longer than 2.5 s.
        if (openAt === null) {
          if ((frames >= 3 && now - started > 250) || now - started > 2500) openAt = now;
          else return true;
        }
        const t = Math.min(1, (now - openAt) / (api.reducedMotion ? 450 : OPEN_MS));
        if (api.reducedMotion) root.style.opacity = String(1 - t);
        else {
          layout(t);
          // The last stretch fades out too, so the blade edges never sweep off-screen abruptly.
          root.style.opacity = String(1 - Math.max(0, (t - .82) / .18));
        }
        if (t >= 1) finish();
        return false;
      },
      dispose: finish,
    };
  },
};
