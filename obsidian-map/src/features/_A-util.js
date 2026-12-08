// Small helpers shared by agent A's features (kerr-spin, accretion-flares, jets, wormholes, gw-ripples, supernova).

export const DAY = 864e5;
export const clamp01 = x => Math.max(0, Math.min(1, x));
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Session notes with a start time, oldest first: [{i, facts}].
export function sessionsOf(nodes) {
  const out = [];
  (nodes ?? []).forEach((node, i) => { const f = node?.facts; if (f?.type === 'session' && f.started) out.push({i, facts: f}); });
  return out.sort((a, b) => a.facts.started - b.facts.started);
}

// "Now" for activity windows: the real clock, unless the vault has nothing that recent (an old export),
// then the newest session, so the features still show the vault's own last week instead of nothing.
export function activityNow(sessions, windowMs) {
  const now = Date.now(), newest = sessions.at(-1)?.facts.started ?? 0;
  return newest && newest < now - windowMs ? newest : now;
}

// A DOM element for a feature layer: absolutely placed at 0,0 and moved by transform only.
export function floating(api, className, css) {
  const el = api.doc.createElement('div');
  el.className = className;
  el.style.cssText = 'position:absolute;left:0;top:0;will-change:transform,opacity;opacity:0;pointer-events:none;' + (css ?? '');
  api.layer.append(el);
  return el;
}

// Moves an element by transform and sets its opacity, touching the style only when something changed.
export function place(el, x, y, alpha, extra = '') {
  const t = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)${extra}`;
  if (el._t !== t) el.style.transform = el._t = t;
  const o = alpha.toFixed(2);
  if (el._o !== o) el.style.opacity = el._o = o;
}

export const LABEL_CSS = 'font:500 10.5px/1.35 -apple-system,BlinkMacSystemFont,"Inter","Helvetica Neue",sans-serif;' +
  'letter-spacing:.02em;color:rgba(226,230,240,.86);text-shadow:0 0 8px #000,0 0 2px #000;white-space:nowrap;';
