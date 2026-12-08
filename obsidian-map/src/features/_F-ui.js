// Small DOM helpers shared by agent F's features: one <style> per document per feature (ref-counted, so two maps
// in one window share it and the last one to close removes it), and glass-card styling that matches the host tooltip.

const styles = new WeakMap(); // document -> Map(key -> {el, count})

// Adds css to the document once; returns a function that removes it when the last user is gone.
export function useStyle(doc, key, css) {
  if (!styles.has(doc)) styles.set(doc, new Map());
  const map = styles.get(doc);
  let entry = map.get(key);
  if (!entry) {
    const el = doc.createElement('style');
    el.dataset.sbbhFeature = key;
    el.textContent = css;
    doc.head.append(el);
    entry = {el, count: 0};
    map.set(key, entry);
  }
  entry.count++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--entry.count === 0) { entry.el.remove(); map.delete(key); }
  };
}

// The host tooltip's look: near-black glass, hairline border, soft 10px corners.
export const GLASS = 'background: rgba(14, 14, 17, .86); border: 1px solid rgba(255, 255, 255, .11); border-radius: 10px; ' +
  'backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); box-shadow: 0 10px 30px rgba(0, 0, 0, .35); color: #ededed;';
export const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif';
export const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

// True when a key press belongs to a text field (or the Obsidian editor), so map shortcuts must stay out of it.
export function typing(event) {
  const t = event.target;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? ''));
}

// The part of the map container that is on screen, in container px. The standalone page's stage is wider than the
// window (it slides when the reading panel opens), so corner controls must be placed inside this box, not the container.
export function visibleArea(api) {
  const r = api.container.getBoundingClientRect(), w = api.win.innerWidth, h = api.win.innerHeight;
  return {left: Math.max(0, -r.left), top: Math.max(0, -r.top), right: Math.min(r.width, w - r.left), bottom: Math.min(r.height, h - r.top)};
}

// Moves el (positioned at left:0; top:0) by transform only, and only when the spot changes.
export function placeAt(el, x, y) {
  const key = `${Math.round(x)},${Math.round(y)}`;
  if (el.dataset.at === key) return;
  el.dataset.at = key;
  el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}
