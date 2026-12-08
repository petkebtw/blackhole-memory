// Zero-banding sky: blue-noise dither plus dual-filter (Kawase) bloom, so gradients never band on any display.
//
// With any post effect on, the frame is drawn into a 16-bit float buffer, so the nebula and lens gradients
// are smooth until the very last step: the blit to the 8-bit canvas. That step rounds every pixel to 1/255
// and long dark gradients turn into visible steps. Adding about one 8-bit step of triangular blue-noise
// dither before that rounding turns the steps into an even, invisible grain.
//
// The bloom is the dual-filter blur (Marius Bjorge, ARM 2015): four half-size downsamples and three
// upsamples with 5 and 8 taps each. It gives a wide, smooth glow for very little work and its own output
// is smooth too, so it never adds bands. It is added only where there is headroom left (never pushing
// a pixel past white), so it softens and joins the glow of bright areas without washing the map out.
// Cost: 7 passes at 1/2 to 1/16 size + 1 full-size pass. Runs after filmic, so it dithers the final image.
import { blueNoiseTexture, DITHER_GLSL } from './_b-bluenoise.js';

const DOWN = `
  uniform float uThreshold;
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  void main() {
    vec2 h = .5 / vec2(textureSize(uInput, 0)) * 2.;
    vec3 c = texture(uInput, vUV).rgb * 4.;
    c += texture(uInput, vUV + vec2(-h.x, -h.y)).rgb;
    c += texture(uInput, vUV + vec2( h.x, -h.y)).rgb;
    c += texture(uInput, vUV + vec2(-h.x,  h.y)).rgb;
    c += texture(uInput, vUV + vec2( h.x,  h.y)).rgb;
    c /= 8.;
    // First step only: keep the light above a soft threshold, so dark sky does not glow.
    if (uThreshold > 0.) {
      float l = luma(c);
      c *= smoothstep(uThreshold * .5, uThreshold * 1.5, l);
    }
    color = vec4(c, 1.);
  }`;

const UP = `
  uniform sampler2D uSkip;
  void main() {
    vec2 h = .5 / vec2(textureSize(uInput, 0));
    vec3 c = vec3(0.);
    c += texture(uInput, vUV + vec2(-h.x * 2., 0.)).rgb;
    c += texture(uInput, vUV + vec2( h.x * 2., 0.)).rgb;
    c += texture(uInput, vUV + vec2(0., -h.y * 2.)).rgb;
    c += texture(uInput, vUV + vec2(0.,  h.y * 2.)).rgb;
    c += texture(uInput, vUV + vec2(-h.x,  h.y)).rgb * 2.;
    c += texture(uInput, vUV + vec2( h.x,  h.y)).rgb * 2.;
    c += texture(uInput, vUV + vec2(-h.x, -h.y)).rgb * 2.;
    c += texture(uInput, vUV + vec2( h.x, -h.y)).rgb * 2.;
    // Each level adds its own sharper detail back, so the glow keeps a bright core and a long skirt.
    color = vec4(c / 12. + texture(uSkip, vUV).rgb * .5, 1.);
  }`;

const COMPOSITE = `
  uniform sampler2D uBloom;
  uniform float uBloomGain;
  ${DITHER_GLSL}
  float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  void main() {
    vec3 c = texture(uInput, vUV).rgb;
    vec3 bloom = texture(uBloom, vUV).rgb * uBloomGain;
    // Bloom fills the headroom below white instead of stacking past it.
    vec3 room = clamp(1. - c, 0., 1.);
    c += bloom * room;
    // One 8-bit step of dither, applied after everything else in this pass.
    c += ditherTPDF(gl_FragCoord.xy, uTime) / 255.;
    color = vec4(max(c, 0.), 1.);
  }`;

export default {
  id: 'zero-banding',
  name: 'Zero-banding sky',
  group: 'Light',
  description: 'Blue-noise dither and a soft dual-filter bloom, so the sky\'s gradients never show bands on any display.',
  setup(api) {
    let passes = null, noise = null;
    const build = () => {
      const down = api.createPass(DOWN), up = api.createPass(UP), composite = api.createPass(COMPOSITE);
      passes = down && up && composite ? {down, up, composite} : null;
      noise = passes ? blueNoiseTexture(api.gl) : null;
    };
    build();
    api.on('context-restored', build);
    return {
      post(f) {
        if (!passes) return f.input;
        const {down, up, composite} = passes;
        // Pyramid down to 1/16 size, then back up to 1/2, each level reusing its own target.
        const d1 = down.run(f.input, {uThreshold: .55}, {scale: .5, slot: 'zb-d'});
        const d2 = down.run(d1, {uThreshold: 0}, {scale: .25, slot: 'zb-d'});
        const d3 = down.run(d2, {uThreshold: 0}, {scale: .125, slot: 'zb-d'});
        const d4 = down.run(d3, {uThreshold: 0}, {scale: .0625, slot: 'zb-d'});
        const u3 = up.run(d4, {uSkip: d3}, {scale: .125, slot: 'zb-u'});
        const u2 = up.run(u3, {uSkip: d2}, {scale: .25, slot: 'zb-u'});
        const u1 = up.run(u2, {uSkip: d1}, {scale: .5, slot: 'zb-u'});
        return composite.run(f.input, {uBloom: u1, uBloomGain: .22, uNoise: {texture: noise}});
      },
      dispose() {
        if (passes) for (const pass of Object.values(passes)) pass.dispose();
        if (noise) api.gl.deleteTexture(noise);
        passes = noise = null;
      },
    };
  },
};
