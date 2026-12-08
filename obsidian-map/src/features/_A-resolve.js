// Shared by gw-ripples and supernova: which later session most likely resolved an earlier session's Open item.
// A plain word-overlap guess (no NLP): an Open bullet counts as resolved when a later session of the same project,
// within three weeks, mentions most of its distinctive words in What we did / Decisions / Summary.

const STOP = new Set(('the and for with that this from into then than when what which while where there their them they ' +
  'have has had was were will would should could been being does done make made also only just more most some such ' +
  'each other after before about over under again still since because whether like same need needs needed check run ' +
  'confirm see use used using file files new old one two its not but can set get add').split(' '));
const words = text => new Set(String(text).toLowerCase().match(/[a-z0-9][a-z0-9._/-]{3,}/g)?.filter(w => !STOP.has(w)) ?? []);
const DAY = 864e5;

// nodes: api.nodes. Returns {links: [{from, to, item, score}], open: Map(index -> {total, resolved})}.
// from = the later (resolving) session, to = the earlier session whose Open item it answers.
export function findResolutions(nodes) {
  const sessions = [];
  nodes.forEach((node, i) => { const f = node?.facts; if (f?.type === 'session' && f.started) sessions.push(i); });
  sessions.sort((a, b) => nodes[a].facts.started - nodes[b].facts.started);
  const projectOf = i => { const f = nodes[i].facts; return f.project || f.cwd || nodes[i].region || ''; };
  const answers = new Map(sessions.map(i => {
    const f = nodes[i].facts;
    return [i, words([...f.did, ...f.decisions, f.summary, ...f.files].join(' '))];
  }));
  const links = [], open = new Map();
  sessions.forEach((a, k) => {
    const fa = nodes[a].facts, project = projectOf(a);
    const stat = {total: fa.open.length, resolved: 0};
    open.set(a, stat);
    fa.open.forEach((item, n) => {
      const want = words(item);
      if (want.size < 2) return;
      let best = null;
      for (let j = k + 1; j < sessions.length; j++) {
        const b = sessions[j], fb = nodes[b].facts;
        if (fb.started - fa.started > 21 * DAY) break;
        if (projectOf(b) !== project) continue;
        const have = answers.get(b);
        let hit = 0;
        for (const w of want) if (have.has(w)) hit++;
        const score = hit / want.size;
        if (hit >= 2 && score >= .5 && (!best || score > best.score)) best = {from: b, to: a, item: n, score};
      }
      if (best) { links.push(best); stat.resolved++; }
    });
  });
  return {links, open};
}
