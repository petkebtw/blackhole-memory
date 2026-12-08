#!/usr/bin/env python3
"""Project knowledge graph over Record notes. No LLM, stdlib only.

  graph.py build            rebuild STATE_DIR/graph.json (incremental by note mtime)
  graph.py why <thing>      timeline of notes about an entity + top related
  graph.py related <thing>  neighbours by co-occurrence weight
  graph.py graph            write vault/Insights/Graph.md

graph_json(limit=150) returns top nodes + edges for a web viewer.
"""
from __future__ import annotations

import json
import os
import re
import sys
from collections import Counter, defaultdict
from difflib import get_close_matches

import brain_sync as bs
import recall

GRAPH = bs.STATE_DIR / 'graph.json'
CACHE = bs.STATE_DIR / 'graph_cache.json'
MAX_PER_NOTE = 50  # cap entities per note so co-occurrence stays bounded

KNOWN = {
    'pihole', 'docker', 'nginx', 'caddy', 'systemd', 'hyprland', 'waybar', 'pipewire', 'wireguard', 'tailscale',
    'ollama', 'llama', 'qwen', 'gentoo', 'portage', 'emerge', 'rust', 'cargo', 'python', 'node', 'npm', 'git',
    'github', 'sqlite', 'postgres', 'redis', 'nftables', 'iptables', 'dnsmasq', 'unbound', 'ssh', 'tmux', 'neovim',
    'vim', 'dwm', 'xorg', 'wayland', 'ffmpeg', 'obsidian', 'claude', 'anthropic', 'openai', 'cloudflare', 'kubernetes',
    'zfs', 'btrfs', 'grub', 'kernel', 'cuda', 'vulkan', 'mesa', 'nvidia', 'amd', 'bluetooth', 'alsa', 'jack', 'mpv',
    'playwright', 'chromium', 'firefox', 'flask', 'fastapi', 'react', 'vite', 'typescript', 'javascript', 'bash',
    'zsh', 'fish', 'cron', 'rsync', 'samba', 'jellyfin', 'plex', 'discord', 'telegram', 'binance', 'bybit',
}
ALIASES = {
    'pi-hole': 'pihole', 'pi hole': 'pihole', 'postgresql': 'postgres', 'nodejs': 'node', 'node.js': 'node',
    'js': 'javascript', 'ts': 'typescript', 'k8s': 'kubernetes', 'hypr': 'hyprland', 'claude code': 'claude',
    'llama.cpp': 'llama', 'llama-server': 'llama', 'sshd': 'ssh', 'gh': 'github', 'raspberry': 'raspberry pi',
}
STOP = set('''the this that these those there then they them their what when where which while with without from
into onto over under after before about also only just each every both some any all none not and but for are was were
been being have has had will would could should can may might must did does done use used using user added add fixed
fix made make set got get run ran new old see now one two three first last next back out off yes true false none null
note notes summary decisions open problems files changed what we did how claude code session project topics todo
read write wrote update updated create created remove removed move moved check checked test tests tested build built
instead because since still already again here more most less other another same such like via per its our his her
you your she him who why let lets set sets way ways need needs needed ok fine good bad big small high low long short
file files dir path home root main default config configs script scripts line lines list item items name names type
types value values data text json yaml html css http https www com org net api cli url ids id
january february march april may june july august september october november december monday tuesday wednesday
thursday friday saturday sunday restart reload start stop enable disable install installed settings readme windows
button click menu tab tabs page pages panel dialog window popup toggle option options label title header footer
sidebar screen theme mode view edit save open close show hide raspberry yes no done todo wip ram cpu gpu os ui ux tbd etc
step steps result results error errors warning issue issues problem fix fixes bug bugs change changes review
using works work working output input case cases example examples reason reasons plan plans idea ideas goal goals
today tomorrow yesterday please thanks hello sure maybe actually note context decision decided found tried'''.split())
HOME = os.path.expanduser('~') + '/'
FOLD_KEEP = {'ss', 'us', 'js', 'os', 'css', 'gnus', 'bus'}
TLDS = {'com', 'net', 'org', 'io', 'dev', 'lan', 'local', 'home', 'se', 'me', 'ai', 'app', 'xyz', 'co', 'tv',
        'cloud', 'info', 'uk', 'de', 'eu', 'arpa', 'internal'}
