// A small tileable blue-noise texture for dithering (used by zero-banding, focus-pull).
//
// Blue noise has no low-frequency clumps, so dither made from it reads as an even, fine grain instead of
// the blotchy patterns white noise leaves. It is built once with a simplified void-and-cluster pass: every
// pixel is ranked by repeatedly picking the emptiest spot (lowest Gaussian "energy" from the pixels already
// placed, wrapping at the edges). 64x64 takes ~20 ms once; the result is cached per module.

const SIZE = 64;
let cached = null;

export function blueNoise() {
  if (cached) return cached;
  const n = SIZE * SIZE, energy = new Float32Array(n), rank = new Uint8Array(n), taken = new Uint8Array(n);
  // Gaussian kernel (sigma 1.9) cut off at radius 6: far pixels add almost nothing.
  const R = 6, kernel = [];
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) kernel.push(dx, dy, Math.exp(-(dx * dx + dy * dy) / (2 * 1.9 * 1.9)));
  // A tiny fixed jitter breaks ties without Math.random, so every build looks the same.
  let seed = 12345;
  for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) >>> 0; energy[i] = (seed / 4294967296) * 1e-4; }
  for (let order = 0; order < n; order++) {
    let best = -1, low = Infinity;
    for (let i = 0; i < n; i++) if (!taken[i] && energy[i] < low) { low = energy[i]; best = i; }
    taken[best] = 1;
    rank[best] = Math.floor(order * 256 / n);
    const bx = best % SIZE, by = (best / SIZE) | 0;
    for (let k = 0; k < kernel.length; k += 3) {
      const x = (bx + kernel[k] + SIZE) % SIZE, y = (by + kernel[k + 1] + SIZE) % SIZE;
      energy[y * SIZE + x] += kernel[k + 2];
    }
  }
  cached = {size: SIZE, data: rank};
  return cached;
}

// Uploads the noise as an R8 texture that repeats. The context is shared: leave the binding as it was.
export function blueNoiseTexture(gl) {
  const {size, data} = blueNoise();
  const texture = gl.createTexture();
  const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, data);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.REPEAT]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.bindTexture(gl.TEXTURE_2D, previous);
  return texture;
}

// GLSL: triangular-distributed dither in [-1, 1] from the blue-noise tile, shifted every frame by an R2
// sequence step so the pattern never sits still while the map moves (and stays put when time stops).
export const DITHER_GLSL = `
  uniform sampler2D uNoise;
  float ditherTPDF(vec2 frag, float t) {
    float frame = floor(t * 60.);
    vec2 offset = fract(vec2(.7548776662, .5698402910) * frame) * 64.;
    float u = texelFetch(uNoise, ivec2(mod(frag + offset, 64.)), 0).r * 2. - 1.;
    return sign(u) * (1. - sqrt(1. - abs(u)));
  }`;
