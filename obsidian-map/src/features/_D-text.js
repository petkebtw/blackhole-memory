// Shared text analysis for agent D's "smart" features (open-resolution, next-best, cold-projects, session-arcs,
// recurring-problems, decision-reversals, tool-constellations, ...). Everything here runs once per graph (cached
// per nodes array), never per frame. Plain TF-IDF over the session notes' facts: no NLP library, no network.

export const DAY = 864e5;

// Words that say nothing about what a session was about. Session notes are written by the same summariser,
// so its own vocabulary ("the user asked", "the assistant") is noise too.
const STOP = new Set((
  'a an the and or but nor for with without within into onto from to of in on at by as is are was were be been being am ' +
  'it its it\'s this that these those there their them they then than so such too very can could should would will shall ' +
  'may might must do does did done doing have has had having not no yes all any each every both few more most other some ' +
  'only own same just also still again ever even now here when where which while who whom whose what why how about above ' +
  'after before below between during over under up down out off once until via per like than because since though ' +
  'user users assistant asked ask wanted want wants claude session sessions note notes said says told tell let lets ' +
  'make makes made making get gets got getting use uses used using add adds added adding new old one two three first ' +
  'next last later earlier instead rather already yet much many lot lots well good bad way thing things something ' +
  'need needs needed able look looked looking see seen show shows showed shown keep kept work works worked working ' +
  'run runs ran running try tried trying check checked checking set sets setting fix fixes fixed fixing change changes ' +
  'changed changing time times part parts point found find into whether if else back current currently both either ' +
  'per around across along about approx roughly about real really actual actually instead same different own our we you ' +
  'i me my your he she his her him one ones per non e.g i.e etc vs say says take takes effect value line single sure ' +
  'data public small big full whole simple quick'
).split(/\s+/));

