// Facts about each note, read from its front matter and sections. Shared by the Markdown importer and the
// Obsidian plugin; the map's features (src/features/) read node.facts and never parse Markdown themselves.
//
// node.facts = {
//   type: 'session' | 'project' | 'topic' | '',
//   session, cwd, project,                 strings ('' when missing)
//   started, ended,                        epoch ms (0 when missing)
//   prompts, toolCalls,                    numbers (0 when missing)
//   topics: string[],                      topic names from front matter
//   summary: string,                       the Summary section as plain text
//   did, how, decisions, problems, open,   bullet lists (plain text) from those sections
//   files: string[],                       "Files changed" bullets
//   terms: string[],                       `code` spans used in the note (deduped, at most 40)
//   related: [{link, similar, index}],     "Related sessions" bullets; index is filled by linkFacts()
// }

const SECTION_KEYS = {
  'summary': 'summary', 'what we did': 'did', 'how': 'how', 'decisions': 'decisions', 'problems': 'problems',
  'open': 'open', 'files changed': 'files', 'related sessions': 'related',
};

// Flat YAML front matter: strings, numbers, booleans and [a, b] or "- a" lists. Enough for brain-sync notes
// and common hand-written ones; the plugin passes Obsidian's parsed object instead.
export function parseFrontMatter(front) {
  const out = {};
  const lines = String(front || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let [, key, value] = m;
    value = value.trim();
    if (!value) {
      const list = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) list.push(unquote(lines[++i].replace(/^\s*-\s+/, '')));
      out[key] = list;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      out[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else out[key] = unquote(value);
  }
  return out;
}
function unquote(text) { return String(text).trim().replace(/^["']|["']$/g, ''); }

const plain = text => String(text)
  .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`([^`]*)`/g, '$1')
  .replace(/(\*\*|__|\*|_)(\S(?:.*?\S)?)\1/g, '$2').replace(/\s+/g, ' ').trim();
const number = value => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const time = value => { const t = Date.parse(value); return Number.isFinite(t) ? t : 0; };
const list = value => Array.isArray(value) ? value.map(String) : value ? String(value).split(',').map(s => s.trim()).filter(Boolean) : [];

// front: an object (from parseFrontMatter or Obsidian's cache). body: the note's Markdown without front matter.
export function noteFacts(front = {}, body = '') {
  const facts = {
    type: String(front.type ?? ''), session: String(front.session ?? ''), cwd: String(front.cwd ?? ''), project: String(front.project ?? ''),
    started: time(front.started), ended: time(front.ended), prompts: number(front.prompts), toolCalls: number(front.tool_calls ?? front.toolCalls),
    topics: list(front.topics), summary: '', did: [], how: [], decisions: [], problems: [], open: [], files: [], terms: [], related: [],
  };
  let section = null;
  const summary = [];
  for (const line of String(body).split('\n')) {
    const heading = line.match(/^#{1,3}\s+(.+?)\s*#*\s*$/);
    if (heading) { section = SECTION_KEYS[heading[1].trim().toLowerCase()] ?? null; continue; }
    if (!section) continue;
    const bullet = line.match(/^\s{0,1}[-*+]\s+(?:\[.\]\s+)?(.*)$/);
    if (section === 'summary') { if (line.trim()) summary.push(line.trim()); continue; }
    if (!bullet) continue;
    if (section === 'related') {
      const link = bullet[1].match(/\[\[([^\]|#]+)/)?.[1];
      const similar = bullet[1].match(/(\d+(?:\.\d+)?)\s*%\s*similar/i);
      if (link) facts.related.push({link: link.trim(), similar: similar ? Number(similar[1]) / 100 : 0, index: -1});
      continue;
    }
    facts[section].push(plain(bullet[1]));
  }
  facts.summary = plain(summary.join(' '));
  const terms = new Set();
  for (const m of String(body).matchAll(/`([^`\n]{2,40})`/g)) { if (terms.size >= 40) break; terms.add(m[1].trim()); }
  facts.terms = [...terms];
  return facts;
}

// Resolves facts.related[].link to node indexes. nodes: [{path, title, facts}]. Path match ignores ".md".
export function linkFacts(nodes) {
  const key = s => String(s).toLowerCase().replace(/\.(md|markdown)$/, '');
  const byKey = new Map();
  nodes.forEach((node, i) => {
    for (const k of [node.path, String(node.path).split('/').pop(), node.title]) if (k && !byKey.has(key(k))) byKey.set(key(k), i);
  });
  for (const node of nodes) for (const r of node.facts?.related ?? []) {
    r.index = byKey.get(key(r.link)) ?? byKey.get(key(String(r.link).split('/').pop())) ?? -1;
  }
  return nodes;
}