CMD_HEADS = {'git', 'docker', 'systemctl', 'journalctl', 'emerge', 'cargo', 'npm', 'pip', 'python3', 'pacman',
             'ssh', 'curl', 'rsync', 'nft', 'ip', 'sudo', 'make', 'kubectl', 'pihole', 'tmux', 'gh', 'wg'}

HOST_RE = re.compile(r'(?<![\w/@.-])((?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,10})(?![\w-])', re.I)
PORT_RE = re.compile(r'(?:\bport\s+|[\w\]\)]:)(\d{2,5})\b', re.I)
EXT_RE = re.compile(r'\.(?:md|py|sh|json|toml|yaml|yml|txt|conf|cfg|rs|ts|js|html|css|lock|log)$', re.I)
CAP_RE = re.compile(r'\b([A-Z][A-Za-z0-9]*(?:[.+#-][A-Za-z0-9]+)*)\b')
TICK_RE = re.compile(r'`([^`\n]{2,80})`')
PATH_RE = re.compile(r'^(?:~|\.{0,2})?/?[\w.@+-]+(?:/[\w.@+*-]+)+/?$|^~/[\w./@+-]+$')


def canon_path(p: str) -> str:
    p = p.strip().rstrip('/')
    for pre in (HOME, '~/', './'):
        if p.startswith(pre):
            p = p[len(pre):]
    _h = HOME.rstrip('/')
    p = p.removeprefix(_h).lstrip('/') if p.startswith(_h) else p
    return p or '/'


def norm(s: str) -> str:
    s = s.strip().lower().strip('.,;:()[]"\'')
    return ALIASES.get(s, s)


def cmd_entity(span: str):
    parts = span.split()
    head = parts[0].removeprefix('sudo ') if parts else ''
    if head == 'sudo' and len(parts) > 1:
        parts = parts[1:]
        head = parts[0]
    if head in CMD_HEADS and len(parts) > 1 and re.match(r'^[a-z][\w-]*$', parts[1]):
        return f'{head} {parts[1]}'
    return None


def extract(note: dict, body: str, caps: dict | None = None) -> dict[str, tuple[str, str]]:
    """Return {id: (type, label)} for one note. Plain capitalized words go to `caps` as {low: [label, mid, start]}."""
    ents: dict[str, tuple[str, str]] = {}
    caps = caps if caps is not None else {}

    def add(kind, label, key=None):
        key = key or norm(label)
        if key and key not in STOP and len(key) > 1:
            ents.setdefault(f'{kind}:{key}', (kind, label))

    for t in note['topics']:
        add('topic', t, t.strip().lower())
    if note['project']:
        add('project', note['project'], note['project'].strip().lower())
    for f in note['files']:
        f = f.split()[0] if f.split() else f
        if PATH_RE.match(f):
            add('file', f, canon_path(f))
    # drop the frontmatter-ish intro line (links, paths) from free-text mining
    text = re.sub(r'\[\[[^\]]*\]\]', ' ', body)
    for span in TICK_RE.findall(text):
        span = span.strip()
        c = cmd_entity(span)
        if c:
            add('command', c)
        elif PATH_RE.match(span) and ('/' in span) and not span.startswith('http'):
            add('file', span, canon_path(span))
        elif re.match(r'^[A-Za-z][\w.-]{1,30}$', span) and (span.lower() in KNOWN or span.lower() in ALIASES):
            add('tech', norm(span))
    for h in HOST_RE.findall(text):
        h = h.lower()
        if h.rsplit('.', 1)[1] in TLDS and not h.startswith('www.'):
            add('host', h)
    for p in PORT_RE.findall(text):
        if 1 <= int(p) <= 65535 and int(p) not in (80, 443) or p in ('80', '443'):
            add('port', f'port {p}', p)
    low = text.lower()
    for k in KNOWN:
        if re.search(rf'(?<![\w/.-]){re.escape(k)}(?![\w-])', low):
            add('tech', k)
    for a, k in ALIASES.items():
        if k in KNOWN and re.search(rf'(?<![\w/.-]){re.escape(a)}(?![\w-])', low):
            add('tech', k)
    for line in text.splitlines():
        for m in CAP_RE.finditer(line):
            w = m.group(1)
            start = m.start() == 0 or line[:m.start()].rstrip().endswith(('.', '!', '?', ':', '-', '*', '#'))
            camel = bool(re.search(r'[a-z][A-Z]|\d', w)) or (w.isupper() and len(w) >= 2)
            if w.lower() in STOP or len(w) < 3:
                continue
            if camel:
                if EXT_RE.search(w):
                    add('file', w, w.lower())
                else:
                    add('tech', w)
            else:
                c = caps.setdefault(w.lower(), [w, 0, 0])
                c[2 if start else 1] += 1
    return ents


