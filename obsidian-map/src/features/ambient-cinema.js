// Ambient cinema: after 40 s without input (and nothing selected), the camera starts a slow tour. It glides
// from group to group, newest work first, orbiting each one while a quiet caption gives that group's latest
// session summary. Any input (even a mouse move) hands the camera straight back. Never runs with reduced
// motion, while motion is paused, or while a panel is open.
import { addStyle, clamp, isSession, onUserInput, shortDate, smoother, visibleBox, CAPTION_CSS } from './_c-util.js';

const IDLE = 40, TRAVEL = 5, DWELL = 10, ORBIT = .028; // seconds, seconds, seconds, rad/s

// First sentence or two of a summary, cut at a word near 170 characters.
function excerpt(text) {
  const clean = String(text || '').trim();
  const sentences = clean.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [clean];
  let out = '';
  for (const s of sentences) { if ((out + s).length > 170 && out) break; out += s; }
  out = out.trim();
  return out.length > 190 ? out.slice(0, out.lastIndexOf(' ', 180)) + '…' : out;
}

export default {
  id: 'ambient-cinema',
  name: 'Ambient cinema',
  group: 'Time',
  description: 'After 40 seconds idle the camera tours your groups, newest first, with each one\'s latest summary as a quiet caption; any input takes back control.',
  setup(api) {
    addStyle(api, `
      .c-cine { position: absolute; left: 0; bottom: 112px; max-width: min(440px, calc(100% - 96px)); ${CAPTION_CSS}
        opacity: 0; transform: translateY(6px); transition: opacity 1.2s, transform 1.2s; }
      .c-cine.on { opacity: 1; transform: none; }
      .c-cine small { display: block; font-size: 10.5px; letter-spacing: .08em; text-transform: uppercase; color: rgba(255, 255, 255, .5); margin-bottom: 6px; }
      .c-cine b { display: block; font-size: 20px; font-weight: 500; letter-spacing: -.02em; color: #fff; margin-bottom: 6px; }
      .c-cine p { margin: 0; font-size: 13px; line-height: 1.55; color: rgba(232, 234, 240, .82); }`);
    const caption = api.doc.createElement('div');
    caption.className = 'c-cine';
    const tag = api.doc.createElement('small'), title = api.doc.createElement('b'), body = api.doc.createElement('p');
    caption.append(tag, title, body);
    api.layer.append(caption);

    let idle = 0, tour = null; // {stops, k, t, from}

    // Stops: groups ordered by their newest session, each with that session's summary.
    function stops() {
      const best = new Map();
      for (const n of api.nodes) {
        if (!isSession(n) || !n.facts.summary) continue;
        const at = n.facts.ended || n.facts.started, cur = best.get(n.region);
        if (!cur || at > cur.at) best.set(n.region, {at, summary: n.facts.summary});
      }
      return [...best].filter(([name]) => api.regions[name]).sort((a, b) => b[1].at - a[1].at)
        .map(([name, s]) => ({name, date: shortDate(s.at), text: excerpt(s.summary)}));
    }
    const viewOf = stop => {
      const r = api.regions[stop.name];
      return {center: api.spinPos(r.center), zoom: Math.min(3, Math.max(1.1, .75 / (r.extent || .4)))};
    };

    function begin() {
      const list = stops();
      if (!list.length) return;
      api.camera.takeOver();
      const t = api.target;
      tour = {stops: list, k: 0, t: 0, from: {center: [...t.center], zoom: t.zoom, yaw: t.yaw, pitch: t.pitch}, yaw: t.yaw, shown: -1};
    }
    function end() {
      if (!tour) return;
      tour = null;
      caption.classList.remove('on');
    }
    onUserInput(api, () => { idle = 0; end(); }, {move: true});

    return {
      frame(dt) {
        const blocked = !api.motion || api.reducedMotion || api.overlayOpen || api.selected !== null || api.dragging ||
          (api.moving && !tour) || api.doc.hidden;
        if (blocked) { idle = 0; end(); return false; }
        if (!tour) { idle += dt; if (idle > IDLE) begin(); return false; }
        tour.t += Math.min(dt, .05);
        if (tour.t > TRAVEL + DWELL) {
          // Next stop: start from wherever the camera is now, so the hand-off is seamless.
          const t = api.target;
          tour.from = {center: [...t.center], zoom: t.zoom, yaw: t.yaw, pitch: t.pitch};
          tour.k = (tour.k + 1) % tour.stops.length;
          tour.t = 0;
        }
        const stop = tour.stops[tour.k], goal = viewOf(stop), from = tour.from;
        const u = smoother(tour.t / TRAVEL);
        // Pull back a little mid-flight, like a crane move, then settle in.
        const lift = 1 - .28 * Math.sin(Math.PI * clamp(tour.t / TRAVEL));
        const creep = 1 + .06 * clamp((tour.t - TRAVEL) / DWELL);
        const t = api.target;
        t.center = from.center.map((v, a) => v + (goal.center[a] - v) * u);
        t.zoom = Math.exp(Math.log(from.zoom) + (Math.log(goal.zoom * creep) - Math.log(from.zoom)) * u) * lift;
        tour.yaw += ORBIT * dt;
        t.yaw = tour.yaw;
        t.pitch = from.pitch + (-.42 - from.pitch) * u;
        // Caption: in once the camera arrives, out a little before it leaves.
        const want = tour.t > TRAVEL * .8 && tour.t < TRAVEL + DWELL - 1.4;
        if (want && tour.shown !== tour.k) {
          tour.shown = tour.k;
          caption.style.left = `${Math.round(visibleBox(api).left + 48)}px`;
          tag.textContent = `Latest · ${stop.date}`;
          title.textContent = stop.name;
          body.textContent = stop.text;
        }
        caption.classList.toggle('on', want);
        return true;
      },
      dispose() { tour = null; },
    };
  },
};
