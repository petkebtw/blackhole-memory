// Session flyby: select or hover a session and press F (or use the "Replay session" chip by the selected star).
// A probe replays it in about 10 s: it leaves the session's star, visits the notes the session is tied to
// (related sessions first, then its links) and comes home, while each "What we did" bullet appears in order as
// a caption and the camera chases the probe. Any input hands the camera back at once; F or Esc stops it.
import { addStyle, clamp, isSession, mapKey, onUserInput, shortDate, smooth, smoother, visibleBox, CAPTION_CSS, CHIP_CSS } from './_c-util.js';

const LENGTH = 10.5, INTRO = .9, OUTRO = 1.6, TRAIL = 46;

export default {
  id: 'session-flyby',
  name: 'Session flyby',
  group: 'Time',
  description: 'Press F on a session (or click "Replay session") and a probe replays it in 10 seconds, captioning each step while the camera follows.',
  setup(api) {
    addStyle(api, `
      .c-fly { position: absolute; left: 50%; bottom: 104px; transform: translateX(-50%); width: min(600px, calc(100% - 48px));
        text-align: center; ${CAPTION_CSS} opacity: 0; transition: opacity .45s; }
      .c-fly.on { opacity: 1; }
      .c-fly small { display: block; font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: rgba(170, 200, 255, .75); margin-bottom: 6px; }
      .c-fly p { margin: 0; font-size: 14px; line-height: 1.5; color: #f4f5f8; transition: opacity .28s, transform .28s;
        display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
      .c-fly p.out { opacity: 0; transform: translateY(4px); }
      .c-fly i { display: block; margin: 10px auto 0; width: 120px; height: 1px; background: rgba(255,255,255,.12); }
      .c-fly i b { display: block; height: 100%; background: rgba(190, 215, 255, .9); transform-origin: 0 0; transform: scaleX(0); }`);
    const caption = api.doc.createElement('div');
    caption.className = 'c-fly';
    caption.setAttribute('aria-live', 'polite');
    const head = api.doc.createElement('small'), line = api.doc.createElement('p'), track = api.doc.createElement('i'), fill = api.doc.createElement('b');
    track.append(fill);
    caption.append(head, line, track);
    api.layer.append(caption);

    // The feature layer sits under the map's pointer canvas, so the clickable chip lives on the container.
    const button = api.doc.createElement('button');
    button.type = 'button';
    button.textContent = 'Replay session';
    button.style.cssText = `position: absolute; left: 0; top: 0; z-index: 4; ${CHIP_CSS} cursor: pointer; opacity: 0;
      transition: opacity .3s; pointer-events: none; will-change: transform;`;
    api.container.append(button);
    let buttonFor = null;

    let run = null; // {index, bullets, path, t, step, free, saved, trail}
    let timer = 0;

    const playable = i => i !== null && i !== undefined && isSession(api.nodes[i]) && api.nodes[i].facts.did.length > 0;

    // Waypoints: the session, then what it is tied to, then home again. One hop per bullet.
    function waypoints(i, hops) {
      const nodes = api.nodes, seen = new Set([i]), out = [];
      const hub = j => nodes[j].category === 'Topic' || nodes[j].category === 'Project';
      const related = [...(nodes[i].facts.related ?? [])].filter(r => r.index >= 0).sort((a, b) => b.similar - a.similar).map(r => r.index);
      const links = api.neighbors[i] ?? [];
      for (const j of [...related, ...links.filter(j => !hub(j)), ...links.filter(hub)]) {
        if (out.length >= hops - 1) break;
        if (!seen.has(j)) { seen.add(j); out.push(j); }
      }
      return [i, ...out, i];
    }

    function start(i) {
      if (!playable(i)) return;
      stop(true);
      const f = api.nodes[i].facts, bullets = f.did.slice(0, 8);
      const region = api.region;
      if (region !== null) api.focusRegion(null);
      api.camera.takeOver();
      const t = api.target;
      run = {index: i, region, bullets, path: waypoints(i, bullets.length), t: 0, step: -1, free: false, trail: [],
        saved: {center: [...t.center], zoom: t.zoom, yaw: t.yaw, pitch: t.pitch}, yaw: t.yaw, zoom: t.zoom};
      const bits = [shortDate(f.started || f.ended)];
      if (f.prompts) bits.push(`${f.prompts} prompts`);
      run.head = head.textContent = bits.join(' · ');
      line.textContent = '';
      caption.style.left = `${Math.round(visibleBox(api).x)}px`;
      caption.classList.add('on');
      api.requestFrame();
    }
    // free: the user took the camera (leave it where it is); otherwise the replay simply ended.
    function stop(free) {
      if (!run) return;
      run = null;
      caption.classList.remove('on');
      api.win.clearTimeout(timer);
      if (!free) api.requestFrame();
    }
    function showBullet(k) {
      api.win.clearTimeout(timer);
      line.classList.add('out');
      timer = api.win.setTimeout(() => {
        if (!run) return;
        line.textContent = run.bullets[k];
        head.textContent = `${run.head} · ${k + 1} / ${run.bullets.length}`;
        line.classList.remove('out');
      }, 260);
    }

    api.listen(button, 'click', event => { event.stopPropagation(); start(buttonFor); });
    api.listen(button, 'pointerdown', event => event.stopPropagation());
    api.listen(api.doc, 'keydown', event => {
      if (!mapKey(api, event) || event.repeat) return;
      if (event.key === 'f' || event.key === 'F') {
        if (run) stop(true);
        else start(playable(api.hovered) ? api.hovered : api.selected);
        event.preventDefault();
      } else if (event.key === 'Escape' && run) stop(true);
    });
    // Any other input takes the camera back at once. The replay itself keeps captioning until it ends.
    onUserInput(api, event => {
      if (!run || event.target === button || event.key === 'f' || event.key === 'F') return;
      run.free = true;
    });

    // Probe position along a Catmull-Rom curve through the (moving) waypoint stars.
    function probeAt(u) {
      const path = run.path, segs = path.length - 1;
      const x = clamp(u) * segs, k = Math.min(segs - 1, Math.floor(x));
      // Linger near each star: ease within a hop, but never stop dead.
      const l = x - k, s = .7 * smoother(l) + .3 * l;
      const P = j => api.pagePosition(path[Math.max(0, Math.min(segs, j))]);
      const p0 = P(k - 1), p1 = P(k), p2 = P(k + 1), p3 = P(k + 2);
      const s2 = s * s, s3 = s2 * s;
      return [0, 1, 2].map(a => .5 * (2 * p1[a] + (-p0[a] + p2[a]) * s + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * s2 +
        (-p0[a] + 3 * p1[a] - 3 * p2[a] + p3[a]) * s3));
    }

    return {
      frame(dt) {
        if (!run) return false;
        run.t += Math.min(dt, .05);
        const tour = clamp((run.t - INTRO) / (LENGTH - INTRO - OUTRO));
        const step = run.t < INTRO ? -1 : Math.min(run.bullets.length - 1, Math.floor(tour * run.bullets.length));
        if (step !== run.step && step >= 0) { run.step = step; showBullet(step); }
        fill.style.transform = `scaleX(${clamp(run.t / LENGTH).toFixed(3)})`;
        const probe = probeAt(tour);
        run.probe = probe;
        run.trail.push(probe);
        if (run.trail.length > TRAIL) run.trail.shift();
        // Chase cam: the map's own spring follows the target we move, so it trails the probe a little.
        // A replay started inside a focused group flies back into it on the map's own flight.
        if (run.region !== null && !run.free && run.t > LENGTH - OUTRO) { run.free = true; api.focusRegion(run.region); }
        if (!run.free && !api.reducedMotion) {
          const t = api.target, back = smooth(run.t, LENGTH - OUTRO, LENGTH), inn = smooth(run.t, 0, INTRO);
          const zoom = Math.max(run.zoom, 2.6);
          const follow = [0, 1, 2].map(a => run.saved.center[a] + (probe[a] - run.saved.center[a]) * inn);
          t.center = follow.map((v, a) => v + (run.saved.center[a] - v) * back);
          t.zoom = Math.exp(Math.log(run.zoom) + (Math.log(zoom) - Math.log(run.zoom)) * inn * (1 - back) +
            (Math.log(run.saved.zoom) - Math.log(run.zoom)) * back);
          // A slow orbit while chasing gives parallax, then it settles back to where the user was.
          t.yaw = run.saved.yaw + .35 * Math.sin(Math.PI * clamp(run.t / LENGTH));
          t.pitch = run.saved.pitch;
        }
        if (run.t >= LENGTH) stop(false);
        return true;
      },
      draw(f) {
        if (!run) return;
        const trail = run.trail, fade = 1 - smooth(run.t, LENGTH - .5, LENGTH);
        // Waypoints the probe will visit glow faintly; the one it is at flares.
        const segs = run.path.length - 1, at = clamp((run.t - INTRO) / (LENGTH - INTRO - OUTRO)) * segs;
        for (let k = 1; k < segs; k++) {
          const p = f.points[run.path[k]];
          if (!p) continue;
          const near = Math.max(0, 1 - Math.abs(at - k) * 1.6), done = at > k ? .5 : .25;
          f.fx.glow(p.x, p.y, 18 + 26 * near, .7, .82, 1, (done + near) * .45 * fade);
          if (near > 0) f.fx.star(p.x, p.y, 14 + 10 * near, .9, .95, 1, near * fade);
        }
        // Trail: a tapering ribbon behind the probe.
        let prev = null;
        trail.forEach((w, k) => {
          const q = f.project(w), a = (k / trail.length) ** 1.6 * .8 * fade;
          if (prev) f.fx.line(prev.x, prev.y, q.x, q.y, .4 + 1.6 * k / trail.length, .75, .87, 1, prev.a, a);
          prev = {x: q.x, y: q.y, a};
        });
        if (run.probe) {
          const q = f.project(run.probe), pulse = .85 + .15 * Math.sin(run.t * 9);
          f.fx.glow(q.x, q.y, 26, .7, .85, 1.2, .8 * fade);
          f.fx.star(q.x, q.y, 16 * pulse, 1.3, 1.4, 1.6, fade);
        }
      },
      // The chip follows the selected session's star.
      overlay(f) {
        const want = !run && playable(f.selected) && !f.moving ? f.selected : null;
        if (want !== buttonFor) {
          buttonFor = want;
          button.style.opacity = want === null ? '0' : '1';
          button.style.pointerEvents = want === null ? 'none' : 'auto';
        }
        if (want === null) return;
        const p = f.points[want];
        if (p) button.style.transform = `translate3d(${p.x.toFixed(1)}px, ${(p.y + p.radius + 14).toFixed(1)}px, 0) translateX(-50%)`;
      },
      dispose() { api.win.clearTimeout(timer); button.remove(); run = null; },
    };
  },
};
