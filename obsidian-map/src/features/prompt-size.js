// Stellar radius from prompts: a session's star is sized by how many prompts it took. Long back-and-forth
// sessions swell into warm giants, one-prompt fixes shrink to cool dwarfs. Notes that are not sessions keep
// their normal size. Hovering a session shows its prompt count under the star.
import { addStyle, isSession, CHIP_CSS } from './_c-util.js';

export default {
  id: 'prompt-size',
  name: 'Stellar radius from prompts',
  group: 'Time',
  description: 'Star size follows how many prompts a session took: long sessions become warm giants, quick fixes small cool dwarfs.',
  setup(api) {
    let scale = new Float32Array(0), heat = new Float32Array(0);
    // Size is relative to the vault's median session, on a log scale (prompt counts are heavy-tailed).
    function plan() {
      const prompts = api.nodes.map(n => (isSession(n) ? n.facts.prompts : 0));
      const sorted = prompts.filter(p => p > 0).sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? 1, top = sorted.at(-1) ?? 1;
      const reach = Math.max(.5, Math.log((1 + top) / (1 + median)));
      const k = Math.log(1.95) / reach;
      scale = Float32Array.from(prompts, p => (p > 0 ? Math.exp(k * Math.log((1 + p) / (1 + median))) : 0));
      heat = Float32Array.from(scale, s => (s ? Math.max(-1, Math.min(1, Math.log(s) / Math.log(1.95))) : 0));
    }
    plan();
    api.on('update', plan);

    addStyle(api, `.c-prompts { position: absolute; left: 0; top: 0; ${CHIP_CSS} padding: 3px 8px; font-size: 10.5px;
      opacity: 0; transition: opacity .2s; will-change: transform; }`);
    const chip = api.doc.createElement('div');
    chip.className = 'c-prompts';
    api.layer.append(chip);
    let shown = null;

    return {
      star(i, s) {
        const k = scale[i];
        if (!k) return;
        s.size *= k;
        s.glow *= .7 + .3 * k;
        // Giants run warm (red-giant orange), dwarfs a little blue-white.
        const h = heat[i], [r, g, b] = s.tint;
        s.tint = h > 0 ? [r, g * (1 - .1 * h), b * (1 - .3 * h)] : [r * (1 + .12 * h), g * (1 + .03 * h), b];
      },
      overlay(f) {
        const i = f.hovered;
        const want = i !== null && scale[i] ? i : null;
        if (want !== shown) {
          shown = want;
          if (want !== null) {
            const p = api.nodes[want].facts.prompts;
            chip.textContent = `${p} prompt${p === 1 ? '' : 's'}${heat[want] > .6 ? ' · giant' : heat[want] < -.45 ? ' · dwarf' : ''}`;
          }
          chip.style.opacity = want === null ? '0' : '1';
        }
        if (shown === null) return;
        const p = f.points[shown];
        if (p) chip.style.transform = `translate3d(${p.x.toFixed(1)}px, ${(p.y + p.radius + 10).toFixed(1)}px, 0) translateX(-50%)`;
      },
    };
  },
};
