// Small helpers shared by agent C's time features (big-bang, proper-time-zoom, session-flyby, ...).

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const smooth = (v, a = 0, b = 1) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const smoother = t => { t = clamp(t); return t * t * t * (t * (t * 6 - 15) + 10); };
export const mix = (a, b, t) => a + (b - a) * t;
export const DAY = 864e5;

// Deterministic 0..1 noise per integer, so particles and offsets never flicker between frames.
export function hash(n) {
  n = Math.imul(n ^ 61, 0x27d4eb2d); n ^= n >>> 15; n = Math.imul(n, 0x2c1b3c6d); n ^= n >>> 12;
  return (n >>> 0) / 4294967296;
}

// When a note happened: its session start, else its file time. 0 when unknown.
export const noteTime = node => node?.facts?.started || node?.facts?.ended || node?.modified || 0;
// Time per note for ordering: a session's start; a topic or project hub dates from its earliest linked
// session (file times of hand-written notes say when they were last saved, not when the idea was born).
export function noteTimes(nodes, neighbors) {
  const own = nodes.map(n => n?.facts?.started || 0);
  return nodes.map((node, i) => {
    if (own[i]) return own[i];
    let first = Infinity;
    for (const j of neighbors?.[i] ?? []) if (own[j] && own[j] < first) first = own[j];
    return Number.isFinite(first) ? first : noteTime(node);
  });
}
export const isSession = node => node?.facts?.type === 'session';

// Keys are only for the map: never while typing, and only when the pointer is over it or focus is inside it.
export function mapKey(api, event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false;
  const active = api.doc.activeElement;
  if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return false;
  return api.pointer !== null || api.container.contains(active);
}

// Calls fn on any user input aimed at the map (pointer, wheel, touch, key). Capture phase, so it runs
// before the map's own handlers see the event.
export function onUserInput(api, fn, {move = false} = {}) {
  const types = ['pointerdown', 'wheel', 'touchstart', 'dblclick', ...(move ? ['pointermove'] : [])];
  for (const type of types) api.listen(api.container, type, fn, {capture: true, passive: true});
  api.listen(api.doc, 'keydown', event => { if (mapKey(api, event) || api.pointer !== null) fn(event); }, {capture: true});
}

// Short date like "Nov 12".
export function shortDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}

// Feature CSS goes in as a constructed style sheet (no <style> element). One copy per document, however often a feature starts.
const SHEETS = new WeakMap();
export function addStyle(api, css) {
  const doc = api.doc;
  let seen = SHEETS.get(doc);
  if (!seen) SHEETS.set(doc, seen = new Set());
  if (seen.has(css)) return;
  seen.add(css);
  const sheet = new api.win.CSSStyleSheet();
  sheet.replaceSync(css);
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
}

// Shared caption look: quiet, glassy, like the map's own labels.
export const CAPTION_CSS = `
  font: 400 12.5px/1.5 -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; letter-spacing: -.005em;
  color: rgba(236, 238, 244, .92); text-shadow: 0 0 10px #000, 0 0 2px #000;`;
export const CHIP_CSS = `
  font: 500 11px/1 -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; letter-spacing: -.005em;
  color: rgba(236, 238, 244, .9); background: rgba(12, 16, 30, .62); border: 1px solid rgba(255, 255, 255, .09);
  border-radius: 999px; padding: 5px 10px; backdrop-filter: blur(10px); white-space: nowrap;`;

// The part of the feature layer the user can actually see, in layer px. Hosts may make the map wider than the
// window (the standalone page slides it left for the reading panel), so centred captions use this box.
// Reads layout: call it when a caption appears, not every frame.
export function visibleBox(api) {
  const r = api.layer.getBoundingClientRect(), vw = api.win.innerWidth, vh = api.win.innerHeight;
  const left = Math.max(0, -r.left), right = Math.min(r.width, vw - r.left);
  const top = Math.max(0, -r.top), bottom = Math.min(r.height, vh - r.top);
  return {left, right, top, bottom, x: (left + right) / 2, width: Math.max(0, right - left)};
}
