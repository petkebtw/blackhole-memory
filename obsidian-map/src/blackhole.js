// The black-hole map as a reusable module: createBlackHole(container, graph, options).
// Used by the standalone page (src/app.js) and the Obsidian plugin (obsidian/).
// graph = {nodes, edges, regions}; see README "Data format".
import { createSkyRenderer, forgetSpaceSky, releaseSpaceSkyCanvas } from './sky.js';
import { createLensRenderer, lensRadius, randomSource } from './lensing.js';
import { createStarRenderer, MASKED, OVER } from './stars.js';
import { createPost } from './post.js';

// True when this browser can draw the black hole. Hosts can show a message instead.
let labelCount = 0;

export function supportsWebGL2(doc) {
  const gl = doc.createElement('canvas').getContext('webgl2');
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return !!gl;
}

/**
 * options:
 *  onSelect(node | null, {index, idea, event})  a star (or empty space) was clicked
 *  readingPanel = true   true: a click also selects the star and flies to its group, leaving room for
 *                        a reading panel. false: clicks only call onSelect; the host shows notes itself.
 *  onRegionChange(name | null, source)  source: 'hub' | 'select' | 'api' | 'update'
 *  onCoreClick()         adds a clickable "Home" target on the black hole
 *  onFps(fps), onMotionChange(enabled)
 *  label                 accessible label for the map
 * returns {update(graph), resize(), destroy(), resetCamera(), select(i), focusRegion(name), zoomBy(f),
 *          flyHome(), setOverlayOpen(open), setMotion(on), hubButton(name), region, selected, motion, moving}
 */
