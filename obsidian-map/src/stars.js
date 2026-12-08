// GPU layer for everything small that moves: stars, idea points, links, spokes, light beads, comets and
// diffraction spikes. All of it is one instanced draw call per frame. The 2D canvas used to rasterise these
// (thousands of arcs and glow sprites) on the CPU side of the GPU process, which capped the map near 55 fps
// in Electron/Obsidian; on the GPU the whole layer costs well under a millisecond.
//
// Shapes are described in CSS pixels, then drawn as screen-space quads with analytic antialiasing:
//   line(x0, y0, x1, y1, width, r, g, b, a0, a1, flags)   capsule, alpha fades from a0 to a1 along it
//   disc(x, y, radius, r, g, b, a, flags)                  crisp round core
//   glow(x, y, radius, r, g, b, a, flags)                  soft point-spread halo (replaces glow sprites)
//   star(x, y, radius, r, g, b, a, flags)                  core, bloom and halo in one quad
// flags: MASKED hides the shape inside the black hole's shadow; OVER blends normally instead of adding light.

export const MASKED = 1, OVER = 2;
const LINE = 0, DISC = 1, GLOW = 2, STAR = 3;
const STRIDE = 12; // floats per shape: p0.xy p1.xy | size kind a0 a1 | r g b flags

const VERTEX = `#version 300 es
  layout(location=0) in vec4 aEnds;
  layout(location=1) in vec4 aShape;
  layout(location=2) in vec4 aColor;
  uniform vec2 uSize;
  out vec2 vLocal; out vec2 vScreen; out float vLength;
  flat out vec4 vShape; flat out vec4 vColor;
  void main() {
    int corner = gl_VertexID;
    vec2 q = vec2((corner & 1) == 0 ? -1. : 1., corner < 2 ? -1. : 1.);
    vec2 p0 = aEnds.xy, p1 = aEnds.zw;
    float size = aShape.x, kind = aShape.y;
    vec2 pos;
    if (kind < .5) {
      // Line: a capsule around the segment, padded for its round caps and a pixel of antialiasing.
      vec2 d = p1 - p0; float len = length(d);
      vec2 dir = len > 1e-4 ? d / len : vec2(1., 0.), nrm = vec2(-dir.y, dir.x);
      float pad = max(size, 1.) * .5 + 1.;
      float along = q.x < 0. ? -pad : len + pad;
      pos = p0 + dir * along + nrm * q.y * pad;
      vLocal = vec2(along, q.y * pad); vLength = len;
    } else {
      // Points: a square big enough for the halo (stars and glows reach far past their core).
      float reach = kind < 1.5 ? size + 1. : size;
      vLocal = q * reach; pos = p0 + vLocal; vLength = 0.;
    }
    vScreen = pos;
    vShape = aShape; vColor = aColor;
    gl_Position = vec4(pos / uSize * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  }`;

const FRAGMENT = `#version 300 es
  precision highp float;
  in vec2 vLocal; in vec2 vScreen; in float vLength;
  flat in vec4 vShape; flat in vec4 vColor;
  uniform vec3 uMask; // shadow centre (x, y) and radius in CSS pixels; radius 0 = no shadow
  uniform float uPixel; // one device pixel in CSS pixels
  out vec4 color;
  void main() {
    float size = vShape.x, kind = vShape.y, flags = vColor.w;
    float a;
    if (kind < .5) {
      float along = clamp(vLocal.x, 0., vLength);
      float d = length(vec2(vLocal.x - along, vLocal.y));
      // Hairlines stay one pixel wide and fade instead, the way canvas strokes thinner than a pixel do.
      float w = max(size, uPixel);
      a = clamp((w * .5 - d) / uPixel + .5, 0., 1.) * min(1., size / uPixel);
      // Fade along the segment itself (not the padded quad), so split links meet without a seam.
      a *= mix(vShape.z, vShape.w, clamp(vLocal.x / max(vLength, 1e-4), 0., 1.));
    } else {
      float r = length(vLocal);
      if (kind < 1.5) {
        a = clamp((size - r) / uPixel + .5, 0., 1.) * vShape.z;
      } else if (kind < 2.5) {
        // Point-spread halo: bright centre, long soft skirt that reaches zero at the quad edge.
        float s = r / size;
        a = (exp(-s * s * 9.) * .55 + exp(-s * 4.2) * .3) * (1. - smoothstep(.7, 1., s)) * vShape.z;
      } else {
        // Star: crisp core, tight bloom, wide faint halo. size is the quad reach; the core is 1/6 of it.
        float core = size / 6.;
        float s = r / size;
        float disc = clamp((core - r) / uPixel + .5, 0., 1.);
        float bloom = exp(-pow(r / (core * 1.9), 2.)) * .55;
        float halo = exp(-s * 5.5) * .32 * (1. - smoothstep(.75, 1., s));
        a = min(1.2, disc + bloom + halo) * vShape.z;
      }
    }
    if (mod(flags, 2.) >= 1. && uMask.z > 0.) a *= smoothstep(uMask.z - 1., uMask.z + 1., distance(vScreen, uMask.xy));
    if (a <= .002) discard;
    // Premultiplied output. Additive shapes leave alpha at 0, so they add light without darkening.
    color = vec4(vColor.rgb * a, flags >= 2. ? min(a, 1.) : 0.);
  }`;

