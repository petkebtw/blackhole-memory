// Small helpers shared by the Gravity features (open-infall, spaghettification, decision-wells, ghost-links,
// lagrange-bridges, named-constellations, tidal-locking, recentre-gravity, stand-on-star).

// Smoothstep-style easing on 0..1 (quintic: no visible kink at either end).
export const ease = t => { t = Math.min(1, Math.max(0, t)); return t * t * t * (t * (t * 6 - 15) + 10); };

// Frame-rate independent approach of value toward target (rate per second).
export const approach = (value, target, dt, rate) => value + (target - value) * (1 - Math.exp(-dt * rate));

// Stable hash of an integer to 0..1, for per-item phases that do not change between runs.
export function hash01(n) {
  n = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); n ^= n >>> 13; n = Math.imul(n, 0xc2b2ae35); n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

// A keyboard shortcut is ours only when the map is the thing in use: the pointer is over it or focus is inside it,
// nothing editable has focus, and no modifier is held (so browser and Obsidian shortcuts keep working).
export function mapKey(api, event) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return false;
  const active = api.doc.activeElement;
  if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return false;
  return api.pointer !== null || api.container.contains(active);
}

// Content words of a bullet, for loose matching between notes.
const STOP = new Set(('the a an and or of to in on for with is are be was were it its this that these those as at by from not no but if ' +
  'into then than so use used using add added fix fixed still should could would can will may might need needs make made via per ' +
  'when what which who how why also only just more most some any all each one two new old get set run now yet there their they we ' +
  'our you your has have had does did done do out up down over under about after before again same other such very').split(' '));
export function contentWords(text) {
  const out = new Set();
  for (const w of String(text).toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []) if (!STOP.has(w)) out.add(w);
  return out;
}

// The map turns in its own plane (about z). Offsets kept in the unturned frame are turned with it.
export function turnZ(v, angle, out = [0, 0, 0]) {
  const c = Math.cos(angle), s = Math.sin(angle), x = v[0], y = v[1];
  out[0] = x * c - y * s; out[1] = x * s + y * c; out[2] = v[2];
  return out;
}

// One shared stylesheet per document for the DOM labels these features place on the map.
export function labelStyle(api, id, css) {
  const doc = api.doc;
  if (doc.getElementById(id)) return () => {};
  const style = doc.createElement('style');
  style.id = id;
  style.textContent = css;
  doc.head.append(style);
  return () => style.remove();
}