export function createBlackHole(container, graph, options = {}) {
  const {onSelect, onRegionChange, onCoreClick, onFps, onMotionChange, readingPanel = true, features = [],
    label = 'Interactive 3D map of your notes. Drag to rotate, scroll to zoom.'} = options;
  const doc = container.ownerDocument, win = doc.defaultView;
  const events = new AbortController();
  const on = (target, type, fn, opts = {}) => target.addEventListener(type, fn, {...opts, signal: events.signal});
  const make = (tag, className, attrs = {}) => Object.assign(doc.createElement(tag), {className}, attrs);

  // ---- DOM: one WebGL canvas (sky, lens, stars), a 2D canvas for the hover label, group labels, black-hole button ----
  container.classList.add('sbbh');
  const glCanvas = make('canvas', 'sbbh-lens');
  const canvas = make('canvas', 'sbbh-graph');
  const hubLayer = make('div', 'sbbh-hubs');
  const nameLayer = make('div', 'sbbh-names');
  nameLayer.setAttribute('aria-hidden', 'true');
  glCanvas.setAttribute('aria-hidden', 'true');
  // The label is hidden text, not aria-label: apps like Obsidian turn aria-label into a hover tooltip.
  const labelEl = make('span', 'sbbh-sr', {id: `sbbh-label-${++labelCount}`, textContent: label});
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-labelledby', labelEl.id);
  const core = onCoreClick ? make('button', 'sbbh-core', {type: 'button', title: 'Home'}) : null;
  if (core) {
    core.setAttribute('aria-label', 'Open Home');
    core.append(make('span', '', {textContent: 'Home'}));
    on(core, 'click', () => onCoreClick());
  }
  // Features (src/features/) put their DOM here: above the names, below the tooltip canvas.
  const featureLayer = make('div', 'sbbh-features');
  const created = [labelEl, glCanvas, nameLayer, featureLayer, canvas, hubLayer, ...(core ? [core] : [])];
  container.append(...created);
  // The 2D canvas only carries the hover label; every star, link and comet is drawn by the GPU (stars.js).
  const ctx = canvas.getContext('2d');

  const defaultView = {yaw: 0.12, pitch: -0.08, zoom: .86, center: [0, 0, 0]};
  const view = {...defaultView};
  let region = null;
  let cameraMove = null;
  const cameraDuration = 1200;
  let selected = null;
  let filter = null; // Set of node indices to show; everything else fades out. null = show all.
  let hovered = null;
  let hoveredIdea = null;
  let projected = [];
  let projectedIdeas = [];
  let spin = 0;
  let drag = null;
  let pendingFrame = false;
  let glowTime = 0;
  let lastTick = null;
  let overlayOpen = false;
  let destroyed = false;
  let frameId = 0, pendingId = 0;
  const reducedMotion = win.matchMedia('(prefers-reduced-motion: reduce)');
  let glowEnabled = !reducedMotion.matches;
  // quality (0.5-1) scales the WebGL render resolution so the map keeps up with the display's refresh rate.
  let quality = 1;
  const scene = {get view() { return view; }, get time() { return glowTime; }, get region() { return region; },
    get quality() { return quality; }};


  // ---- features (src/features/): optional add-ons that hook into positions, styles, drawing and post ----
  const HOOKS = ['position', 'ideaPosition', 'star', 'idea', 'link', 'under', 'draw', 'overlay', 'post', 'camera', 'frame'];
  const hooks = Object.fromEntries(HOOKS.map(name => [name, []]));
  const listeners = new Map(); // event -> Set of fn
  const loaded = []; // {id, result}
  const linkStyle = {}, ideaStyle = {};
  const guard = (h, ...args) => h(...args);
  let post = null, lastWorld = [], lastPoints = [], lastIdeaPoints = [], lastCamera = null;
  function emit(name, ...args) { for (const fn of listeners.get(name) ?? []) fn(...args); }

  // ---- graph-derived state (rebuilt by update) ----
  let nodes, edges, regions, neighbors, pageOrbits, clusters, ideas, ideaOffsets, beadLinks, beadCount, hubs = [];
  // Notes at or above this link count get diffraction spikes (top ~4% of the map, at least 6 links).
  let spikeDegree = Infinity;
  let clusterKey = '';
  function setGraph(next) {
    nodes = next.nodes;
    const ranked = nodes.map(n => n.degree).sort((x, y) => y - x);
    spikeDegree = Math.max(6, ranked[Math.floor(ranked.length * .04)] ?? Infinity);
    edges = next.edges;
    regions = structuredClone(next.regions);
    // One continuous disc around the Home black hole. Each group is a wedge sized by its page count,
    // and neighbouring wedges overlap a little so the map reads as one vault, not six islands.
    const groupOrder = ['Knowledge', 'Projects', 'Decisions', 'Reference notes', 'Reviews', 'Plans'];
    const rankOf = name => { const i = groupOrder.indexOf(name); return i < 0 ? 99 : i; };
    const groupNames = Object.keys(regions).sort((a, b) => rankOf(a) - rankOf(b));
    const groupWeights = groupNames.map(name => Math.max(1, nodes.filter(n => n.region === name).length) ** .6);
    const weightSum = groupWeights.reduce((a, b) => a + b, 0);
    const sectors = {};
    let sweep = -Math.PI * groupWeights[0] / weightSum;
    groupNames.forEach((name, g) => { const width = 2 * Math.PI * groupWeights[g] / weightSum; sectors[name] = {start: sweep, width}; sweep += width; });
    const frac = x => x - Math.floor(x);
    pageOrbits = nodes.map((node, i) => {
      const sector = sectors[node.region];
      const siblings = nodes.reduce((list, n, j) => { if (n.region === node.region) list.push(j); return list; }, []);
      const slot = siblings.indexOf(i);
      const u = frac(.5 + slot * .7548776662), v = frac(.5 + slot * .5698402910);
      const angle = sector.start - sector.width * .16 + sector.width * 1.32 * u;
      const radius = .34 + .72 * Math.sqrt(v);
      // Real depth: a thick inner bulge thinning toward the rim, plus a gentle galactic warp, so the map
      // reads as a volume from any angle instead of a flat sheet seen edge-on.
      const g1 = Math.max(1e-6, frac(Math.sin(i * 12.9898 + 4.1) * 43758.5453)), g2 = frac(Math.sin(i * 78.233 + 1.7) * 24634.6345);
      const gauss = Math.sqrt(-2 * Math.log(g1)) * Math.cos(6.2832 * g2);
      const thickness = .07 + .17 * Math.exp(-(((radius - .34) / .38) ** 2));
      const z = Math.max(-.42, Math.min(.42, gauss * thickness)) + .09 * radius * Math.sin(angle * 2 + 1.3);
      return [radius * Math.cos(angle), radius * Math.sin(angle) * .9, z];
    });
    Object.entries(regions).forEach(([name, r]) => {
      const own = pageOrbits.filter((_, i) => nodes[i].region === name);
      const mid = sectors[name].start + sectors[name].width / 2;
      r.center = own.length ? [0, 1, 2].map(axis => own.reduce((sum, p) => sum + p[axis], 0) / own.length) : [.7 * Math.cos(mid), .63 * Math.sin(mid), 0];
      r.spread = r.spread.map(v => v * .76);
    });
    neighbors = nodes.map(() => []);
    for (const [a, b] of edges) {
      neighbors[a].push(b);
      neighbors[b].push(a);
    }
    clusters = Object.entries(regions).map(([name, r], index) =>
      ({name, ...r, particles: [], phase: index * 0.83}));
    // Ideas: every h2/h3 section of a page is one tiny orb fanning out from its page.
    ideas = [];
    nodes.forEach((node, page) => (node.ideas || []).forEach((title, k) => ideas.push({page, k, title})));
    ideaOffsets = ideas.map(idea => {
      const rng = seeded(idea.page * 7919 + idea.k * 104729 + 11);
      const count = nodes[idea.page].ideas.length;
      const y = 1 - 2 * (idea.k + .5) / count;
      const ring = Math.sqrt(Math.max(0, 1 - y*y));
      const angle = idea.k * 2.399963229728653 + rng() * 6.2832;
      const reach = .03 + .11 * rng() ** 1.6;
      return [ring*Math.cos(angle)*reach, y*reach*.85, ring*Math.sin(angle)*reach];
    });
    for (const cluster of clusters) {
      let extent = .2;
      const grow = p => { extent = Math.max(extent, Math.hypot(...p.map((v,a) => v - cluster.center[a]))); };
      nodes.forEach((node, i) => { if (node.region === cluster.name) grow(pageOrbits[i]); });
      ideas.forEach((idea, n) => { if (nodes[idea.page].region === cluster.name) grow(pageOrbits[idea.page].map((v,a) => v + ideaOffsets[n][a])); });
      cluster.extent = regions[cluster.name].extent = extent;
    }
    // Light beads: small lights travelling along page links and idea spokes.
    beadLinks = [
      ...ideas.map((idea, n) => ({spoke: true, page: idea.page, idea: n})),
      ...edges.map(([a, b]) => ({spoke: false, a, b})),
    ];
    beadCount = Math.min(320, beadLinks.length);
    buildHubs();
    // The lens only depends on the groups, so it is rebuilt (in the same WebGL context) only when they change.
    const key = JSON.stringify(clusters.map(c => [c.name, c.center, c.spread]));
    if (key !== clusterKey) { clusterKey = key; buildLens(); }
  }

  // ---- WebGL: one context for everything. Several contexts made each frame pay for context switches,
  // which on NVIDIA drivers in Electron cost more than all of the drawing. ----
  const gl = glCanvas.getContext('webgl2', {alpha: false, antialias: false, depth: false, stencil: false,
    powerPreference: 'high-performance'});
  let starRenderer = null, skyRenderer = null, lensRenderer = null;
  function startGL() {
    starRenderer = skyRenderer = null;
    try {
      starRenderer = gl && createStarRenderer(gl);
    } catch (error) {
      console.error('Star renderer unavailable', error);
    }
    try {
      skyRenderer = starRenderer && createSkyRenderer(gl, scene);
    } catch (error) {
      console.error('Sky renderer unavailable', error);
    }
    // Without the GPU layer nothing can be drawn: say so instead of showing an empty, clickable void.
    gpuMessage.hidden = !!starRenderer;
  }
  const gpuMessage = make('div', 'sbbh-gpu-message', {hidden: true,
    textContent: 'The map could not start its GPU renderer. Try restarting the app or updating your graphics driver.'});
  container.append(gpuMessage);
  created.push(gpuMessage);
  startGL();
  // One context now holds everything, so a lost context (GPU reset, sleep/resume) must be won back.
  on(glCanvas, 'webglcontextlost', event => { event.preventDefault(); forgetSpaceSky(gl); });
  on(glCanvas, 'webglcontextrestored', () => {
    startGL();
    post = null;
    emit('context-restored');
    lensRenderer = null;
    clusterKey = '';
    if (clusters) { clusterKey = JSON.stringify(clusters.map(c => [c.name, c.center, c.spread])); buildLens(); }
    draw();
  });
  function buildLens() {
    lensRenderer?.dispose();
    lensRenderer = null;
    if (!starRenderer) return;
    try {
      lensRenderer = createLensRenderer(clusters, scene, gl);
    } catch (error) {
      console.error('Lensing unavailable', error);
    }
  }

  // The whole map turns slowly in its own plane around the black hole.
  function spinPos(p) {
    const c = Math.cos(spin), s = Math.sin(spin);
    return [p[0]*c - p[1]*s, p[0]*s + p[1]*c, p[2]];
  }
  function bobCalm() { return 1 - Math.max(0, Math.min(1, (view.zoom - 2.2) / 1.2)); }
  function pageBase(index, time = glowTime) {
    return pageOrbits[index].map((v,axis) => v + .006*bobCalm()*Math.sin(time*(.13+axis*.027)+index*1.71+axis*2.1));
  }
  function pageWorldPosition(index, time = glowTime) {
    let p = spinPos(pageBase(index, time));
    for (const h of hooks.position) p = h(index, p, time) || p;
    return p;
  }
  function hash(n) {
    n = Math.imul(n ^ 61, 0x27d4eb2d); n ^= n >>> 15; n = Math.imul(n, 0x2c1b3c6d); n ^= n >>> 12;
    return (n >>> 0) / 4294967296;
  }
  function seeded(seed) { return randomSource(Math.floor(hash(seed) * 4294967296)); }
  // spinPos is a rotation, so an idea is its (hooked) page position plus its rotated offset.
  function ideaWorldPosition(n, time = glowTime, page = pageWorldPosition(ideas[n].page, time)) {
    const o = ideaOffsets[n];
    const d = spinPos(o.map((v, axis) => v + .003*bobCalm()*Math.sin(time*(.21+axis*.05)+n*1.3+axis)));
    let p = [page[0] + d[0], page[1] + d[1], page[2] + d[2]];
    for (const h of hooks.ideaPosition) p = h(n, p, time) || p;
    return p;
  }
  // Comets: bright heads with long fading tails on wide orbits outside the groups.
  const comets = Array.from({length: 13}, (_, j) => {
    const r = seeded(900 + j * 37);
    return {radius: 1.22 + .5*r(), tilt: (r()-.5)*1.2, node: r()*6.2832, speed: (.07 + .09*r()) * (r() < .5 ? -1 : 1),
            phase: r()*6.2832, tail: .65 + .7*r(), brightness: .5 + .5*r()};
  });
  function cometWorld(c, angle) {
    const x = Math.cos(angle)*c.radius, y = Math.sin(angle)*c.radius*.94;
    const y1 = y*Math.cos(c.tilt), z1 = y*Math.sin(c.tilt);
    const cn = Math.cos(c.node), sn = Math.sin(c.node);
    return [x*cn - y1*sn, x*sn + y1*cn, z1];
  }

  // ---- group labels ----
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  function buildHubs() {
    hubs = clusters.map(cluster => {
      const button = make('button', 'sbbh-hub', {type: 'button'});
      const dot = make('span', 'sbbh-hub-dot');
      dot.setAttribute('aria-hidden', 'true');
      const name = make('span', 'sbbh-hub-name', {textContent: cluster.name});
      const amount = ideas.filter(idea => nodes[idea.page].region === cluster.name).length;
      const count = make('span', 'sbbh-hub-count',
        {textContent: amount ? plural(amount, 'idea') : plural(nodes.filter(n => n.region === cluster.name).length, 'page')});
      button.append(dot, name, count);
      // plain listener: it goes away with the button when the labels are rebuilt
      button.addEventListener('click', () => {
        select(null);
        onSelect?.(null, {index: null, idea: null, event: null});
        focusRegion(cluster.name, 'hub');
      });
      return {button, cluster};
    });
    hubLayer.replaceChildren(...hubs.map(hub => hub.button));
  }

  function focusRegion(name, source = 'api') {
    if (region === name) return;
    const startVisibility = new Map(clusters.map(cluster => [cluster.name, regionOpacity(cluster.name)]));
    const startHubs = hubOpacity();
    region = name;
    hovered = null;
    hoveredIdea = null;
    const destination = name === null ? defaultView : {
      center: spinPos(regions[name].center),
      zoom: Math.min(3.25, 0.9 / regions[name].extent),
    };
    cameraMove = null;
    if (reducedMotion.matches) {
      Object.assign(view, destination);
      syncTarget();
    } else {
      const targetView = {...view, ...destination};
      for (const angle of ['yaw', 'pitch']) {
        const delta = targetView[angle] - view[angle];
        targetView[angle] = view[angle] + Math.atan2(Math.sin(delta), Math.cos(delta));
      }
      cameraMove = {
        start: performance.now(),
        fraction: 0,
        origin: {...view},
        destination: targetView,
        startVisibility,
        startHubs,
      };
    }
    onRegionChange?.(name, source);
    draw();
  }

  // Opening shot: start edge-on and far out, then sweep into the default view.
  function intro() {
    if (reducedMotion.matches) return;
    Object.assign(view, {...defaultView, yaw: defaultView.yaw - 1.25, pitch: -.012, zoom: .3, center: [0, 0, 0]});
    cameraMove = {start: performance.now(), fraction: 0, duration: 3400, origin: {...view, center: [...view.center]},
      destination: {...defaultView, center: [...defaultView.center]},
      startVisibility: new Map(clusters.map(c => [c.name, regionOpacity(c.name)])), startHubs: hubOpacity()};
  }

  function flyHome() {
    const destination = {...defaultView, zoom: 1.23};
    // Turn the short way round, however many turns the user has spun.
    destination.yaw = view.yaw + Math.atan2(Math.sin(destination.yaw - view.yaw), Math.cos(destination.yaw - view.yaw));
    if (reducedMotion.matches) { Object.assign(view, destination); syncTarget(); }
    else cameraMove = {start: performance.now(), fraction: 0, origin: {...view, center: [...view.center]}, destination,
      startVisibility: new Map(clusters.map(c => [c.name, regionOpacity(c.name)])), startHubs: hubOpacity()};
    draw();
  }

  function project(position, camera) {
    const x = position[0] - view.center[0];
    const y = position[1] - view.center[1];
    const z = position[2] - view.center[2];
    const {cy, sy, cp, sp, width, height} = camera;
    const rx = x * cy - z * sy;
    const rz = x * sy + z * cy;
    const ry = y * cp - rz * sp;
    const depth = y * sp + rz * cp;
    const perspective = 3.4 / (3.4 - depth);
    const scale = Math.min(width, height) * 0.46 * view.zoom * perspective;
    return {x: width / 2 + rx * scale, y: height / 2 + ry * scale, depth,
            perspective};
  }

  function smoothRange(value, start, end) {
    const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }

  function regionOpacity(name) {
    const target = !region || name === region ? 1 : 0;
    if (!cameraMove) return target;
    const fade = smoothRange(cameraMove.fraction, 0.12, 0.82);
    const origin = cameraMove.startVisibility.get(name) ?? target;
    return origin + (target - origin) * fade;
  }

  function hubOpacity() {
    const target = region ? 0 : 1;
    if (!cameraMove) return target * (1 - smoothRange(view.zoom, 1.5, 2.2));
    const fade = region
      ? smoothRange(cameraMove.fraction, 0.05, 0.36)
      : smoothRange(cameraMove.fraction, 0.60, 0.96);
    return cameraMove.startHubs + (target - cameraMove.startHubs) * fade;
  }

  // Star colour: most notes burn near white, a few lean blue or warm, like a real field. Hubs burn amber.
  const AMBER = [1, .7, .36], SPIKE_AMBER = [1, .78, .5];
  function starTint(i) {
    const t = hash(i * 2654435761 + 17);
    return t < .18 ? [.78, .87, 1] : t > .86 ? [1, .9, .76] : [1, 1, 1];
  }
  let labelShown = false;
  // Depth cue: stars on the far side of the disc are a little dimmer, so the map reads as 3D at a glance.
  const depthLight = perspective => Math.min(1.08, Math.max(.55, .35 + .65 * perspective ** 2));

  // Camera hooks shift the view for this frame only: it is restored after drawing, so springs and flights
  // never see the shift.
  let lastDraw = null, lastHover = null;
  function draw() {
    if (destroyed) return;
    const saved = hooks.camera.length ? {...view, center: [...view.center]} : null;
    if (saved) for (const h of hooks.camera) guard(h, view, cameraMove);
    try { drawFrame(); } finally { if (saved) Object.assign(view, saved); }
    if (hovered !== lastHover) { lastHover = hovered; emit('hover', hovered); }
  }
  function drawFrame() {
    const now = performance.now(), dt = Math.min(.1, (now - (lastDraw ?? now)) / 1000);
    lastDraw = now;
    const {width, height} = canvas.getBoundingClientRect();
    const dpr = win.devicePixelRatio || 1;
    const pxWidth = Math.round(width * dpr), pxHeight = Math.round(height * dpr);
    if (canvas.width !== pxWidth || canvas.height !== pxHeight) {
      canvas.width = pxWidth;
      canvas.height = pxHeight;
      labelShown = true;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (labelShown) { ctx.clearRect(0, 0, width, height); labelShown = false; }

    const camera = {width, height, cy: Math.cos(view.yaw), sy: Math.sin(view.yaw),
                    cp: Math.cos(view.pitch), sp: Math.sin(view.pitch)};
    const fx = starRenderer;
    fx?.begin(width, height, Math.min(dpr, 2));
    // Post hooks: draw the frame into an offscreen scene texture, run their passes, then blit the result.
    const postOn = !!(fx && hooks.post.length && (post ??= makePost()));
    if (postOn) fx.setOutput(post.begin(glCanvas.width, glCanvas.height, glowTime));
    fx?.clear();
    fx?.blit(skyRenderer?.(camera), false);
    const world = nodes.map((_, i) => pageWorldPosition(i));
    const points = nodes.map((node, i) => {
      const point = project(world[i], camera);
      return {...point, i, radius: (4 + Math.sqrt(node.degree) * .8) * point.perspective};
    });
    const ideaPoints = ideas.map((idea, n) => ({...project(ideaWorldPosition(n, glowTime, world[idea.page]), camera), n, i: idea.page}));
    const visibility = new Map(clusters.map(cluster => [cluster.name, regionOpacity(cluster.name)]));
    lastWorld = world; lastPoints = points; lastIdeaPoints = ideaPoints; lastCamera = camera;
    const lensLayer = lensRenderer?.(camera, visibility, nodes[selected]?.region);
    fx?.blit(lensLayer, true);
    const home = project([0,0,0],camera);
    const shadowRadius = lensRadius*Math.min(width,height)*.46*view.zoom*home.perspective;
    if (core) {
      // Same for the Home button: transform moves it, and its size only changes when the zoom does.
      const size = Math.round(Math.max(44,2*shadowRadius)) + 'px';
      if (core.style.width !== size) core.style.width = core.style.height = size;
      core.style.transform = `translate3d(${home.x.toFixed(1)}px, ${home.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      const hide = !!region||!!cameraMove||overlayOpen;
      if (core.hidden !== hide) core.hidden = hide;
    }
    fx?.shadow(lensLayer ? {x: home.x, y: home.y, r: shadowRadius} : null);
    if (fx) drawParticles(fx, camera, visibility, !!lensLayer);
    const frame = {fx, camera, project: position => project(position, camera), world, points, ideaPoints, width, height,
      dpr: Math.min(dpr, 2), time: glowTime, dt, visibility, home, shadowRadius, lensed: !!lensLayer, MASKED, OVER,
      selected, hovered, hoveredIdea, region, moving: !!cameraMove};
    if (fx) for (const h of hooks.under) guard(h, frame);

    const adjacent = new Set(neighbors[selected] || []);
    const focusOf = i => filter && !filter.has(i) ? .02 : selected === null ? 1 : i === selected ? 1 : adjacent.has(i) ? .7 : .32;
    if (fx) {
      // Spokes from each page to its ideas: the thin star shapes. They fade toward the idea end.
      for (const p of ideaPoints) {
        const opacity = visibility.get(nodes[p.i].region);
        if (!opacity || (filter && !filter.has(p.i))) continue;
        const from = points[p.i];
        if (p.i === selected || p.i === hovered) fx.line(from.x, from.y, p.x, p.y, .9, 1, 1, 1, opacity * .6, opacity * .35, MASKED);
        else {
          const a = opacity * (selected === null ? .17 : .07) * .83;
          fx.line(from.x, from.y, p.x, p.y, .6, 1, 1, 1, a * 1.15, a * .55, MASKED);
        }
      }
      // Links between pages.
      for (const [a, b] of edges) {
        const opacity = Math.min(visibility.get(nodes[a].region), visibility.get(nodes[b].region));
        if (opacity === 0 || (filter && !(filter.has(a) && filter.has(b)))) continue;
        const active = a === selected || b === selected;
        let alpha = opacity * (active ? .62 : selected === null ? .085 : .035) * (active ? 1 : .74);
        let lw = 1, lr = 1, lg = 1, lb = 1;
        if (hooks.link.length) {
          linkStyle.alpha = 1; linkStyle.width = 1; linkStyle.tint = null; linkStyle.hidden = false; linkStyle.active = active;
          for (const h of hooks.link) h(a, b, linkStyle);
          if (linkStyle.hidden) continue;
          alpha *= linkStyle.alpha; lw = linkStyle.width;
          if (linkStyle.tint) [lr, lg, lb] = linkStyle.tint;
        }
        // Constellation style: each link is brightest where it leaves a star and thins out midway.
        const pa = points[a], pb = points[b], mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2, mid = alpha * (active ? .75 : .35);
        const w = (active ? 1.1 : .55) * lw;
        fx.line(pa.x, pa.y, mx, my, w, lr, lg, lb, alpha * depthLight(pa.perspective), mid, MASKED);
        fx.line(mx, my, pb.x, pb.y, w, lr, lg, lb, mid, alpha * depthLight(pb.perspective), MASKED);
      }
      drawMotion(fx, camera, points, ideaPoints, visibility);
    }

    projected = points.filter(p => (!region || nodes[p.i].region === region) && (!filter || filter.has(p.i))).sort((a,b) => a.depth-b.depth);
    projectedIdeas = ideaPoints.filter(p => (!region || nodes[p.i].region === region) && (!filter || filter.has(p.i)));
    const reveal = cameraMove ? smoothRange(cameraMove.fraction, 0.57, 0.97) : 1;
    const sizeBoost = Math.sqrt(Math.sqrt(view.zoom));
    if (fx && reveal > 0) {
      // Ideas: tiny points with a breath of glow, twinkling slowly.
      for (const p of projectedIdeas) {
        if (p.n === hoveredIdea) continue;
        let r = Math.max(.55, .95 * Math.sqrt(p.perspective) * sizeBoost);
        const twinkle = .5 + .5 * Math.sin(glowTime * (.55 + (p.n % 7) * .1) + p.n);
        if (filter && !filter.has(p.i)) continue;
        let a = reveal * (focusOf(p.i) > .5 ? .5 + .3 * twinkle : .2 + .14 * twinkle) * depthLight(p.perspective);
        let ir = 1, ig = 1, ib = 1;
        if (hooks.idea.length) {
          ideaStyle.size = 1; ideaStyle.alpha = 1; ideaStyle.tint = null; ideaStyle.hidden = false;
          for (const h of hooks.idea) h(p.n, ideaStyle);
          if (ideaStyle.hidden) continue;
          r *= ideaStyle.size; a = Math.min(1, a * ideaStyle.alpha);
          if (ideaStyle.tint) [ir, ig, ib] = ideaStyle.tint;
        }
        fx.glow(p.x, p.y, r * 5, .85 * ir, .9 * ig, ib, a * .12);
        fx.disc(p.x, p.y, r * .9, ir, ig, ib, a);
      }
      // Pages: stars with a real point-spread glow. Topic and project hubs burn amber.
      for (const p of projected) {
        const active = p.i === selected || p.i === hovered;
        const hub = nodes[p.i].category === 'Topic' || nodes[p.i].category === 'Project';
        let [r, g, b] = hub ? AMBER : starTint(p.i);
        let o = reveal * focusOf(p.i) * depthLight(p.perspective);
        // Hubs (many links) read as bright stars; loose notes stay faint, like a real star field.
        const weight = Math.min(1, Math.sqrt(nodes[p.i].degree) / 3);
        const twinkle = .82 + .18 * Math.sin(glowTime * (.4 + (p.i % 5) * .13) + p.i * 1.7);
        let coreSize = (active ? 2.5 : .75 + .95 * weight) * Math.sqrt(p.perspective) * sizeBoost * (hub ? 1.1 : 1);
        let glowGain = 1, spikes = active || nodes[p.i].degree >= spikeDegree;
        if (hooks.star.length) {
          const st = {size: 1, alpha: 1, tint: [r, g, b], glow: 1, spikes, hidden: false, active, hub};
          for (const h of hooks.star) h(p.i, st);
          if (st.hidden) continue;
          coreSize *= st.size; o = Math.min(1.5, o * st.alpha); [r, g, b] = st.tint; glowGain = st.glow; spikes = st.spikes;
        }
        const reach = coreSize * (active ? 7 : 4 + 2.5 * weight);
        fx.glow(p.x, p.y, reach * 1.6, r, g, b, o * (.25 + .3 * weight) * twinkle * glowGain);
        fx.star(p.x, p.y, coreSize * 6, r, g, b, o * (.55 + .45 * weight) * twinkle);
        // Diffraction spikes: tapered four-point rays on the best-connected notes and the selected star.
        if (spikes) {
          const strength = active ? 1 : hub ? .5 : .45, so = o * twinkle * strength;
          const [sr, sg, sb] = hub ? SPIKE_AMBER : [r, g, b];
          const long = coreSize * (7 + 12 * strength), short = long * .42;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            fx.line(p.x, p.y, p.x + dx * long, p.y + dy * long, .7, sr, sg, sb, so * .6, 0);
            fx.line(p.x, p.y, p.x + dx * short, p.y + dy * short, 1.2, sr, sg, sb, so * .9, 0);
          }
        }
      }
      const lit = hoveredIdea === null ? null : projectedIdeas.find(q => q.n === hoveredIdea);
      if (lit) {
        fx.glow(lit.x, lit.y, 16, 1, 1, 1, reveal);
        fx.star(lit.x, lit.y, 12, 1, 1, 1, reveal);
      }
    }
    if (fx) for (const h of hooks.draw) guard(h, frame);
    fx?.flush();
    if (postOn) {
      let image = post.scene;
      for (const h of hooks.post) image = guard(h, {...frame, input: image, post}) || image;
      fx.setOutput(null);
      fx.blit(image.texture ?? image, false);
    }
    if (hooks.overlay.length) for (const h of hooks.overlay) guard(h, frame);

    const hubLight = hubOpacity();
    const hubsHidden = hubLight === 0 || overlayOpen, hubsInert = !!cameraMove || !!region || hubLight < .4, hubAlpha = String(Math.round(hubLight * 100) / 100);
    if (hubLayer.hidden !== hubsHidden) hubLayer.hidden = hubsHidden;
    if (hubLayer.inert !== hubsInert) hubLayer.inert = hubsInert;
    if (hubLayer.style.opacity !== hubAlpha) hubLayer.style.opacity = hubAlpha;
    if (hubLight > 0) positionHubs(camera);
    if (placeNames(width, height, focusOf)) queueDraw();
    const ideaLabel = hoveredIdea === null ? null : projectedIdeas.find(p => p.n === hoveredIdea);
    const label = ideaLabel || projected.find(point => point.i === (hovered ?? selected));
    if (label && !cameraMove) {
      labelShown = true;
      ctx.globalAlpha = 1;
      const font = '-apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif';
      const name = ideaLabel ? ideas[hoveredIdea].title : nodes[label.i].title;
      const sub = ideaLabel ? nodes[label.i].title : '';
      ctx.font = '500 12px ' + font;
      let box = ctx.measureText(name).width;
      ctx.font = '400 11px ' + font;
      if (sub) box = Math.max(box, ctx.measureText(sub).width);
      box = Math.min(width - 12, box + 28);
      const tall = sub ? 44 : 30;
      const lift = ideaLabel ? 12 : label.radius;
      const x = Math.min(Math.max(6, label.x - box / 2), width - box - 6);
      const y = Math.max(4, Math.min(height - tall - 4, label.y - lift - tall - 8));
      ctx.beginPath();
      ctx.roundRect(x, y, box, tall, 10);
      ctx.fillStyle = 'rgba(14, 14, 17, .9)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, .12)';
      ctx.lineWidth = 1;
      ctx.stroke();
      // Hairline highlight along the top edge, like light catching glass.
      const shine = ctx.createLinearGradient(x, 0, x + box, 0);
      shine.addColorStop(0, 'rgba(255,255,255,0)'); shine.addColorStop(.5, 'rgba(255,255,255,.28)'); shine.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = shine;
      ctx.fillRect(x + 10, y + .5, box - 20, 1);
      ctx.fillStyle = '#f2f2f2';
      ctx.font = '500 12px ' + font;
      ctx.fillText(name, x + 14, y + 19, box - 28);
      if (sub) {
        ctx.fillStyle = '#8f8f96';
        ctx.font = '400 11px ' + font;
        ctx.fillText(sub, x + 14, y + 34, box - 28);
      }
    }
  }

  // ---- level of detail: as you zoom in, note titles fade in, then the ideas' own text ----
  // A pool of DOM labels moved by transform (no repaint unless a label's text changes), placed greedily
  // by importance so they never overlap.
  const names = new Map(); // key -> {el, alpha, text}
  const shortTitle = title => title.replace(/^Record:\s*/i, '');
  let lastNames = null;
  // Returns true while any label is still fading, so a paused map keeps drawing until they settle.
  function placeNames(width, height, focusOf) {
    const now = performance.now(), dt = Math.min(.1, (now - (lastNames ?? now)) / 1000);
    lastNames = now;
    const fastSpin = Math.abs(momentum.yaw) + Math.abs(momentum.pitch) > 1.5 || (drag?.moved && !drag.pan);
    const hold = fastSpin || overlayOpen || flying() ? 0 : 1;
    const pageAmount = hold * smoothRange(view.zoom, 1.45, 2.3);
    const ideaAmount = hold * smoothRange(view.zoom, 3.2, 5);
    const wanted = new Map();
    const pageAt = new Map(projected.map(p => ['p' + p.i, p])), ideaAt = new Map(projectedIdeas.map(q => ['i' + q.n, q]));
    const anchorOf = key => (key[0] === 'p' ? pageAt : ideaAt).get(key);
    // More labels the closer you get: a handful of the best-linked notes first, everything nearby later.
    const budget = Math.round(10 + 60 * smoothRange(view.zoom, 1.6, 4.5));
    if (pageAmount > 0) {
      // Group labels and stars claim their space first.
      const boxes = hubs.filter(h => h.box && !hubLayer.hidden).map(h => h.box);
      const fits = (x, y, w, h) => x > 4 && y > 4 && x + w < width - 4 && y + h < height - 4 &&
        !boxes.some(b => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]);
      const sides = (w, h) => [[9, -h / 2], [-w - 9, -h / 2], [-w / 2, 7]];
      const tryPlace = (key, text, p, kind, amount) => {
        if (wanted.size >= budget) return;
        const w = Math.min(kind ? 230 : 210, text.length * (kind ? 5.6 : 6.3) + 6), h = kind ? 14 : 16;
        const options = sides(w, h), last = names.get(key)?.side;
        // A label already showing tries its own side first, so labels do not hop around as the map turns.
        const order = last === undefined ? [0, 1, 2] : [last, ...[0, 1, 2].filter(n => n !== last)];
        for (const side of order) {
          const [ox, oy] = options[side], x = p.x + ox, y = p.y + oy;
          if (!fits(x, y, w, h)) continue;
          boxes.push([x - 12, y - 5, w + 24, h + 10]);
          wanted.set(key, {text, ox, oy, side, kind, alpha: amount});
          return;
        }
      };
      for (const p of projected) if (p.x > 0 && p.y > 0 && p.x < width && p.y < height) boxes.push([p.x - 4, p.y - 4, 8, 8]);
      const shown = key => ((names.get(key)?.alpha ?? 0) > .3 ? 1 : 0);
      const inView = p => p.x > 0 && p.y > 0 && p.x < width && p.y < height;
      const pages = projected.filter(p => p.i !== hovered && p.i !== selected && inView(p))
        .sort((a, b) => shown('p' + b.i) - shown('p' + a.i) || nodes[b.i].degree - nodes[a.i].degree || b.perspective - a.perspective);
      for (const p of pages) tryPlace('p' + p.i, shortTitle(nodes[p.i].title), p, 0, pageAmount * focusOf(p.i) * depthLight(p.perspective));
      if (ideaAmount > 0) {
        const cx = width / 2, cy = height / 2;
        const near = projectedIdeas.filter(q => q.n !== hoveredIdea && inView(q))
          .sort((a, b) => shown('i' + b.n) - shown('i' + a.n) || Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
        for (const q of near) tryPlace('i' + q.n, ideas[q.n].title, q, 1, ideaAmount * focusOf(q.i) * depthLight(q.perspective) * .9);
      }
    }
    for (const [key, want] of wanted) {
      let entry = names.get(key);
      if (!entry) {
        entry = {el: make('span', 'sbbh-name'), alpha: 0, text: ''};
        names.set(key, entry);
        nameLayer.append(entry.el);
      }
      if (entry.text !== want.text) { entry.el.textContent = entry.text = want.text; entry.el.classList.toggle('is-idea', !!want.kind); }
      Object.assign(entry, {ox: want.ox, oy: want.oy, side: want.side, goal: want.alpha});
    }
    const rate = 1 - Math.exp(-dt * 11);
    let moving = false;
    for (const [key, entry] of names) {
      if (!wanted.has(key)) entry.goal = 0;
      entry.alpha += (entry.goal - entry.alpha) * rate;
      // Fading labels keep following their star; one whose star has gone leaves at once.
      const at = anchorOf(key);
      if ((entry.goal === 0 && entry.alpha < .02) || !at) { entry.el.remove(); names.delete(key); continue; }
      if (Math.abs(entry.goal - entry.alpha) > .01) moving = true;
      entry.el.style.transform = `translate3d(${(at.x + entry.ox).toFixed(1)}px, ${(at.y + entry.oy).toFixed(1)}px, 0)`;
      const shown = entry.alpha.toFixed(2);
      if (entry.shown !== shown) entry.el.style.opacity = entry.shown = shown;
    }
    return moving;
  }

  // Light beads on links, and comets on wide orbits around the outside.
  function drawMotion(fx, camera, points, ideaPoints, visibility) {
    for (let j = 0; j < beadCount; j++) {
      const duration = 2.6 + 2.8 * hash(j * 3 + 1);
      const t = glowTime / duration + hash(j * 3 + 2);
      const cycle = Math.floor(t), f = t - cycle;
      const link = beadLinks[Math.floor(hash(j * 7919 + cycle * 104729) * beadLinks.length)];
      let start, end, opacity, touches;
      if (link.spoke) {
        opacity = visibility.get(nodes[link.page].region);
        [start, end] = hash(j + cycle * 31) < .5 ? [points[link.page], ideaPoints[link.idea]] : [ideaPoints[link.idea], points[link.page]];
        touches = link.page === selected;
      } else {
        opacity = Math.min(visibility.get(nodes[link.a].region), visibility.get(nodes[link.b].region));
        [start, end] = hash(j + cycle * 31) < .5 ? [points[link.a], points[link.b]] : [points[link.b], points[link.a]];
        touches = link.a === selected || link.b === selected;
      }
      if (!opacity) continue;
      const alpha = opacity * Math.sin(Math.PI * f) * (selected === null || touches ? .85 : .2);
      const x = start.x + (end.x - start.x) * f, y = start.y + (end.y - start.y) * f;
      // A short streak that fades out behind the bead.
      const back = Math.max(0, f - .14);
      fx.line(start.x + (end.x - start.x) * back, start.y + (end.y - start.y) * back, x, y, .9, 1, 1, 1, 0, alpha * .55, MASKED);
      fx.glow(x, y, 7, 1, 1, 1, alpha * .7, MASKED);
      fx.disc(x, y, .95, 1, 1, 1, alpha, MASKED);
    }
    const cometLight = hubOpacity();
    if (cometLight > 0) for (const comet of comets) {
      const head = comet.phase + comet.speed * glowTime;
      const direction = Math.sign(comet.speed), steps = 44;
      // Tail: a smooth ribbon that thins and fades, with a faint cool sheen near the head.
      let previous = null, previousFade = 0;
      for (let k = 0; k <= steps; k++) {
        const p = project(cometWorld(comet, head - direction * comet.tail * k / steps), camera);
        const fade = (1 - k / steps) ** 1.7;
        if (previous) {
          const a0 = cometLight * comet.brightness * previousFade * .8, a1 = cometLight * comet.brightness * fade * .8;
          fx.line(previous.x, previous.y, p.x, p.y, .35 + 1.5 * fade, .9 + .1 * fade, .95 + .05 * fade, 1, a0, a1, MASKED);
        }
        previous = p; previousFade = fade;
      }
      const h = project(cometWorld(comet, head), camera);
      fx.glow(h.x, h.y, 16, .92, .96, 1, cometLight * comet.brightness, MASKED);
      fx.star(h.x, h.y, 10, 1, 1, 1, cometLight * comet.brightness, MASKED);
    }
  }

  // Without the lens (no WebGL lensing), a soft ambient glow marks each group.
  function drawParticles(fx, camera, visibility, lensed) {
    if (lensed) return;
    const {width, height} = camera;
    for (const cluster of clusters) {
      const visible = visibility.get(cluster.name);
      if (visible === 0) continue;
      const center = project(spinPos(cluster.center), camera);
      const dimmed = selected !== null && nodes[selected].region !== cluster.name;
      const radius = Math.min(width, height) * 0.29 * view.zoom * center.perspective;
      fx.glow(center.x, center.y, radius, 1, 1, 1,
        .12 * visible * (dimmed ? 0.45 : 1) * (0.70 + 0.30 * Math.sin(glowTime * 0.58 + cluster.phase) ** 2));
    }
  }

  function queueDraw() {
    if (pendingFrame || destroyed) return;
    pendingFrame = true;
    pendingId = win.requestAnimationFrame(() => {
      pendingFrame = false;
      draw();
    });
  }

  // Group labels move with the map every frame. They move by transform only, so the browser composites
  // them without repainting their text (repainting them each frame cost Electron about half its frame rate).
  function positionHubs(camera) {
    for (const hub of hubs) {
      const point = project(spinPos(hub.cluster.center), camera);
      const x = Math.min(camera.width - 60, Math.max(60, point.x)), y = Math.min(camera.height - 70, Math.max(70, point.y));
      hub.button.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      hub.box = [x - 60, y - 22, 120, 44];
      const z = String(Math.round(point.depth * 100 + 100));
      if (hub.z !== z) hub.button.style.zIndex = hub.z = z;
    }
  }

  function select(index) {
    selected = index;
    hovered = null;
    hoveredIdea = null;
    if (index !== null) focusRegion(nodes[index].region, 'select');
    emit('select', index);
    draw();
  }
  function clearSelection() {
    if (selected === null) return;
    select(null);
    onSelect?.(null, {index: null, idea: null, event: null});
  }

  function pick(event) {
    if (cameraMove && !cameraMove.free) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    let best = null;
    for (const p of projected) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= p.radius + 4 + view.zoom * 2 && (!best || d < best.d)) best = {d, page: p.i, idea: null};
    }
    for (const p of projectedIdeas) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= 6 + view.zoom * 2 && (!best || d < best.d - 1)) best = {d, page: p.i, idea: p.n};
    }
    return best;
  }
  // ---- camera: input moves a target view, and the real view glides after it on a critically damped
  // spring. Drags keep their momentum, zoom anchors on the cursor, right/middle/shift-drag pans. ----
  const MIN_ZOOM = .45, MAX_ZOOM = 10;
  const target = {yaw: view.yaw, pitch: view.pitch, zoom: view.zoom, center: [...view.center]};
  const momentum = {yaw: 0, pitch: 0, center: [0, 0, 0]};
  function syncTarget() {
    Object.assign(target, {yaw: view.yaw, pitch: view.pitch, zoom: view.zoom, center: [...view.center]});
    momentum.yaw = momentum.pitch = 0; momentum.center = [0, 0, 0];
  }
  // World directions of the screen's right and down axes (see project()).
  function screenAxes(yaw = target.yaw, pitch = target.pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return {right: [cy, 0, -sy], down: [-sy * sp, cp, -cy * sp]};
  }
  const pixelScale = zoomLevel => { const {width, height} = canvas.getBoundingClientRect(); return Math.max(1, Math.min(width, height)) * .46 * zoomLevel; };
  // User input takes the camera from a scripted flight. The flight's fades (regions, labels, stars)
  // keep running to the end on their own clock, so nothing pops; only the camera path is dropped.
  function takeOver() {
    if (!cameraMove || cameraMove.free) return;
    cameraMove.free = true;
    syncTarget();
  }
  const flying = () => !!cameraMove && !cameraMove.free;
  // While a wheel zoom settles, the world point that was under the cursor stays under it on every frame.
  let anchor = null;
  const pointerAt = {x: null, y: null};
  // Zoom by factor, keeping the point under (x, y) (CSS px from the canvas corner) where it is.
  function zoomAt(factor, x, y) {
    takeOver();
    const {width, height} = canvas.getBoundingClientRect();
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, target.zoom * factor));
    if (x !== undefined) {
      const ox = x - width / 2, oy = y - height / 2;
      if (!anchor || anchor.ox !== ox || anchor.oy !== oy) {
        const {right, down} = screenAxes(view.yaw, view.pitch), s = pixelScale(view.zoom);
        anchor = {ox, oy, point: view.center.map((c, k) => c + (right[k] * ox + down[k] * oy) / s)};
      }
      const {right, down} = screenAxes(), s = pixelScale(next);
      target.center = anchor.point.map((c, k) => c - (right[k] * ox + down[k] * oy) / s);
    }
    target.zoom = next;
    queueDraw();
  }
  function zoom(factor) { zoomAt(factor); }
  function panBy(dx, dy) {
    const s = pixelScale(target.zoom), {right, down} = screenAxes();
    target.center = target.center.map((c, k) => c - (right[k] * dx + down[k] * dy) / s);
  }
  const clampPitch = p => Math.max(-1.45, Math.min(1.45, p));

  on(canvas, 'contextmenu', event => event.preventDefault());
  on(canvas, 'pointerdown', event => {
    if (drag || ![0, 1, 2].includes(event.button)) return;
    if (event.button === 1) event.preventDefault(); // no autoscroll on middle-drag
    momentum.yaw = momentum.pitch = 0; momentum.center = [0, 0, 0];
    anchor = null;
    const pan = event.button !== 0 || event.shiftKey;
    drag = {id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), moved: false, pan,
      hit: pan || flying() ? null : pick(event), duringFlight: flying()};
    canvas.setPointerCapture(event.pointerId);
  });
  on(canvas, 'pointermove', event => {
    if (drag) {
      if (event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      // Only a real drag takes over a flight: a plain click (or double-click) lets the flight finish.
      if (!drag.moved) takeOver();
      const now = performance.now(), dt = Math.max(1, now - drag.t) / 1000, blend = Math.min(1, dt * 18);
      if (drag.pan) {
        const before = [...target.center];
        panBy(dx, dy);
        momentum.center = momentum.center.map((m, k) => m + ((target.center[k] - before[k]) / dt - m) * blend);
      } else {
        // Rotation slows a little when zoomed in, so close-up work stays precise.
        const speed = .0062 / Math.max(1, target.zoom);
        target.yaw += dx * speed;
        target.pitch = clampPitch(target.pitch + dy * speed);
        momentum.yaw += (dx * speed / dt - momentum.yaw) * blend;
        momentum.pitch += (dy * speed / dt - momentum.pitch) * blend;
      }
      Object.assign(drag, {x: event.clientX, y: event.clientY, t: now, moved: true});
      hovered = null;
      hoveredIdea = null;
      canvas.classList.add('dragging');
    } else {
      repick(event.clientX, event.clientY);
    }
    queueDraw();
  });
  function repick(x, y) {
    pointerAt.x = x; pointerAt.y = y;
    const hit = pick({clientX: x, clientY: y});
    hovered = hit?.page ?? null;
    hoveredIdea = hit?.idea ?? null;
  }
  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const clicked = event.type === 'pointerup' && !drag.moved && !drag.pan && !drag.duringFlight;
    const hit = drag.hit;
    // A drag that stopped before release throws nothing.
    if (performance.now() - drag.t > 90) { momentum.yaw = momentum.pitch = 0; momentum.center = [0, 0, 0]; }
    drag = null;
    canvas.classList.remove('dragging');
    if (!clicked) return;
    const index = hit?.page ?? null;
    if (index === null) emit('click-empty', event);
    if (readingPanel) select(index);
    onSelect?.(index === null ? null : nodes[index], {index, idea: hit?.idea != null ? ideas[hit.idea] : null, event});
  }
  on(canvas, 'pointerup', endDrag);
  on(canvas, 'pointercancel', endDrag);
  on(canvas, 'lostpointercapture', endDrag);
  on(canvas, 'pointerleave', () => { hovered = null; hoveredIdea = null; pointerAt.x = null; draw(); });
  // On the container, so wheel over a group label or the Home button still zooms.
  on(container, 'wheel', event => {
    // Panels inside the host (reading pane, dashboard) keep their own scrolling.
    if (event.target !== canvas && !event.target.closest?.('.sbbh-hubs, .sbbh-core')) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    // Trackpad pinch arrives as ctrl+wheel with small deltas: give it more gain.
    const delta = Math.max(-240, Math.min(240, event.deltaY * lines * (event.ctrlKey ? 3 : 1)));
    zoomAt(Math.exp(-delta * .0011), event.clientX - rect.left, event.clientY - rect.top);
  }, {passive: false});
  on(canvas, 'dblclick', event => {
    // The first click of the pair already selected the star (and started its flight, which blocks pick).
    const hit = pick(event) ?? (selected !== null ? {page: selected} : null);
    if (hit) { flyTo(hit.page); return; }
    const rect = canvas.getBoundingClientRect();
    zoomAt(event.altKey ? .45 : 2.2, event.clientX - rect.left, event.clientY - rect.top);
  });
  // Double-click a star: a smooth flight that centres it, close enough to read its ideas.
  function flyTo(index) {
    const destination = {...view, center: pageWorldPosition(index), zoom: Math.max(4, view.zoom)};
    if (reducedMotion.matches) { Object.assign(view, destination); syncTarget(); draw(); return; }
    cameraMove = {start: performance.now(), fraction: 0, duration: 1100, origin: {...view, center: [...view.center]}, destination,
      startVisibility: new Map(clusters.map(c => [c.name, regionOpacity(c.name)])), startHubs: hubOpacity()};
  }
  // Glide the view toward the target. Returns true while it is still moving.
  function glide(dt) {
    const still = reducedMotion.matches;
    if (still) { momentum.yaw = momentum.pitch = 0; momentum.center = [0, 0, 0]; }
    if (!drag && (Math.abs(momentum.yaw) + Math.abs(momentum.pitch) > 1e-4 || momentum.center.some(m => Math.abs(m) > 1e-5))) {
      target.yaw += momentum.yaw * dt;
      target.pitch = clampPitch(target.pitch + momentum.pitch * dt);
      target.center = target.center.map((c, k) => c + momentum.center[k] * dt);
      const decay = Math.exp(-dt * 3.4);
      momentum.yaw *= decay; momentum.pitch *= decay; momentum.center = momentum.center.map(m => m * decay);
    }
    const k = still ? 1 : 1 - Math.exp(-dt * (drag ? 26 : 11));
    view.yaw += (target.yaw - view.yaw) * k;
    view.pitch += (target.pitch - view.pitch) * k;
    view.zoom = Math.exp(Math.log(view.zoom) + (Math.log(target.zoom) - Math.log(view.zoom)) * k);
    if (anchor && !drag) {
      const {right, down} = screenAxes(view.yaw, view.pitch), s = pixelScale(view.zoom);
      view.center = anchor.point.map((c, i) => c - (right[i] * anchor.ox + down[i] * anchor.oy) / s);
      if (Math.abs(Math.log(target.zoom / view.zoom)) < 1e-3) { view.center = [...target.center]; anchor = null; }
    } else view.center = view.center.map((c, i) => c + (target.center[i] - c) * k);
    return Math.abs(target.yaw - view.yaw) + Math.abs(target.pitch - view.pitch) + Math.abs(Math.log(target.zoom / view.zoom)) +
      Math.hypot(...target.center.map((c, i) => c - view.center[i])) > 1e-4;
  }
  on(reducedMotion, 'change', event => {
    glowEnabled = !event.matches;
    lastTick = null;
    onMotionChange?.(glowEnabled);
  });
  let mapVisible = true;
  const visibilityWatch = new win.IntersectionObserver(entries => {
    mapVisible = entries[0].isIntersecting;
    lastTick = null;
  });
  visibilityWatch.observe(canvas);
  const sizeWatch = new win.ResizeObserver(() => queueDraw());
  sizeWatch.observe(canvas);

  const fpsMeter = {frames: 0, since: null, peak: 0, good: 0};
  function countFrame(now) {
    fpsMeter.frames++;
    fpsMeter.since ??= now;
    if (now - fpsMeter.since < 500) return;
    const fps = fpsMeter.frames * 1000 / (now - fpsMeter.since);
    onFps?.(Math.round(fps));
    fpsMeter.frames = 0; fpsMeter.since = now;
    // Adaptive resolution: the best rate seen approximates the display refresh. Drop resolution quickly
    // when frames fall behind it, and win it back slowly once frames are steady again.
    if (!glowEnabled && !cameraMove) return;
    fpsMeter.peak = Math.max(fpsMeter.peak * .995, fps);
    if (fps < fpsMeter.peak * .86 && quality > .5) { quality = Math.max(.5, quality * .87); fpsMeter.good = 0; queueDraw(); }
    else if (fps >= fpsMeter.peak * .96 && quality < 1 && ++fpsMeter.good >= 4) { quality = Math.min(1, quality + .06); fpsMeter.good = 0; }
  }
  let lastGlide = null, lastFrameHook = null;
  function animate(now) {
    if (destroyed) return;
    countFrame(now);
    if (cameraMove?.free) {
      cameraMove.fraction = Math.max(0, Math.min(1, (now - cameraMove.start) / (cameraMove.duration ?? cameraDuration)));
      if (cameraMove.fraction === 1) cameraMove = null;
    }
    if (cameraMove && !cameraMove.free) {
      anchor = null;
      const {start, origin, destination} = cameraMove;
      const fraction = Math.max(0, Math.min(1, (now - start) / (cameraMove.duration ?? cameraDuration)));
      cameraMove.fraction = fraction;
      const eased = fraction ** 3 * (10 - 15 * fraction + 6 * fraction ** 2);
      const mix = (from, to) => from + (to - from) * eased;
      view.center = origin.center.map((value, axis) => mix(value, destination.center[axis]));
      // Zoom travels in log space (even pace at every scale), and long flights rise a little mid-way,
      // like a camera crane pulling back to show where it is going.
      const travel = Math.hypot(...origin.center.map((v, k) => v - destination.center[k])) + Math.abs(Math.log(destination.zoom / origin.zoom)) * .3;
      const lift = 1 - Math.min(.32, travel * .4) * Math.sin(Math.PI * eased);
      view.zoom = Math.exp(mix(Math.log(origin.zoom), Math.log(destination.zoom))) * lift;
      view.yaw = mix(origin.yaw, destination.yaw);
      view.pitch = mix(origin.pitch, destination.pitch);
      if (fraction === 1) { cameraMove = null; syncTarget(); }
      else Object.assign(target, {yaw: view.yaw, pitch: view.pitch, zoom: view.zoom, center: [...view.center]});
      queueDraw();
    } else {
      const dt = Math.min(.05, Math.max(0, (now - (lastGlide ?? now)) / 1000));
      if (glide(dt)) {
        // The map moved under a still cursor: refresh what it hovers.
        if (!drag && pointerAt.x !== null) repick(pointerAt.x, pointerAt.y);
        if (!pendingFrame) queueDraw();
      }
    }
    lastGlide = now;
    if (hooks.frame.length && mapVisible && !doc.hidden) {
      const fdt = Math.min(.1, Math.max(0, (now - (lastFrameHook ?? now)) / 1000));
      lastFrameHook = now;
      let more = false;
      for (const h of hooks.frame) more = guard(h, fdt, now) === true || more;
      if (more && !pendingFrame && !glowEnabled) queueDraw();
    } else lastFrameHook = null;
    if (glowEnabled && !doc.hidden && mapVisible) {
      if (lastTick === null) lastTick = now;
      const step = Math.max(0, Math.min(0.1, (now - lastTick) / 1000));
      glowTime += step;
      if (!region && selected === null && !drag && !cameraMove && !overlayOpen) spin += step * .035 * (hovered === null && hoveredIdea === null ? 1 - smoothRange(view.zoom, 2.2, 3.2) : 0);
      lastTick = now;
      // One frame rebuilds moving page positions, hit targets, connection
      // endpoints, sky, and plasma with the same time value.
      if (!pendingFrame) draw();
    } else {
      lastTick = null;
    }
    frameId = win.requestAnimationFrame(animate);
  }

  function makePost() {
    try { return createPost(gl); } catch (error) { console.error('Post effects unavailable', error); hooks.post.length = 0; return null; }
  }
  function featureApi(id, layer) {
    const cleanups = [];
    return {
      id, doc, win, container, layer, gl, canvas, glCanvas, scene, lensRadius,
      get nodes() { return nodes; }, get edges() { return edges; }, get ideas() { return ideas; },
      get clusters() { return clusters; }, get regions() { return regions; }, get neighbors() { return neighbors; },
      get view() { return view; }, get target() { return target; }, get time() { return glowTime; },
      get selected() { return selected; }, get hovered() { return hovered; }, get hoveredIdea() { return hoveredIdea; },
      get region() { return region; }, get moving() { return !!cameraMove; }, get dragging() { return !!drag?.moved; },
      get motion() { return glowEnabled; }, get reducedMotion() { return reducedMotion.matches; },
      get overlayOpen() { return overlayOpen; }, get quality() { return quality; }, get spin() { return spin; },
      get pointer() { return pointerAt.x === null ? null : {...pointerAt}; },
      // World and screen positions from the last drawn frame (screen: CSS px relative to the map).
      pagePosition: i => lastWorld[i] ?? pageWorldPosition(i),
      ideaPosition: n => ideaWorldPosition(n),
      screenOf: i => lastPoints[i] ?? null,
      ideaScreenOf: n => lastIdeaPoints[n] ?? null,
      project: position => lastCamera ? project(position, lastCamera) : null,
      pick: (x, y) => pick({clientX: x + canvas.getBoundingClientRect().left, clientY: y + canvas.getBoundingClientRect().top}),
      spinPos,
      camera: {
        zoomAt, panBy, flyTo, takeOver, syncTarget, limits: {minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM},
        orbit(dyaw, dpitch) { target.yaw += dyaw; target.pitch = clampPitch(target.pitch + dpitch); queueDraw(); },
        // Fly to any world point. Optional {zoom, yaw, pitch, duration}.
        flyToPoint(center, opts = {}) {
          const destination = {...view, center: [...center], zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, opts.zoom ?? view.zoom)),
            yaw: opts.yaw ?? view.yaw, pitch: clampPitch(opts.pitch ?? view.pitch)};
          if (reducedMotion.matches) { Object.assign(view, destination); syncTarget(); draw(); return; }
          cameraMove = {start: performance.now(), fraction: 0, duration: opts.duration ?? 1100, origin: {...view, center: [...view.center]}, destination,
            startVisibility: new Map(clusters.map(c => [c.name, regionOpacity(c.name)])), startHubs: hubOpacity()};
        },
        home: flyHome,
      },
      // select(i) behaves like a click on the star: it opens the reading panel when the host has one.
      select(index, {notify = true} = {}) {
        if (readingPanel || index === null) select(index);
        if (notify) onSelect?.(index === null ? null : nodes[index], {index, idea: null, event: null});
      },
      focusRegion: name => focusRegion(name, 'feature'),
      on(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
        const off = () => listeners.get(name)?.delete(fn);
        cleanups.push(off);
        return off;
      },
      // DOM listeners removed with the map (and with the feature).
      listen(target2, type, fn, opts = {}) { target2.addEventListener(type, fn, {...opts, signal: events.signal}); cleanups.push(() => target2.removeEventListener(type, fn, opts)); },
      requestFrame: () => queueDraw(),
      createPass: body => (post ??= makePost())?.createPass(body) ?? null,
      get post() { return post; },
      cleanups,
    };
  }
  function startFeatures() {
    for (const feature of features) {
      if (!feature?.id || typeof feature.setup !== 'function') continue;
      const layer = make('div', 'sbbh-feature');
      layer.dataset.feature = feature.id;
      featureLayer.append(layer);
      const api = featureApi(feature.id, layer);
      let result;
      try { result = feature.setup(api) || {}; } catch (error) {
        console.error(`Map feature "${feature.id}" failed to start`, error);
        for (const fn of api.cleanups) fn();
        layer.remove();
        continue;
      }
      const entry = {id: feature.id, result, api, layer, wrapped: []};
      for (const name of HOOKS) {
        const fn = result[name];
        if (typeof fn !== 'function') continue;
        // A feature that throws is switched off, never the map.
        const safe = (...args) => { try { return fn.apply(result, args); } catch (error) { failFeature(entry, error); return undefined; } };
        hooks[name].push(safe);
        entry.wrapped.push([name, safe]);
      }
      loaded.push(entry);
    }
  }
  function unhook(entry) {
    for (const [name, safe] of entry.wrapped) { const list = hooks[name], k = list.indexOf(safe); if (k >= 0) list.splice(k, 1); }
    entry.wrapped = [];
    for (const fn of entry.api.cleanups) fn();
    try { entry.result.dispose?.(); } catch (error) { console.error(error); }
    entry.layer.remove();
  }
  function failFeature(entry, error) {
    if (!loaded.includes(entry)) return;
    console.error(`Map feature "${entry.id}" failed and was switched off`, error);
    loaded.splice(loaded.indexOf(entry), 1);
    unhook(entry);
  }
  function stopFeatures() { for (const entry of loaded.splice(0)) unhook(entry); }

  setGraph(graph);
  releaseSpaceSkyCanvas();
  startFeatures();
  intro();
  draw();
  frameId = win.requestAnimationFrame(animate);

  return {
    // New notes, links or groups: keeps the WebGL contexts and camera, swaps the data.
    update(next) {
      const path = selected === null ? null : nodes[selected]?.path;
      setGraph(next);
      selected = path == null ? null : nodes.findIndex(n => n.path === path);
      if (selected < 0) selected = null;
      hovered = null;
      hoveredIdea = null;
      if (region !== null && !regions[region]) { region = null; cameraMove = null; Object.assign(view, defaultView); syncTarget(); onRegionChange?.(null, 'update'); }
      emit('update');
      draw();
    },
    resize: () => draw(),
    resetCamera() {
      if (region) { clearSelection(); focusRegion(null, 'api'); return; }
      clearSelection();
      cameraMove = null;
      Object.assign(view, defaultView);
      syncTarget();
      draw();
    },
    select,
    focusRegion: name => focusRegion(name, 'api'),
    zoomBy: zoom,
    flyHome,
    setOverlayOpen(open) { overlayOpen = open; draw(); },
    // Show only these notes (array of node indices); null or an empty array shows everything again.
    setFilter(indices) {
      filter = indices && indices.length ? new Set(indices) : null;
      if (filter && hovered !== null && !filter.has(hovered)) hovered = null;
      hoveredIdea = null;
      if (filter && selected !== null && !filter.has(selected)) select(null);
      draw();
    },
    get filtered() { return filter ? filter.size : 0; },
    setMotion(enabled) { glowEnabled = enabled; lastTick = null; },
    hubButton: name => hubs.find(hub => hub.cluster.name === name)?.button,
    get region() { return region; },
    get selected() { return selected; },
    get motion() { return glowEnabled; },
    get moving() { return !!cameraMove; },
    // Ids of the features that started (a feature whose setup threw is left out).
    get features() { return loaded.map(f => f.id); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      events.abort();
      win.cancelAnimationFrame(frameId);
      win.cancelAnimationFrame(pendingId);
      visibilityWatch.disconnect();
      sizeWatch.disconnect();
      stopFeatures();
      if (gl && !gl.isContextLost()) for (const renderer of [skyRenderer, lensRenderer, starRenderer, post]) renderer?.dispose();
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      for (const el of created) {
        if (el instanceof win.HTMLCanvasElement) el.width = el.height = 0;
        el.remove();
      }
      skyRenderer = lensRenderer = starRenderer = null;
      hubs = [];
      container.classList.remove('sbbh');
    },
  };
}
