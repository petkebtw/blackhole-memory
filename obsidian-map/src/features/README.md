# Map features

Optional add-ons for the black-hole map. Each file here exports one feature:

```js
export default {
  id: 'kebab-id', name: 'Shown name', group: 'Light', description: 'One sentence for the settings toggle.',
  setup(api) {            // runs once when the map starts; return the hooks you use
    return { star(i, s) { ... }, draw(f) { ... }, dispose() { ... } };
  },
};
```

`index.js` lists every feature. The Obsidian plugin shows one toggle per feature (settings), and the standalone
page takes `?off=id,id` (switch off) and `?only=id,id` (keep only these). A feature whose `setup` or any hook
throws is switched off on its own; the map keeps running.

## Hooks (all optional)

| hook | called | use |
|---|---|---|
| `position(i, p, t)` | per page, per frame | return a new world position `[x,y,z]` for page `i` (p is the current one). Ideas follow their page. |
| `ideaPosition(n, p, t)` | per idea, per frame | same, for idea `n` |
| `star(i, s)` | per visible page star | edit `s = {size, alpha, tint:[r,g,b], glow, spikes, hidden, active, hub}` (multipliers, 1 = unchanged) |
| `idea(n, s)` | per idea point | edit `s = {size, alpha, tint, hidden}` |
| `link(a, b, s)` | per link | edit `s = {alpha, width, tint, hidden, active}` |
| `under(f)` | each frame, after sky/lens/particles, before links and stars | queue shapes with `f.fx` |
| `draw(f)` | each frame, after stars, before the GPU flush | queue shapes with `f.fx` |
| `post(f)` | each frame after the scene is drawn | run full-screen passes on `f.input`, return the output (see Post) |
| `overlay(f)` | each frame after GPU work | move your DOM (transform only) |
| `camera(view, flight)` | each frame before drawing | shift `view` {yaw, pitch, zoom, center} for this frame only (restored after) |
| `frame(dt, now)` | each animation frame (even when motion is paused) | timers/state; return `true` to ask for a redraw |
| `dispose()` | map closes or feature switched off | clean up anything not made via `api` |

Frame object `f`: `{fx, camera, project(worldPos) -> {x,y,depth,perspective}, world[i], points[i] {x,y,depth,perspective,radius,i},
ideaPoints[n] {x,y,depth,perspective,n,i}, width, height (CSS px), dpr, time (s), dt, visibility (Map region -> 0..1),
home {x,y} (hole on screen), shadowRadius (px), lensed, MASKED, OVER, selected, hovered, hoveredIdea, region, moving}`.

`f.fx` draws instanced shapes in CSS px (one batch per frame, cheap):
- `fx.line(x0,y0,x1,y1,width,r,g,b,a0,a1,flags)` capsule fading a0 -> a1
- `fx.disc(x,y,radius,r,g,b,a,flags)` solid AA disc
- `fx.glow(x,y,radius,r,g,b,a,flags)` soft gaussian
- `fx.star(x,y,radius,r,g,b,a,flags)` star point-spread (core + halo)
- flags: `MASKED` hides inside the hole's shadow, `OVER` = normal alpha blending (default is additive light)

Colours are 0..1 (HDR allowed: >1 blooms with post effects). Alpha 0 with colour = additive.

## api

Data (getters, current after `update`): `nodes` (each has `title, path, region, category, degree, modified, ideas[], facts`),
`edges` ([a,b]), `ideas` ({page, k, title}), `clusters` ({name, center, spread, extent}), `regions`, `neighbors[i]` (index list).

`node.facts` (from src/facts.js): `{type, session, cwd, project, started, ended (ms), prompts, toolCalls, topics[], summary,
did[], how[], decisions[], problems[], open[], files[], terms[], related: [{link, similar 0..1, index}]}`. Not every note is a
session: check `facts.type === 'session'` / missing fields are '' / 0 / [].

State: `view`, `target` (where the camera is gliding to), `time`, `selected`, `hovered`, `hoveredIdea`, `region`, `moving`,
`dragging`, `motion` (animation on), `reducedMotion`, `overlayOpen`, `quality`, `pointer` ({x,y} CSS px or null), `spin`.

Positions: `pagePosition(i)` world, `ideaPosition(n)`, `screenOf(i)` / `ideaScreenOf(n)` (last frame), `project(world)`,
`pick(x, y)` -> `{page, idea}` or null, `spinPos(p)`.

Camera: `api.camera.zoomAt(factor, x?, y?)`, `.panBy(dx, dy)`, `.orbit(dyaw, dpitch)`, `.flyTo(i)`,
`.flyToPoint(center, {zoom, yaw, pitch, duration})`, `.takeOver()`, `.home()`, `.syncTarget()`, `.limits {minZoom, maxZoom}`.

Actions: `select(i, {notify})` (like clicking a star; opens the reading panel), `focusRegion(name|null)`, `requestFrame()`.

Events: `api.on(name, fn)` -> off. Names: `select` (index|null), `hover` (index|null), `click-empty`, `update` (new graph),
`context-restored` (recreate GL resources). DOM: `api.listen(target, type, fn, opts)` (auto-removed).

DOM: `api.layer` is your own full-size div above the map (pointer-events: none; set `auto` on your own children if they are
clickable). `api.container` is the map's host element. `api.doc`, `api.win`: use these, never global `document`/`window`
(Obsidian popout windows).

GL: `api.gl` (the one shared WebGL2 context), `api.scene` (object shared with lensing/accretion/sky; may carry feature params),
`api.lensRadius` (world units).

## Post

`api.createPass(fragmentBody)` compiles a full-screen pass (call it in `setup`, not per frame). The body gets
`in vec2 vUV; uniform sampler2D uInput; uniform vec2 uSize; uniform float uTime; out vec4 color;` and declares its own extra
uniforms. `pass.run(input, {uName: value}, {scale, slot})` -> output `{texture, w, h}`. Values: numbers, [2-4] arrays,
Float32Array (vec4 array), or `{texture}` / an output for samplers. `scale` < 1 renders smaller (blur chains; `slot` keeps
several targets of the same scale apart). In `post(f)`: `return pass.run(f.input, {...})`. Post hooks chain in registry order.
Render targets are RGBA16F when available, so values above 1 survive until the final pass.

## Rules

1. Budget: at most ~0.3 ms CPU per frame per feature at 200 pages / 2800 ideas. No allocation-heavy work per star per frame
   (precompute in setup and on `update`). Post passes: at most ~4 full-size passes per feature; use half/quarter scale for blur.
2. DOM: move elements with `transform: translate3d(...)` only. Never change text, size or layout every frame.
   No full-canvas 2D redraws per frame.
3. Respect `api.reducedMotion` (no flashes, shakes, auto camera moves) and `api.motion === false` (paused: stay still).
4. Nothing loud by default. Sound starts muted until the user turns it on. No auto camera moves while the user is interacting.
5. Use only `api.doc`/`api.win`. Clean up timers, audio, GL objects and listeners in `dispose`.
6. Never break the map: guard missing data (`node.facts` may be undefined).
