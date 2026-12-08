// Colour themes: one full-screen grade pass (gradient map + saturation + tone + scanlines) and per-star styling.
// Not in FEATURES: index.js adds exactly one theme feature through pickFeatures(disabled, only, theme).
// Theme "default" is the unmodified black hole, so it adds nothing.

const GRADE = `
  uniform vec3 uShadow, uMid, uHigh, uFloor;
  uniform float uMix, uSat, uTone, uScan, uContrast;
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  void main() {
    vec3 c = texture(uInput, vUV).rgb;
    float l = luma(c);
    c = mix(vec3(l), c, uSat);
    // Gradient map on a soft 0..1 brightness, so HDR highlights still land on the high colour.
    float t = 1. - exp(-l * 1.6);
    vec3 g = mix(mix(uShadow, uMid, smoothstep(0., .5, t)), uHigh, smoothstep(.4, 1., t));
    c = mix(c, g, uMix);
    // Optional flat tone: no bloom past 1, like a 2D graph view.
    c = mix(c, 1. - exp(-c * 1.3), uTone);
    c = (c - .5) * uContrast + .5;
    c = max(c, uFloor);
    c *= 1. - uScan * (.5 + .5 * sin(gl_FragCoord.y * 3.14159));
    color = vec4(max(c, 0.), 1.);
  }`;

const BASE = {mix: 0, sat: 1, tone: 0, scan: 0, contrast: 1, floor: [0, 0, 0], shadow: [0, 0, 0], mid: [.5, .5, .5], high: [1, 1, 1],
  star: {glow: 1, spikes: 1, size: 1, tint: null}, link: 1};

export const THEMES = {
  default: {name: 'Black hole (default)'},
  graphify: {name: 'Graph view', desc: 'Flat dark grey, solid coloured nodes, thin grey links, no bloom.',
    sat: 1.35, tone: .85, contrast: 1.08, floor: [.105, .105, .115], star: {glow: .25, spikes: 0, size: 1.1}, link: .7},
  blueprint: {name: 'Blueprint', desc: 'White ink on drafting blue.',
    mix: 1, shadow: [.03, .13, .36], mid: [.16, .4, .82], high: [1, 1, 1], tone: .4, star: {glow: .5, spikes: 0}},
  terminal: {name: 'Terminal', desc: 'Green phosphor with scanlines.',
    mix: 1, shadow: [0, .018, 0], mid: [0, .5, .12], high: [.72, 1, .74], scan: .22, star: {glow: .7, spikes: .5}},
  synthwave: {name: 'Synthwave', desc: 'Violet shadows, hot pink mids, cyan highlights.',
    mix: .92, shadow: [.04, 0, .14], mid: [.92, .1, .55], high: [.25, .92, 1], contrast: 1.1, star: {glow: 1.3}},
  ember: {name: 'Ember', desc: 'Crushed blacks, red to amber glow.',
    mix: .9, shadow: [.02, 0, 0], mid: [.78, .16, .02], high: [1, .86, .52], star: {glow: 1.2}},
  aurora: {name: 'Aurora', desc: 'Deep teal sky, green and violet light.',
    mix: .85, shadow: [0, .03, .06], mid: [.08, .8, .58], high: [.78, .56, 1], star: {glow: 1.1}},
  nebula: {name: 'Nebula', desc: 'Keeps your colours, adds a magenta and cyan split tone.',
    mix: .5, shadow: [.06, 0, .13], mid: [.72, .2, .72], high: [.6, .92, 1], sat: 1.15},
  noir: {name: 'Noir', desc: 'High-contrast black and white.',
    mix: 1, shadow: [0, 0, 0], mid: [.42, .42, .42], high: [1, 1, 1], contrast: 1.18, star: {glow: .8}},
};

export const THEME_IDS = Object.keys(THEMES);

export function themeFeature(id) {
  const t = THEMES[id];
  if (!t || id === 'default') return null;
  const p = {...BASE, ...t, star: {...BASE.star, ...t.star}};
  return {
    id: 'theme', name: `Theme: ${t.name}`, group: 'Look', description: t.desc ?? t.name,
    setup(api) {
      let pass = api.createPass(GRADE);
      api.on('context-restored', () => { pass = api.createPass(GRADE); });
      return {
        star(i, s) {
          s.glow *= p.star.glow; s.spikes *= p.star.spikes; s.size *= p.star.size;
        },
        link(a, b, s) { s.alpha *= p.link; },
        post(f) {
          if (!pass) return f.input;
          return pass.run(f.input, {uShadow: p.shadow, uMid: p.mid, uHigh: p.high, uFloor: p.floor, uMix: p.mix, uSat: p.sat,
            uTone: p.tone, uScan: p.scan, uContrast: p.contrast});
        },
        dispose() { pass?.dispose(); pass = null; },
      };
    },
  };
}