def note_id(n: dict) -> str:
    m = re.search(r'session:\s*"?([0-9a-f]{8})', n['path'].read_text()[:600])
    return m.group(1) if m else n['path'].stem[-8:]


def fold(key: str) -> str:
    k = re.sub(r'[\s_-]+', '', key.lower())
    if len(k) > 4 and k.endswith('ies'):
        return k[:-3] + 'y'
    if len(k) > 4 and k.endswith('s') and not k.endswith(('ss', 'us', 'is')):
        return k[:-1]
    return k


def postprocess(per_note: dict) -> dict:
    """Global cleanup: cap-word filter, path collapse, alias/case/plural merge."""
    # 1. capitalized words: keep only if mostly mid-sentence across the vault
    tot = {}
    for ents, caps in per_note.values():
        for w, (lab, mid, st) in caps.items():
            t = tot.setdefault(w, [lab, 0, 0])
            t[1] += mid
            t[2] += st
    named = set()
    for ents, _ in per_note.values():
        named |= {k.split(':', 1)[1] for k in ents if k.split(':', 1)[0] in ('topic', 'project', 'host')}
    okcap = {w for w, (lab, mid, st) in tot.items()
             if w not in STOP and mid >= 2 and mid >= st and (mid / (mid + st) >= 0.5)}
    okcap |= {w for w in tot if w in KNOWN or w in named}
    out = {}
    for nid, (ents, caps) in per_note.items():
        e = dict(ents)
        for w, (lab, mid, st) in caps.items():
            if EXT_RE.search(w):
                e.setdefault(f'file:{w}', ['file', lab])
            elif w in okcap and w not in STOP and (mid or w in KNOWN or w in named):
                e.setdefault(f'tech:{w}', ['tech', lab])
        out[nid] = e
    # 2. file paths: collapse variants sharing a basename into the longest when all are suffixes of it
    paths = defaultdict(set)
    for ents in out.values():
        for k in ents:
            if k.startswith('file:'):
                p = k[5:]
                paths[p.rsplit('/', 1)[-1]].add(p)
    remap = {}
    for b, ps in paths.items():
        longest = max(ps, key=len)
        if all(p == longest or longest.endswith('/' + p) for p in ps):
            for p in ps:
                remap[f'file:{p}'] = f'file:{longest}'
    # 3. alias merge by folded key within kind; canonical = most frequent variant
    freq = Counter()
    for ents in out.values():
        for k in {remap.get(k, k) for k in ents}:
            freq[k] += 1
    groups = defaultdict(list)
    for k in freq:
        kind, key = k.split(':', 1)
        if kind in ('tech', 'topic', 'project', 'command', 'host'):
            groups[(kind, fold(key))].append(k)
    for ks in groups.values():
        best = max(ks, key=lambda k: (freq[k], -len(k)))
        for k in ks:
            remap[k] = best
    # cross-kind: tech duplicating a project/topic-free name or a file basename is dropped later
    final = {}
    for nid, ents in out.items():
        e = {}
        for k, v in ents.items():
            k2 = remap.get(k, k)
            e.setdefault(k2, v if k2 == k else (k2.split(':', 1)[0], next((ents[x][1] for x in ents if remap.get(x, x) == k2 and x == k2), v[1])))
        final[nid] = e
    return final


