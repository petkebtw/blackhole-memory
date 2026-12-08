// Shared DOM helpers for agent D's "smart" features: one style sheet, click routing for elements in api.layer,
// clipboard, and cheap per-frame placement (transform and opacity only).

const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// The look matches the map's own labels: white text on dark glass, amber for anything that wants attention.
const CSS = `
/* Host pages style bare buttons (sizes, shadows): undo that for ours. */
.sbbh button.sbd, .sbbh .sbd button { width: auto; height: auto; min-width: 0; min-height: 0; margin: 0; box-shadow: none; text-transform: none; }
.sbbh .sbd { position: absolute; left: 0; top: 0; will-change: transform, opacity; font: 500 11px/16px ${FONT};
  letter-spacing: -.005em; color: rgba(240, 240, 244, .92); -webkit-font-smoothing: antialiased; user-select: none; }
.sbbh .sbd-pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px 2px 7px; border-radius: 999px; white-space: nowrap;
  background: rgba(10, 12, 20, .58); border: 1px solid rgba(255, 255, 255, .09); backdrop-filter: blur(8px);
  text-shadow: 0 0 6px #000; font-size: 10.5px; line-height: 15px; transition: background .15s, border-color .15s, color .15s, opacity .25s; }
.sbbh .sbd-pill b { font-weight: 600; color: #fff; }
.sbbh .sbd-pill i { font-style: normal; color: rgba(190, 196, 210, .8); font-weight: 400; }
.sbbh .sbd-pill.is-amber { border-color: rgba(255, 190, 110, .25); }
.sbbh .sbd-pill.is-amber b { color: #ffd59a; }
.sbbh .sbd-pill.is-red b { color: #ff9a86; }
.sbbh .sbd-pill.is-cold { border-color: rgba(150, 185, 255, .18); }
.sbbh .sbd-pill.is-cold b { color: #b9ceff; }
.sbbh .sbd-hit { pointer-events: auto; }
.sbbh .sbd-hit.is-hover, .sbbh .sbd-pill.is-on { background: rgba(28, 32, 46, .78); border-color: rgba(255, 255, 255, .22); }
.sbbh .sbd-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; box-shadow: 0 0 6px currentColor; flex: none; }
.sbbh .sbd-pill.is-amber .sbd-dot { color: #ffc46b; }
.sbbh .sbd-pill.is-red .sbd-dot { color: #ff7a5c; }
.sbbh .sbd-pill.is-cold .sbd-dot { color: #9fb8ff; }
.sbbh .sbd-ring { width: 22px; height: 22px; border-radius: 50%; margin: -11px 0 0 -11px; }
.sbbh .sbd-card { width: 292px; padding: 11px 13px 12px; border-radius: 12px; background: rgba(10, 12, 20, .8);
  border: 1px solid rgba(255, 255, 255, .1); backdrop-filter: blur(14px); box-shadow: 0 12px 40px rgba(0, 0, 0, .55);
  font-weight: 400; font-size: 11.5px; line-height: 1.45; color: #e6e6ec; pointer-events: auto; opacity: 0; transition: opacity .18s; }
.sbbh .sbd-card.is-open { opacity: 1; }
.sbbh .sbd-card[hidden] { display: none; }
.sbbh .sbd-card h4 { margin: 0 0 2px; font: 600 12.5px/1.35 ${FONT}; letter-spacing: -.01em; color: #fff; }
.sbbh .sbd-card .sbd-sub { color: rgba(185, 190, 205, .78); font-size: 10.5px; margin-bottom: 8px; }
.sbbh .sbd-card .sbd-sub b { color: #ffd59a; font-weight: 500; }
.sbbh .sbd-card .sbd-code { display: flex; align-items: center; gap: 8px; margin: 0 0 9px; padding: 6px 6px 6px 9px; border-radius: 8px;
  background: rgba(255, 255, 255, .05); border: 1px solid rgba(255, 255, 255, .07); font: 10.5px/1.4 ${MONO}; color: #d8dbe6; }
.sbbh .sbd-card .sbd-code span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sbbh .sbd-btn { flex: none; padding: 3px 9px; border-radius: 6px; border: 1px solid rgba(255, 200, 120, .3); background: rgba(255, 190, 110, .1);
  color: #ffd59a; font: 500 10.5px/16px ${FONT}; cursor: inherit; transition: background .15s; }
.sbbh .sbd-btn.is-hover { background: rgba(255, 190, 110, .2); }
.sbbh .sbd-btn.is-done { color: #b8f0c8; border-color: rgba(140, 230, 170, .3); background: rgba(140, 230, 170, .1); }
.sbbh .sbd-card ul { margin: 0; padding: 0; list-style: none; }
.sbbh .sbd-card li { position: relative; padding: 0 0 0 13px; margin: 0 0 4px; color: #d4d6de; }
.sbbh .sbd-card li::before { content: ''; position: absolute; left: 2px; top: 6px; width: 5px; height: 5px; border-radius: 50%; background: #ff8a70; box-shadow: 0 0 5px #ff6a4a; }
.sbbh .sbd-card li.is-done { color: rgba(170, 176, 190, .7); }
.sbbh .sbd-card li.is-done::before { background: rgba(200, 220, 255, .55); box-shadow: none; }
.sbbh .sbd-card li small { display: block; color: rgba(160, 166, 182, .75); font-size: 10px; }
.sbbh .sbd-card .sbd-label { margin: 2px 0 4px; font-size: 9.5px; letter-spacing: .08em; text-transform: uppercase; color: rgba(170, 176, 192, .65); }
.sbbh .sbd-hour { width: 24px; text-align: center; font-size: 9px; line-height: 24px; letter-spacing: .08em; color: rgba(225, 225, 235, .75); text-shadow: 0 0 6px #000; }
.sbbh .sbd-tip { padding: 4px 9px; border-radius: 8px; background: rgba(10, 12, 20, .78); border: 1px solid rgba(255, 255, 255, .1);
  backdrop-filter: blur(10px); font-size: 10.5px; line-height: 15px; white-space: nowrap; opacity: 0; transition: opacity .15s; }
.sbbh .sbd-tip.is-open { opacity: 1; }
.sbbh .sbd-tip b { color: #ffd59a; font-weight: 500; }
@media (prefers-reduced-motion: reduce) { .sbbh .sbd, .sbbh .sbd * { transition: none !important; } }
`;

