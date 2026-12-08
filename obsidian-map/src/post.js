// Post-processing for the map's one WebGL2 context. When any feature has a post() hook, the frame
// (sky, lens, stars) is drawn into an offscreen "scene" texture; each post hook then runs full-screen
// passes over it, and the result is blitted to the canvas. With no post hooks nothing here runs.
//
// A pass is compiled from a fragment-shader body. It always gets:
//   in vec2 vUV;  uniform sampler2D uInput;  uniform vec2 uSize (px);  uniform float uTime;  out vec4 color;
// Extra uniforms are passed by name: numbers, arrays of 2-4 numbers, Float32Array (for vec arrays), or
// {texture} objects for samplers. Textures are premultiplied RGBA; the scene is opaque.

const VERTEX = `#version 300 es
  out vec2 vUV;
  void main() {
    vec2 corner = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.);
    vUV = corner * .5 + .5; gl_Position = vec4(corner, 0., 1.);
  }`;

export function createPost(gl) {
  const hdr = !!gl.getExtension('EXT_color_buffer_float');
  const format = hdr ? gl.RGBA16F : gl.RGBA8, type = hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
  const targets = [];
  const makeTarget = (scale = 1) => {
    const texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const target = {texture, framebuffer, scale, w: 0, h: 0};
    targets.push(target);
    return target;
  };
  const resize = (target, w, h) => {
    const tw = Math.max(1, Math.round(w * target.scale)), th = Math.max(1, Math.round(h * target.scale));
    if (target.w === tw && target.h === th) return;
    target.w = tw; target.h = th;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, tw, th, 0, gl.RGBA, type, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
  };
  const scene = makeTarget();
  // Ping-pong pool for full-size passes, plus lazily made scaled targets (blur pyramids and the like).
  const pool = [makeTarget(), makeTarget()];
  const scaled = new Map();
  let width = 1, height = 1, time = 0, next = 0;

  const compile = (type2, source) => {
    const shader = gl.createShader(type2);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) + '\n' + source);
    return shader;
  };

  function createPass(body) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec2 vUV; uniform sampler2D uInput; uniform vec2 uSize; uniform float uTime; out vec4 color;
      ${body}`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const locations = new Map();
    const loc = name => { if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name)); return locations.get(name); };
    return {
      // Runs the pass over input. options.scale (default 1) renders at a fraction of the canvas size;
      // options.target reuses a specific target. Returns the output {texture, w, h}.
      run(input, uniforms = {}, options = {}) {
        let out = options.target;
        if (!out) {
          const scale = options.scale ?? 1;
          if (scale === 1) { out = pool[next]; next = 1 - next; } else {
            const key = scale + ':' + (options.slot ?? 0);
            if (!scaled.has(key)) scaled.set(key, makeTarget(scale));
            out = scaled.get(key);
          }
        }
        resize(out, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.framebuffer);
        gl.viewport(0, 0, out.w, out.h);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(null);
        gl.useProgram(program);
        let unit = 0;
        const bindTexture = (name, texture) => {
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.uniform1i(loc(name), unit++);
        };
        bindTexture('uInput', input.texture ?? input);
        gl.uniform2f(loc('uSize'), out.w, out.h);
        gl.uniform1f(loc('uTime'), time);
        for (const [name, value] of Object.entries(uniforms)) {
          const at = loc(name);
          if (at === null) continue;
          if (value && typeof value === 'object' && 'texture' in value) bindTexture(name, value.texture);
          else if (value instanceof WebGLTexture) bindTexture(name, value);
          else if (typeof value === 'number' || typeof value === 'boolean') gl.uniform1f(at, Number(value));
          else if (value instanceof Float32Array) gl.uniform4fv(at, value);
          else if (Array.isArray(value)) [null, null, gl.uniform2fv, gl.uniform3fv, gl.uniform4fv][value.length]?.call(gl, at, value);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.activeTexture(gl.TEXTURE0);
        return out;
      },
      dispose() { gl.deleteProgram(program); },
    };
  }

  return {
    hdr,
    createPass,
    // Start a frame: returns the scene framebuffer everything should draw into.
    begin(w, h, t) {
      width = w; height = h; time = t;
      resize(scene, w, h);
      return scene.framebuffer;
    },
    get scene() { return scene; },
    get size() { return [width, height]; },
    dispose() {
      for (const t of targets) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.framebuffer); }
    },
  };
}