def junk(k: str, pfold: set) -> bool:
    kind, key = k.split(':', 1)
    base = key.rsplit('/', 1)[-1] if kind == 'file' else key
    f = fold(base)
    if f in pfold:
        return True
    if kind == 'tech':
        if '+' in key or EXT_RE.search(key):
            return True
        if any(len(p) >= 4 and ((p.startswith(f) and len(p) - len(f) <= 1) or f.startswith(p) and len(f) - len(p) <= 1 or base.startswith(p + '-')) for p in pfold):
            return True
    if kind == 'host' and EXT_RE.search(key):
        return True
    return False


def build(full: bool = False) -> dict:
    bs.STATE_DIR.mkdir(parents=True, exist_ok=True)
    cache = {}
    if not full and CACHE.exists():
        try:
            cache = json.loads(CACHE.read_text())
        except ValueError:
            cache = {}
    new_cache, per_note, meta = {}, {}, {}
    for n in recall.load_notes():
        rel = n['rel']
        mt = n['path'].stat().st_mtime
        nid = note_id(n)
        hit = cache.get(rel)
        if hit and hit['mtime'] == mt and hit.get('v') == 2:
            ents, caps = hit['ents'], hit['caps']
        else:
            body = n['path'].read_text().split('---', 2)[2]
            caps = {}
            ents = {k: list(v) for k, v in extract(n, body, caps).items()}
        new_cache[rel] = {'mtime': mt, 'ents': ents, 'caps': caps, 'v': 2}
        per_note[nid] = (ents, caps)
        meta[nid] = {'day': n['day'], 'project': n['project'], 'title': n['title'], 'rel': rel}
    CACHE.write_text(json.dumps(new_cache))

    per_note = postprocess(per_note)
    seen = defaultdict(set)
    info = {}
    for nid, ents in per_note.items():
        for k, (kind, label) in ents.items():
            seen[k].add(nid)
            info[k] = (kind, label)
    pfold = {fold(k.split(':', 1)[1]) for k in info if k.startswith('project:')}
    keep = {k for k, s in seen.items()
            if (len(s) >= 2 or info[k][0] in ('topic', 'project'))
            and not (info[k][0] in ('tech', 'file', 'host') and junk(k, pfold))}
    notes_map = {k: sorted(seen[k]) for k in keep}
    edges = Counter()
    for nid, ents in per_note.items():
        ks = sorted((k for k in ents if k in keep), key=lambda k: (-len(seen[k]), k))[:MAX_PER_NOTE]
        for i, a in enumerate(ks):
            for b in ks[i + 1:]:
                edges[tuple(sorted((a, b)))] += 1
    out = {
        'nodes': sorted(({'id': k, 'type': info[k][0], 'label': info[k][1], 'count': len(seen[k])} for k in keep),
                        key=lambda x: (-x['count'], x['id'])),
        'edges': [{'a': a, 'b': b, 'w': w} for (a, b), w in edges.most_common()
                  if w >= 2 or a.startswith('project:') or b.startswith('project:')],
        'notes': notes_map,
        'meta': meta,
    }
    GRAPH.write_text(json.dumps(out))
    return out


def load() -> dict:
    if not GRAPH.exists():
        return build()
    return json.loads(GRAPH.read_text())


def graph_json(limit: int = 150) -> dict:
    g = load()
    nodes = g['nodes'][:limit]
    ids = {n['id'] for n in nodes}
    edges = [e for e in g['edges'] if e['a'] in ids and e['b'] in ids and e['w'] >= 1]
    return {'nodes': nodes, 'edges': edges[:limit * 4],
            'notes': {k: v for k, v in g['notes'].items() if k in ids}}


def find(g: dict, q: str):
    q = norm(q)
    nodes = g['nodes']
    exact = [n for n in nodes if norm(n['label']) == q or n['id'].split(':', 1)[1] == q]
    if exact:
        return max(exact, key=lambda n: n['count'])
    sub = [n for n in nodes if q in n['id'].split(':', 1)[1] or q in n['label'].lower()]
    if sub:
        return max(sub, key=lambda n: (n['count'], -len(n['label'])))
    names = {n['id'].split(':', 1)[1]: n for n in nodes}
    cm = get_close_matches(q, list(names), n=1, cutoff=0.6)
    return names[cm[0]] if cm else None