// One constructed style sheet per document, shared by every D feature (Obsidian popouts have their own document).
const sheets = new WeakMap(); // doc -> {sheet, users}
export function useStyles(api) {
  const doc = api.doc;
  let entry = sheets.get(doc);
  if (!entry) {
    const sheet = new api.win.CSSStyleSheet();
    sheet.replaceSync(CSS);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    entry = {sheet, users: 0};
    sheets.set(doc, entry);
  }
  entry.users++;
  return () => {
    if (--entry.users > 0) return;
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(s => s !== entry.sheet);
    sheets.delete(doc);
  };
}

export function el(api, tag, className, text) {
  const node = api.doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The map's canvas sits above the feature layers, so a click never reaches our elements on its own.
// This routes pointer events (capture phase, on the map's container) to the clickable elements of one
// feature layer: they get the click, hover (class is-hover) and the map does not (no rotate, no select).
// Elements opt in with act(element, onClick, {enter, leave}). Keyboard clicks still arrive as real clicks.
export function router(api) {
  const actions = new WeakMap();
  let pressed = null, hover = null;
  const actionable = node => {
    for (let n = node; n && n !== api.layer; n = n.parentElement) if (actions.has(n)) return n;
    return null;
  };
  const at = event => {
    for (const node of api.doc.elementsFromPoint(event.clientX, event.clientY)) {
      if (node !== api.layer && api.layer.contains(node)) return node;
    }
    return null;
  };
  const setHover = node => {
    if (node === hover) return;
    if (hover) { hover.classList.remove('is-hover'); actions.get(hover)?.leave?.(); }
    hover = node;
    if (hover) { hover.classList.add('is-hover'); actions.get(hover)?.enter?.(); }
  };
  const swallow = event => { event.stopPropagation(); if (event.cancelable) event.preventDefault(); };
  api.listen(api.container, 'pointerdown', event => {
    const node = at(event);
    if (!node) { pressed = null; return; }
    swallow(event);
    pressed = actionable(node);
  }, {capture: true});
  api.listen(api.container, 'pointerup', event => {
    const node = at(event);
    if (!node && !pressed) return;
    swallow(event);
    const target = node && actionable(node);
    if (target && target === pressed) actions.get(target)?.click?.(event);
    pressed = null;
  }, {capture: true});
  for (const type of ['click', 'dblclick', 'contextmenu']) {
    api.listen(api.container, type, event => { if (event.detail !== 0 && at(event)) swallow(event); }, {capture: true});
  }
  api.listen(api.container, 'pointermove', event => {
    const node = at(event);
    setHover(node ? actionable(node) : null);
    if (node) event.stopPropagation();
  }, {capture: true});
  api.listen(api.container, 'pointerleave', () => setHover(null));
  return {
    act(node, click, {enter, leave} = {}) {
      actions.set(node, {click, enter, leave});
      node.classList.add('sbd-hit');
      // Keyboard (Enter/Space on a focused button) sends a click with detail 0.
      if (node.tagName === 'BUTTON') api.listen(node, 'click', event => { if (event.detail === 0) click(event); });
    },
    get hover() { return hover; },
    clear() { setHover(null); pressed = null; },
  };
}

// Copy text: the async Clipboard API when allowed, else a hidden textarea and execCommand.
export async function copyText(api, text) {
  try {
    await api.win.navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el(api, 'textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'sbd';
    area.style.opacity = String(0);
    api.layer.append(area);
    area.select();
    let ok = false;
    try { ok = api.doc.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

// Moves an element by transform, and only touches the DOM when something visibly changed.
export function place(node, x, y, alpha = 1) {
  const s = node._sbd ??= {x: NaN, y: NaN, a: NaN, hidden: null};
  const hide = alpha <= .01;
  if (s.hidden !== hide) { node.hidden = s.hidden = hide; }
  if (hide) return;
  const rx = Math.round(x * 2) / 2, ry = Math.round(y * 2) / 2;
  if (rx !== s.x || ry !== s.y) { node.style.transform = `translate3d(${rx}px, ${ry}px, 0)`; s.x = rx; s.y = ry; }
  const ra = Math.round(alpha * 50) / 50;
  if (ra !== s.a) { node.style.opacity = String(ra); s.a = ra; }
}

// Size of an element that place() may have hidden: shown for the measurement only (one layout, no paint).
export function measure(node) {
  const was = node.hidden;
  node.hidden = false;
  const size = {w: node.offsetWidth, h: node.offsetHeight};
  node.hidden = was;
  return size;
}

// How visible page i's star is this frame (0..1): its region's fade, on screen, not behind the hole.
export function starVisibility(f, nodes, i, margin = 0) {
  const p = f.points[i], node = nodes[i];
  if (!p || !node) return 0;
  const v = f.visibility.get(node.region) ?? 0;
  if (!v) return 0;
  if (p.x < -margin || p.y < -margin || p.x > f.width + margin || p.y > f.height + margin) return 0;
  if (f.lensed && p.depth < f.home.depth && Math.hypot(p.x - f.home.x, p.y - f.home.y) < f.shadowRadius) return 0;
  return v;
}

// Exponential approach for fades: same feel at any frame rate.
export const approach = (value, goal, dt, rate = 8) => value + (goal - value) * (1 - Math.exp(-dt * rate));
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

// Time used for gentle animation: frozen while motion is paused or reduced.
export const still = api => !api.motion || api.reducedMotion;

export const smooth = (v, a, b) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// Top-left of a w x h card hanging below-right of a screen point, flipped left/up to stay inside the map.
export function cardSpot(f, x, y, w, h) {
  let cx = x, cy = y;
  if (cx + w > f.width - 8) cx = x - w;
  if (cy + h > f.height - 8) cy = y - h - 40;
  cx = clamp(cx, 8, Math.max(8, f.width - w - 8));
  cy = clamp(cy, 8, Math.max(8, f.height - h - 8));
  return [cx, cy];
}
