// Focus pull: depth of field locks on the hovered/selected star; the rest softens into hexagonal bokeh.
//
// The map has no depth buffer, but it knows every star's depth. Each frame the stars and ideas are splatted
// as small discs into a quarter-size depth map (MAX blending keeps the nearest one where they overlap);
// everything else (sky, lens, links) takes the black hole's depth. That gives a circle of confusion (CoC)
// per pixel. The blur is a scatter-as-gather over a 61-tap hexagonal lattice at half size: a sample adds to
// this pixel only if its own blur disc reaches it, so sharp stars never smear and blurred stars spread
// into real six-sided bokeh (bright samples weigh more, the outer ring a little more again, as in a real
// lens). A small fill pass closes the gaps between lattice taps, and the full-size pass blends sharp and
// blurred by the CoC that reached each pixel.
//
// The focus racks smoothly to its target (selected star first, else a star hovered for a moment), and the
// whole effect fades out when nothing is in focus; with nothing in focus it costs nothing.
// Cost while active: 1 small splat draw + 3 half-size passes + 1 full-size pass.

const SPLAT_VERTEX = `#version 300 es
  layout(location=0) in vec4 aEnds;  // x0, y0, x1, y1 (CSS px); a point has both ends equal
  layout(location=1) in vec4 aDepth; // depth at each end (encoded), radius (CSS px)
  uniform vec2 uSize;
  out vec2 vLocal; out float vLength; flat out vec3 vShape;
  void main() {
    vec2 q = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.);
    vec2 d = aEnds.zw - aEnds.xy; float len = length(d);
    vec2 dir = len > 1e-4 ? d / len : vec2(1., 0.), nrm = vec2(-dir.y, dir.x);
    float r = aDepth.z, along = q.x < 0. ? -r : len + r;
    vLocal = vec2(along, q.y * r); vLength = len; vShape = aDepth.xyz;
    vec2 pos = aEnds.xy + dir * along + nrm * q.y * r;
    gl_Position = vec4(pos / uSize * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  }`;
// A capsule whose depth runs from one end to the other, so a link is in focus exactly where it meets its star.
const SPLAT_FRAGMENT = `#version 300 es
  precision highp float;
  in vec2 vLocal; in float vLength; flat in vec3 vShape; out vec4 color;
  void main() {
    float along = clamp(vLocal.x, 0., vLength);
    if (length(vec2(vLocal.x - along, vLocal.y)) > vShape.z) discard;
    color = vec4(mix(vShape.x, vShape.y, vLength > 0. ? along / vLength : 0.), 0., 0., 1.);
  }`;

// Depth is stored as depth + OFFSET so that 0 (the clear colour) means "no star here".
const OFFSET = 8;

// Half size: colour (4-tap average of the full frame) and CoC (0..1 of uMaxCoc) in alpha.
const PREPARE = `
  uniform sampler2D uDepth;
  uniform float uFocus, uBack, uSharp, uRange;
  void main() {
    vec2 t = .5 / vec2(textureSize(uInput, 0));
    vec3 c = (texture(uInput, vUV + vec2(-t.x, -t.y)).rgb + texture(uInput, vUV + vec2(t.x, -t.y)).rgb +
              texture(uInput, vUV + vec2(-t.x, t.y)).rgb + texture(uInput, vUV + vec2(t.x, t.y)).rgb) * .25;
    // CoC from a 3x3 neighbourhood of the depth map: blur edges fade in over a few pixels, never a hard line.
    vec2 q = 1.5 / vec2(textureSize(uDepth, 0));
    float coc = 0.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      float stored = texture(uDepth, vUV + vec2(x, y) * q).r;
      float depth = stored > .5 ? stored - ${OFFSET}. : uBack;
      coc += clamp((abs(depth - uFocus) - uSharp) / uRange, 0., 1.);
    }
    coc /= 9.;
    color = vec4(c, coc);
  }`;