def neighbours(g: dict, nid: str, top: int = 5):
    out = []
    for e in g['edges']:
        if e['a'] == nid:
            out.append((e['w'], e['b']))
        elif e['b'] == nid:
            out.append((e['w'], e['a']))
    out.sort(key=lambda x: (-x[0], x[1]))
    lab = {n['id']: n for n in g['nodes']}
    return [(w, lab[k]) for w, k in out if k in lab][:top]


def snippet(rec: dict, node: dict) -> str:
    """One line from the note that mentions the entity."""
    key = node['id'].split(':', 1)[1]
    needles = {key, norm(node['label'])}
    for src in (rec['decisions'], rec['did'], rec['open']):
        for line in src:
            if any(x in line.lower() for x in needles):
                return line
    if any(x in rec['summary'].lower() for x in needles):
        return re.split(r'(?<=[.!?])\s', rec['summary'], maxsplit=1)[0]
    return rec['title']


def cmd_why(q: str) -> None:
    g = load()
    node = find(g, q)
    if not node:
        print(f'no entity matches {q!r}')
        return
    ids = set(g['notes'].get(node['id'], []))
    recs = {}
    for n in recall.load_notes():
        nid = note_id(n)
        if nid in ids:
            recs[nid] = n
    rows = sorted(recs.items(), key=lambda kv: kv[1]['day'])
    print(f'{node["label"]} [{node["type"]}] in {len(rows)} notes')
    shown = rows[-18:]
    if len(rows) > len(shown):
        print(f'  ... {len(rows) - len(shown)} earlier')
    for nid, r in shown:
        print(f'{r["day"]} {nid} {r["project"][:10]:<10} {snippet(r, node)[:100]}')
    rel = neighbours(g, node['id'])
    if rel:
        print('related: ' + ', '.join(f'{n["label"]}({w})' for w, n in rel))


def cmd_related(q: str) -> None:
    g = load()
    node = find(g, q)
    if not node:
        print(f'no entity matches {q!r}')
        return
    print(f'{node["label"]} [{node["type"]}] x{node["count"]}')
    for w, n in neighbours(g, node['id'], 20):
        print(f'{w:>3}  {n["label"]} [{n["type"]}]')


def cmd_graph() -> None:
    g = load()
    meta, nodes = g['meta'], {n['id']: n for n in g['nodes']}
    by_proj = defaultdict(Counter)
    ent_notes = defaultdict(lambda: defaultdict(list))
    for k, nids in g['notes'].items():
        if k.startswith('project:'):
            continue
        for nid in nids:
            p = meta[nid]['project']
            by_proj[p][k] += 1
            ent_notes[p][k].append(nid)
    lines = ['---', 'title: "Graph"', '---', '# Project knowledge graph', '',
             'Top entities per project. Generated by graph.py.', '']
    for p in sorted(by_proj):
        lines.append(f'## [[{p}/{p}|{p}]]')
        top = [(k, c) for k, c in by_proj[p].most_common() if c >= 2 or nodes[k]['type'] == 'topic'][:12]
        for k, c in top:
            n = nodes[k]
            if n['type'] == 'topic':
                head = f'[[Topics/{n["label"]}|{n["label"]}]]'
            else:
                head = f'**{n["label"]}**'
            recent = sorted(ent_notes[p][k], key=lambda i: meta[i]['day'])[-3:]
            links = ', '.join(f'[[{meta[i]["rel"][:-3]}|{meta[i]["day"]}]]' for i in recent)
            lines.append(f'- {head} ({c}) {n["type"]}: {links}')
        lines.append('')
    out = bs.VAULT / 'Insights'
    out.mkdir(exist_ok=True)
    (out / 'Graph.md').write_text('\n'.join(lines))
    print(f'Insights/Graph.md: {len(by_proj)} projects')


def main(argv=None) -> int:
    a = list(sys.argv[1:] if argv is None else argv)
    if not a:
        print(__doc__)
        return 1
    cmd, rest = a[0], ' '.join(a[1:])
    if cmd == 'build':
        g = build(full='--full' in a)
        print(f'graph: {len(g["nodes"])} nodes, {len(g["edges"])} edges, {len(g["meta"])} notes')
    elif cmd in ('why', 'related') and rest:
        (cmd_why if cmd == 'why' else cmd_related)(rest)
    elif cmd == 'graph':
        build()
        cmd_graph()
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