const BLIT_VERTEX = `#version 300 es
  out vec2 vUV;
  void main() {
    vec2 corner = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.);
    vUV = corner * .5 + .5; gl_Position = vec4(corner, 0., 1.);
  }`;
const BLIT_FRAGMENT = `#version 300 es
  precision mediump float;
  in vec2 vUV; uniform sampler2D uImage; out vec4 color;
  void main() { color = texture(uImage, vUV); }`;

// gl: the map's one shared WebGL2 context. Everything (sky, lens, stars) renders into it, because on some
// drivers (NVIDIA under Electron) switching between several WebGL contexts costs more than the drawing.
export function createStarRenderer(gl) {
  const canvas = gl.canvas;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const link = (vertex, fragment) => {
    const id = gl.createProgram();
    gl.attachShader(id, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(id, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id));
    return id;
  };
  const program = link(VERTEX, FRAGMENT);
  const blitProgram = link(BLIT_VERTEX, BLIT_FRAGMENT);
  const uImage = gl.getUniformLocation(blitProgram, 'uImage');
  const uSize = gl.getUniformLocation(program, 'uSize');
  const uMask = gl.getUniformLocation(program, 'uMask');
  const uPixel = gl.getUniformLocation(program, 'uPixel');

  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE * 4, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null); // the context is shared: leave nothing bound

  let data = new Float32Array(STRIDE * 4096), count = 0, capacity = 0;
  let width = 1, height = 1, dpr = 1, mask = [0, 0, 0];
  let output = null; // framebuffer everything draws into: null = the canvas, or the post-processing scene
  const push = (x0, y0, x1, y1, size, kind, a0, a1, r, g, b, flags) => {
    if (a0 <= .002 && a1 <= .002) return;
    if ((count + 1) * STRIDE > data.length) {
      const grown = new Float32Array(data.length * 2);
      grown.set(data);
      data = grown;
    }
    const o = count++ * STRIDE;
    data[o] = x0; data[o + 1] = y0; data[o + 2] = x1; data[o + 3] = y1;
    data[o + 4] = size; data[o + 5] = kind; data[o + 6] = a0; data[o + 7] = a1;
    data[o + 8] = r; data[o + 9] = g; data[o + 10] = b; data[o + 11] = flags;
  };

  return {
    gl,
    canvas,
    // Start a frame: sizes the canvas and empties the shape queue.
    begin(cssWidth, cssHeight, pixelRatio) {
      width = Math.max(1, cssWidth); height = Math.max(1, cssHeight); dpr = pixelRatio;
      mask = [0, 0, 0];
      const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      count = 0;
    },
    // Where clear/blit/flush draw: null for the canvas, or a framebuffer of the canvas's size.
    setOutput(framebuffer) { output = framebuffer; },
    // The black hole's shadow (CSS px circle, or null): MASKED shapes are hidden inside it.
    shadow(circle) { mask = circle ? [circle.x, circle.y, circle.r] : [0, 0, 0]; },
    // Stretch a texture over the whole canvas; blend: premultiplied alpha over what is already there.
    blit(texture, blend) {
      if (!texture || gl.isContextLost()) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, output);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindVertexArray(null);
      if (blend) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
      gl.useProgram(blitProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uImage, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    clear() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, output);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    line(x0, y0, x1, y1, lineWidth, r, g, b, a0, a1 = a0, flags = 0) { push(x0, y0, x1, y1, lineWidth, LINE, a0, a1, r, g, b, flags); },
    disc(x, y, radius, r, g, b, a, flags = 0) { push(x, y, x, y, radius, DISC, a, a, r, g, b, flags); },
    glow(x, y, radius, r, g, b, a, flags = 0) { push(x, y, x, y, radius, GLOW, a, a, r, g, b, flags); },
    star(x, y, radius, r, g, b, a, flags = 0) { push(x, y, x, y, radius, STAR, a, a, r, g, b, flags); },
    // Draw every queued shape over the canvas in one instanced call.
    flush() {
      if (gl.isContextLost() || !count) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, output);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);
      gl.uniform2f(uSize, width, height);
      gl.uniform3f(uMask, mask[0], mask[1], mask[2]);
      gl.uniform1f(uPixel, 1 / dpr);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const bytes = count * STRIDE;
      if (bytes > capacity) { capacity = data.length; gl.bufferData(gl.ARRAY_BUFFER, capacity * 4, gl.DYNAMIC_DRAW); }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, bytes);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.bindVertexArray(null);
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      gl.deleteProgram(blitProgram);
    },
  };
}