// 61 taps: hexagonal rings 0..4, flat-topped.
const HEX = (() => {
  const taps = [[0, 0, 0]];
  const corners = [0, 1, 2, 3, 4, 5].map(k => [Math.cos(k * Math.PI / 3), Math.sin(k * Math.PI / 3)]);
  for (let ring = 1; ring <= 4; ring++) for (let side = 0; side < 6; side++) {
    const [ax, ay] = corners[side], [bx, by] = corners[(side + 1) % 6];
    for (let s = 0; s < ring; s++) {
      const u = s / ring;
      taps.push([(ax + (bx - ax) * u) * ring / 4, (ay + (by - ay) * u) * ring / 4, ring]);
    }
  }
  return taps;
})();
const GATHER = `
  uniform float uMaxCoc; // half-size px
  uniform float uBokeh;
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  // Distance in a flat-topped hexagon's own metric: equal on its edge, so blur discs become hexagons.
  float hexNorm(vec2 o) { o = abs(o); return max(o.y * 1.1547005, o.x + o.y * .5773503); }
  void main() {
    vec2 px = 1. / vec2(textureSize(uInput, 0));
    vec4 centre = texture(uInput, vUV);
    vec3 sum = vec3(0.); float total = 0., reach = 0.;
    ${HEX.map(([x, y, ring]) => `{
      vec2 o = vec2(${x.toFixed(4)}, ${y.toFixed(4)}) * uMaxCoc;
      vec4 s = texture(uInput, vUV + o * px);
      float r = s.a * uMaxCoc, d = hexNorm(o);
      // The sample's own blur disc must reach this pixel (the centre always counts).
      float cover = ${ring === 0 ? '1.' : 'clamp(r - d + 1., 0., 1.)'};
      // Energy spreads over the disc's area; bright samples weigh more so highlights become bokeh.
      float w = cover / max(1., r * r * .12) * (1. + uBokeh * luma(s.rgb) * luma(s.rgb))${ring === 4 ? ' * 1.3' : ''};
      sum += s.rgb * w; total += w; reach += s.a * w;
    }`).join('')}
    color = vec4(sum / total, reach / total);
  }`;

// Close the gaps between lattice taps with a tight hexagon of 7 samples.
const FILL = `
  uniform float uSpacing;
  void main() {
    vec2 px = 1. / vec2(textureSize(uInput, 0));
    vec4 c = texture(uInput, vUV) * 2.;
    for (int k = 0; k < 6; k++) {
      float a = float(k) * 1.0471976;
      c += texture(uInput, vUV + vec2(cos(a), sin(a)) * uSpacing * px);
    }
    color = c / 8.;
  }`;

const COMPOSITE = `
  uniform sampler2D uBlur;
  uniform float uMaxCocFull, uAmount;
  float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main() {
    vec3 sharp = texture(uInput, vUV).rgb;
    vec4 blur = texture(uBlur, vUV);
    float k = smoothstep(.4, 2.6, blur.a * uMaxCocFull) * uAmount;
    vec3 c = mix(sharp, blur.rgb, k);
    // Blurred areas are smooth enough to band on an 8-bit screen; a little dither keeps them clean.
    c += (hash(gl_FragCoord.xy + fract(uTime) * 517.) - .5) / 255. * k;
    color = vec4(c, 1.);
  }`;

