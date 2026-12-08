// Filmic pipeline: AgX-style tonemapping, anamorphic streaks on the brightest stars, slight chromatic
// aberration at the edges, subtle grain and vignette.
//
// The map draws in HDR (RGBA16F when post effects run): overlapping glows go past 1 and would clip flat and
// oversaturated on the 8-bit canvas. This pass rolls highlights off smoothly and lets very bright colour
// drift toward white, the way film and AgX do, while leaving everything below ~0.6 untouched, so the map
// keeps its look and only its highlights change. Streaks are a quarter-resolution horizontal blur of the
// brightest pixels (two passes, growing step), added before the tonemap so they roll off with the rest.
// Cost: 3 quarter-size passes + 1 full-size pass.

const PREFILTER = `
  uniform float uThreshold;
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  void main() {
    // 4 bilinear taps cover the 4x4 block this quarter-size pixel stands for, so small stars are not missed.
    vec2 t = 1. / vec2(textureSize(uInput, 0));
    vec3 c = vec3(0.);
    c += texture(uInput, vUV + t * vec2(-1., -1.)).rgb;
    c += texture(uInput, vUV + t * vec2( 1., -1.)).rgb;
    c += texture(uInput, vUV + t * vec2(-1.,  1.)).rgb;
    c += texture(uInput, vUV + t * vec2( 1.,  1.)).rgb;
    c *= .25;
    // Soft knee: only the brightest light makes streaks, and it fades in instead of switching on.
    float l = luma(c), knee = uThreshold * .5;
    float soft = clamp(l - uThreshold + knee, 0., 2. * knee);
    soft = soft * soft / (4. * knee + 1e-4);
    float w = max(soft, l - uThreshold) / max(l, 1e-4);
    color = vec4(c * w, 1.);
  }`;

// Horizontal blur with exponential falloff: 9 taps each side, uStep texels apart.
const STREAK = `
  uniform float uStep;
  void main() {
    float t = uStep / float(textureSize(uInput, 0).x);
    vec3 sum = texture(uInput, vUV).rgb;
    float total = 1.;
    for (int k = 1; k <= 9; k++) {
      float w = exp(-float(k) * .38);
      sum += (texture(uInput, vUV + vec2(t * float(k), 0.)).rgb + texture(uInput, vUV - vec2(t * float(k), 0.)).rgb) * w;
      total += 2. * w;
    }
    color = vec4(sum / total, 1.);
  }`;

const COMPOSITE = `
  uniform sampler2D uStreak;
  uniform float uStreakGain, uAberration, uGrain, uVignette, uAspect;
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  // Hue-preserving shoulder: identity below the knee, then an exponential roll-off that never reaches 1,
  // with over-exposed colour drifting toward white (the AgX "path to white").
  vec3 tonemap(vec3 c) {
    const float knee = .62;
    float peak = max(max(c.r, c.g), c.b);
    if (peak <= knee) return c;
    float over = peak - knee;
    float rolled = knee + (1. - knee) * (1. - exp(-over / (1. - knee)));
    vec3 mapped = c * (rolled / peak);
    float white = smoothstep(0., 1.6, over) * .75;
    return mix(mapped, vec3(rolled), white);
  }
  float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main() {
    vec2 d = vUV - .5;
    d.x *= uAspect;
    float r2 = dot(d, d);
    // Lateral chromatic aberration: red and blue land a little apart toward the corners, nothing in the middle.
    vec2 shift = (vUV - .5) * r2 * uAberration;
    vec3 c;
    c.r = texture(uInput, vUV - shift).r;
    c.g = texture(uInput, vUV).g;
    c.b = texture(uInput, vUV + shift).b;
    // Anamorphic streak: a cool blue, as from a cylindrical lens.
    c += texture(uStreak, vUV).rgb * vec3(.55, .72, 1.) * uStreakGain;
    c = tonemap(c);
    // Optical vignette (cos^4-like), gentle: the page already darkens its corners.
    c *= 1. - uVignette * smoothstep(.1, .75, r2);
    // Grain: strongest in the mid-tones, almost none in black space or on white cores, so the sky stays clean.
    float l = luma(c);
    float n = hash(gl_FragCoord.xy + fract(uTime * 7.31) * 1913.) + hash(gl_FragCoord.yx * 1.37 + fract(uTime * 3.17) * 711.) - 1.;
    c += n * uGrain * smoothstep(0., .25, l) * (1. - smoothstep(.6, 1., l));
    color = vec4(max(c, 0.), 1.);
  }`;

export default {
  id: 'filmic',
  name: 'Filmic pipeline',
  group: 'Light',
  description: 'Film-style tonemapping with soft highlight roll-off, anamorphic streaks on the brightest stars, a touch of edge chromatic aberration, grain and vignette.',
  setup(api) {
    let passes = null;
    const build = () => {
      const prefilter = api.createPass(PREFILTER), streak = api.createPass(STREAK), composite = api.createPass(COMPOSITE);
      passes = prefilter && streak && composite ? {prefilter, streak, composite} : null;
    };
    build();
    api.on('context-restored', build);
    return {
      post(f) {
        if (!passes) return f.input;
        const bright = passes.prefilter.run(f.input, {uThreshold: .8}, {scale: .25, slot: 'filmic-a'});
        const near = passes.streak.run(bright, {uStep: 1.5}, {scale: .25, slot: 'filmic-b'});
        const far = passes.streak.run(near, {uStep: 9}, {scale: .25, slot: 'filmic-a'});
        return passes.composite.run(f.input, {
          uStreak: far, uStreakGain: 2.6, uAberration: .0022, uGrain: .018, uVignette: .12,
          uAspect: f.width / Math.max(1, f.height),
        });
      },
      dispose() {
        if (passes) for (const pass of Object.values(passes)) pass.dispose();
        passes = null;
      },
    };
  },
};