// Crude English stemmer: enough to join "animations"/"animation", "fixed"/"fix", "rebuilding"/"rebuild".
export function stem(word) {
  let w = word;
  // File names, paths, flags and versions stay as they are ("callbacks.rs", "x11", "mod+shift+q").
  if (/[^a-z]/.test(w)) return w;
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && /(sh|ch|x|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  return w;
}

// Verbs that start a to-do ("verify X", "commit Y", "decide Z"): they say what to do, not what about,
// so they never count as evidence that two texts are about the same thing.
export const ACTION = new Set(('verify test confirm decide review commit push pull merge deploy install reinstall uninstall ' +
  'restart reboot reload rerun retest retake remove delete replace rename move open close start stop read write edit ' +
  'update upgrade build rebuild consider investigate look report send ask tell wait watch confirm compare measure ' +
  'decision whether possible maybe later follow up clean cleanup apply load save copy pick choose option ' +
  'sudo home petke terminal real live manual manually result error issue problem bug').split(' ').map(w => stem(w)));

// Lowercase word tokens (letters, digits, dots and dashes inside a word: "picom", "rice.conf", "x11"),
// minus stop words and bare numbers.
export function tokens(text) {
  const out = [];
  for (const raw of String(text ?? '').toLowerCase().match(/[a-z0-9][a-z0-9+#._-]*[a-z0-9+#]|[a-z]/g) ?? []) {
    if (raw.length < 3 || STOP.has(raw) || /^[\d._-]+$/.test(raw)) continue;
    const w = stem(raw);
    if (w.length >= 3 && !STOP.has(w)) out.push(w);
  }
  return out;
}

const cache = new WeakMap();

// Session facts, grouped and indexed. analyze(api.nodes) is cheap to call again: it is cached per graph.
export function analyze(nodes) {
  if (!Array.isArray(nodes)) return emptyAnalysis();
  let a = cache.get(nodes);
  if (!a) { a = build(nodes); cache.set(nodes, a); }
  return a;
}

function emptyAnalysis() {
  return {sessions: [], byIndex: new Map(), projects: new Map(), idf: new Map(), vector: () => new Map(), keyTerms: () => [],
    openItems: [], now: Date.now()};
}

export function projectOf(node) {
  const f = node?.facts;
  if (!f) return '';
  if (f.project) return f.project;
  const cwd = String(f.cwd || '').replace(/[\\/]+$/, '');
  return cwd ? cwd.split(/[\\/]/).pop() || cwd : node.region || '';
}

function build(nodes) {
  const sessions = [];
  nodes.forEach((node, i) => {
    const f = node?.facts;
    if (f?.type !== 'session') return;
    const start = f.started || f.ended || node.modified || 0;
    if (!start) return;
    const end = Math.max(start, f.ended || start);
    sessions.push({i, f, node, project: projectOf(node), start, end});
  });
  sessions.sort((a, b) => a.start - b.start);
  sessions.forEach((s, k) => { s.order = k; });

  // Document frequency over whole sessions: a word every session uses is worth little.
  const df = new Map();
  for (const s of sessions) {
    s.text = [s.f.summary, ...s.f.did, ...s.f.how, ...s.f.decisions, ...s.f.problems, ...s.f.open].join(' ');
    s.words = new Set(tokens(s.text));
    for (const w of s.words) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const total = Math.max(1, sessions.length);
  const idf = new Map();
  for (const [w, n] of df) idf.set(w, Math.log((total + 1) / (n + .5)));
  const idfOf = w => idf.get(w) ?? Math.log(total + 1) + .5;

  // Unit TF-IDF vector of any text (Map word -> weight).
  const vector = text => {
    const tf = new Map();
    for (const w of Array.isArray(text) ? text : tokens(text)) tf.set(w, (tf.get(w) ?? 0) + 1);
    let norm = 0;
    for (const [w, n] of tf) { const v = (1 + Math.log(n)) * idfOf(w); tf.set(w, v); norm += v * v; }
    norm = Math.sqrt(norm) || 1;
    for (const [w, v] of tf) tf.set(w, v / norm);
    return tf;
  };
  // The words that carry a text: rare across the vault, ranked by idf. Ubiquitous words are skipped.
  const keyTerms = (text, count = 6) => {
    const seen = new Set(), list = [];
    for (const w of tokens(text)) { if (seen.has(w)) continue; seen.add(w); const v = idfOf(w); if (v > .7) list.push([w, v]); }
    return list.sort((x, y) => y[1] - x[1]).slice(0, count);
  };

  for (const s of sessions) s.vec = vector(s.text);
  const projects = new Map();
  for (const s of sessions) {
    if (!projects.has(s.project)) projects.set(s.project, []);
    projects.get(s.project).push(s);
  }
  const byIndex = new Map(sessions.map(s => [s.i, s]));
  const a = {sessions, byIndex, projects, idf, idfOf, vector, keyTerms, now: Date.now()};
  a.openItems = resolveOpenItems(a);
  return a;
}

export function cosine(a, b) {
  if (a.size > b.size) [a, b] = [b, a];
  let sum = 0;
  for (const [w, v] of a) { const u = b.get(w); if (u) sum += u * v; }
  return sum;
}

// A done-bullet that says something was NOT done is no evidence that it was.
export const NEGATED = /\b(did not|didn't|not yet|never|could not|couldn't|was not|were not|wasn't|still (needs?|needed|requires?|pending)|left .{0,40}\b(uninstalled|untested|unchanged|undone)|requires? the user|needs? the user|pending|without|held|until)\b/i;

// ---- Open items and whether a later session most likely resolved them ----
// An Open bullet's key words (rare across the vault) are looked for in each later session of the same
// project, in its "What we did" and "Decisions" bullets. Weighted by idf, more than half of the key words
// (and at least two of them) must show up. The best later match wins; none means still open.
const RESOLVE_SHARE = .55;
function resolveOpenItems(a) {
  const items = [];
  const doneWords = new Map();
  for (const s of a.sessions) doneWords.set(s.i, new Set(tokens([...s.f.did, ...s.f.decisions].filter(t => !NEGATED.test(t)).join(' '))));
  // Words most of a project's sessions use (its own name, its folder) cannot tell its sessions apart.
  const common = new Map();
  for (const [name, list] of a.projects) {
    const count = new Map();
    for (const s of list) for (const w of s.words) count.set(w, (count.get(w) ?? 0) + 1);
    common.set(name, new Set([...count].filter(([, n]) => list.length >= 4 && n / list.length > .35).map(([w]) => w)));
  }
  for (const s of a.sessions) {
    const later = (a.projects.get(s.project) ?? []).filter(t => t.start > s.start);
    const projectWords = common.get(s.project);
    s.f.open.forEach((text, k) => {
      const keys = a.keyTerms(text, 12).filter(([w]) => !ACTION.has(w) && !projectWords.has(w)).slice(0, 6);
      const item = {session: s.i, k, text, keys: keys.map(e => e[0]), resolvedBy: -1, coverage: 0, mentions: 0};
      const weight = keys.reduce((sum, e) => sum + e[1], 0);
      if (keys.length >= 2 && weight > 0) {
        for (const t of later) {
          const done = doneWords.get(t.i);
          let hit = 0, hits = 0;
          for (const [w, v] of keys) if (done.has(w)) { hit += v; hits++; }
          const coverage = hit / weight;
          // The item's most distinctive word (or its runner-up) has to be there too.
          const anchor = done.has(keys[0][0]) || done.has(keys[1][0]);
          if (anchor && hits >= 2 && coverage >= RESOLVE_SHARE && coverage > item.coverage + .05) { item.coverage = coverage; item.resolvedBy = t.i; }
        }
        // Mentions: other sessions (any project) whose text names most of the same key words. A thing that
        // keeps coming up matters more than a one-off.
        for (const t of a.sessions) {
          if (t.i === s.i) continue;
          let hit = 0, hits = 0;
          for (const [w, v] of keys) if (t.words.has(w)) { hit += v; hits++; }
          if (hits >= 2 && hit / weight >= .5) item.mentions++;
        }
      }
      items.push(item);
    });
  }
  return items;
}

// "3 h", "5 d", "7 w": compact age for tags.
export function ago(ms, now = Date.now()) {
  const d = Math.max(0, now - ms);
  if (d < 36e5) return Math.max(1, Math.round(d / 6e4)) + ' min';
  if (d < DAY) return Math.round(d / 36e5) + ' h';
  if (d < 14 * DAY) return Math.round(d / DAY) + ' d';
  return Math.round(d / DAY / 7) + ' w';
}
export function shortDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}
// Words back to a readable label: "picom · steam · animation".
export const label = (words, n = 3) => words.slice(0, n).join(' · ');