export default {
  id: 'focus-pull',
  name: 'Focus pull',
  group: 'Light',
  description: 'Depth of field locks on the selected or hovered star, and the rest of the map softens into hexagonal bokeh.',
  setup(api) {
    const gl = api.gl;
    let gpu = null;
    let instances = new Float32Array(8 * 4096);
    function build() {
      gpu = null;
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) return;
      const prepare = api.createPass(PREPARE), gather = api.createPass(GATHER), fill = api.createPass(FILL), composite = api.createPass(COMPOSITE);
      if (!prepare || !gather || !fill || !composite) return;
      const shader = (type, source) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        return s;
      };
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, SPLAT_VERTEX));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, SPLAT_FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      const vao = gl.createVertexArray(), buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const k of [0, 1]) {
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 32, k * 16);
        gl.vertexAttribDivisor(k, 1);
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null); // shared context: leave nothing bound
      const texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
      gpu = {prepare, gather, fill, composite, program, vao, buffer, texture, framebuffer, uSize: gl.getUniformLocation(program, 'uSize'),
        w: 0, h: 0, capacity: 0};
    }
    function release() {
      if (!gpu) return;
      for (const pass of [gpu.prepare, gpu.gather, gpu.fill, gpu.composite]) pass.dispose();
      gl.deleteProgram(gpu.program); gl.deleteVertexArray(gpu.vao); gl.deleteBuffer(gpu.buffer);
      gl.deleteTexture(gpu.texture); gl.deleteFramebuffer(gpu.framebuffer);
      gpu = null;
    }
    build();
    api.on('context-restored', build);

    // Focus state: which star, how far the rack has got, how strong the effect is.
    let target = null, focus = 0, amount = 0, hoverSince = 0, hoverStar = null, lastTarget = null, racking = false;
    api.on('hover', i => { hoverStar = i; hoverSince = performance.now(); });

    // Splat every visible star and idea into the quarter-size depth map.
    function splat(f) {
      const w = Math.max(1, Math.ceil(gl.drawingBufferWidth / 4)), h = Math.max(1, Math.ceil(gl.drawingBufferHeight / 4));
      if (gpu.w !== w || gpu.h !== h) {
        gpu.w = w; gpu.h = h;
        gl.bindTexture(gl.TEXTURE_2D, gpu.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w, h, 0, gl.RED, gl.HALF_FLOAT, null);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.texture, 0);
      }
      const nodes = api.nodes;
      const needed = (f.points.length + f.ideaPoints.length * 2 + api.edges.length) * 8;
      if (instances.length < needed) instances = new Float32Array(needed * 2);
      let n = 0;
      const push = (x0, y0, x1, y1, d0, d1, r) => {
        instances[n++] = x0; instances[n++] = y0; instances[n++] = x1; instances[n++] = y1;
        instances[n++] = d0 + OFFSET; instances[n++] = d1 + OFFSET; instances[n++] = r; instances[n++] = 0;
      };
      const shown = i => f.visibility.get(nodes[i].region) > 0;
      // Links and idea spokes first: where they cross a star, MAX keeps the nearer depth anyway.
      for (const [a, b] of api.edges) {
        if (!shown(a) || !shown(b)) continue;
        const pa = f.points[a], pb = f.points[b];
        push(pa.x, pa.y, pb.x, pb.y, pa.depth, pb.depth, 2.5);
      }
      for (const q of f.ideaPoints) {
        if (!shown(q.i)) continue;
        const p = f.points[q.i];
        push(p.x, p.y, q.x, q.y, p.depth, q.depth, 2);
        push(q.x, q.y, q.x, q.y, q.depth, q.depth, 4);
      }
      // Stars cover their glow; the selected/hovered star and hubs also their diffraction spikes (thin, so the
      // links that leave the star keep their own depth).
      for (const p of f.points) {
        if (!shown(p.i)) continue;
        const node = nodes[p.i], active = p.i === f.selected || p.i === f.hovered;
        const spikes = active ? 6 : node.category === 'Topic' || node.category === 'Project' ? 3.5 : 0;
        push(p.x, p.y, p.x, p.y, p.depth, p.depth, Math.max(7, p.radius * (active ? 3 : 2.4)));
        if (spikes) {
          const long = p.radius * spikes;
          push(p.x - long, p.y, p.x + long, p.y, p.depth, p.depth, 2.5);
          push(p.x, p.y - long, p.x, p.y + long, p.depth, p.depth, 2.5);
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.framebuffer);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (n) {
        gl.useProgram(gpu.program);
        gl.uniform2f(gpu.uSize, f.width, f.height);
        gl.bindBuffer(gl.ARRAY_BUFFER, gpu.buffer);
        if (n > gpu.capacity) { gpu.capacity = instances.length; gl.bufferData(gl.ARRAY_BUFFER, gpu.capacity * 4, gl.DYNAMIC_DRAW); }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, instances, 0, n);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.MAX);
        gl.bindVertexArray(gpu.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n / 8);
        gl.bindVertexArray(null);
        gl.blendEquation(gl.FUNC_ADD);
        gl.disable(gl.BLEND);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
      }
    }

    return {
      frame(dt) {
        // Selected star wins; a hovered one only after a short dwell, so sweeping the cursor does not flicker focus.
        const dwell = hoverStar !== null && performance.now() - hoverSince > 350 ? hoverStar : null;
        target = api.selected ?? dwell;
        const goal = target === null || api.overlayOpen ? 0 : 1;
        const before = amount;
        amount += (goal - amount) * (1 - Math.exp(-dt * (api.reducedMotion ? 14 : 5)));
        if (Math.abs(goal - amount) < .002) amount = goal;
        if (amount === 0) lastTarget = null;
        return amount !== before || racking || (amount > 0 && target !== lastTarget);
      },
      post(f) {
        if (!gpu || amount <= 0) return f.input;
        const point = target !== null ? f.points[target] : null;
        if (point) {
          // Rack focus: glide to a new star's depth (a cut with reduced motion), then track it as the map turns.
          if (target !== lastTarget) {
            racking = lastTarget !== null && amount > .05 && !api.reducedMotion;
            lastTarget = target;
            if (!racking) focus = point.depth;
          }
          focus += (point.depth - focus) * (1 - Math.exp(-f.dt * (racking ? 6 : 30)));
          if (racking && Math.abs(point.depth - focus) < .01) racking = false;
        }
        splat(f);
        const back = f.project([0, 0, 0]).depth;
        const maxCoc = 9 * f.dpr * amount; // full-size px
        const half = gpu.prepare.run(f.input, {uDepth: {texture: gpu.texture}, uFocus: focus, uBack: back, uSharp: .07, uRange: .8},
          {scale: .5, slot: 'fp-a'});
        const gathered = gpu.gather.run(half, {uMaxCoc: maxCoc / 2, uBokeh: 6}, {scale: .5, slot: 'fp-b'});
        const filled = gpu.fill.run(gathered, {uSpacing: Math.max(.5, maxCoc / 2 / 4 * .55)}, {scale: .5, slot: 'fp-a'});
        return gpu.composite.run(f.input, {uBlur: filled, uMaxCocFull: maxCoc, uAmount: Math.min(1, amount * 1.5)});
      },
      dispose: release,
    };
  },
};
