#!/usr/bin/env python3
"""recall: token-cheap memory over the bh-sync vault.

Claude reads one-paragraph digests of past sessions, never whole notes. Stdlib only, no model load,
so a hook costs about 50 ms. Index is built from the Record notes on every call (a few hundred small files).

  recall.py search QUERY [-n 5] [--project P] [--full]        id index of the best matches (--full: digests)
  recall.py touched PATH [-n 10]                              which sessions read or edited a path (events.db, no model)
  recall.py get ID [--raw]                                    digest (or whole note) for one id from search
  recall.py hook-prompt                                       UserPromptSubmit hook: inject 1-2 digests only on a strong match
  recall.py where QUERY [-n 12]                               symbol or path lookup: file:line, no Read/Grep output
  recall.py curate [--apply]                                  find duplicate/contradicting decisions and stale open items
  recall.py why|related THING / graph                         knowledge graph: history of an entity, neighbours, Insights/Graph.md
  recall.py items [--project P] / done|drop|reopen ID / sync  open-item tracker with auto-close
  recall.py sem status|warm|search Q                          hybrid semantic search tools
  recall.py explain TARGET                                    what the PreToolUse pre-flight hook would inject
  recall.py hook-precompact                                   PreCompact hook: summarize the live session first
  recall.py hook-start                                        SessionStart hook: tiny map of this project (about 250 tokens)
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from pathlib import Path

import bh_sync as bs

STOP = set('the and for with from that this was were into then than also when what which have has had not but you your are '
           'can could would should will just now how why who its it is be to of in on at as or an a do does did i me my we '
           'use make get let lets please want need know like see look run add fix try done about there their them they '
           'file files code thing things one two some any all out up so if no yes ok'.split())
TOKEN = re.compile(r'[a-z][a-z0-9+#.-]{2,}')
MIN_COVER = float(os.environ.get('BH_RECALL_COVER', 0.45))  # share of the query's rarity mass a note must match
MIN_TERMS = 2
HOOK_MAX = 1
HOOK_CHARS = 240
START_NOTES = 3


def stem(word: str) -> str:
    word = word.strip('.-')
    for suffix in ('ing', 'ed', 'es', 's'):
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            word = word[:-len(suffix)]
            break
    return word[:-1] if len(word) > 4 and word.endswith('e') else word


def tokens(text: str) -> list[str]:
    return [stem(w) for w in TOKEN.findall(text.lower()) if w not in STOP]


def sections(body: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {'': []}
    key = ''
    for line in body.splitlines():
        if line.startswith('## '):
            key = line[3:].strip().lower()
            out[key] = []
        else:
            out.setdefault(key, []).append(line)
    return out


def bullets(lines: list[str]) -> list[str]:
    return [l[2:].strip() for l in lines if l.startswith('- ')]


def load_notes() -> list[dict]:
    notes = []
    for path in VAULT_RECORDS():
        try:
            text = path.read_text()
        except OSError:
            continue
        if not text.startswith('---'):
            continue
        _, front_text, body = text.split('---', 2)
        front = {}
        for line in front_text.strip().splitlines():
            key, _, value = line.partition(': ')
            try:
                front[key] = json.loads(value)
            except ValueError:
                front[key] = value
        sec = sections(body)
        summary = ' '.join(sec.get('summary', [])).strip()
        decisions, did, opened = bullets(sec.get('decisions', [])), bullets(sec.get('what we did', [])), bullets(sec.get('open', []))
        facts = bullets(sec.get('key facts', []))
        title = str(front.get('title', path.stem)).removeprefix('Record: ')
        files = {f.strip('`').replace('~/', '') for f in bullets(sec.get('files changed', [])) if f.startswith('`')}
        notes.append({
            'files': files, 'path': path, 'rel': path.relative_to(bs.VAULT).as_posix(), 'title': title, 'project': front.get('project', ''),
            'day': str(front.get('started', ''))[:10], 'topics': front.get('topics') or [], 'summary': summary,
            'decisions': decisions, 'open': opened, 'did': did, 'facts': facts,
            'ended': str(front.get('ended', '')),
        })
    return notes


def VAULT_RECORDS():
    return sorted(bs.VAULT.glob('*/Record - *.md'))


def digest(note: dict, chars: int) -> str:
    """One paragraph: title, first summary sentence(s), top decision, top open item. Trimmed to `chars`."""
    first = re.split(r'(?<=[.!?])\s', note['summary'], maxsplit=1)[0]
    parts = [f'[{note["day"]} {note["project"]}] {note["title"]}: {first}']
    if note['decisions']:
        parts.append('Decided: ' + note['decisions'][0])
    if note['open']:
        parts.append('Open: ' + note['open'][0])
    if note.get('facts'):
        parts.append('Facts: ' + '; '.join(note['facts'][:4]))
    text = ' '.join(parts)
    if len(text) > chars:
        text = text[:chars].rsplit(' ', 1)[0] + '…'
    return f'{text} ({note["rel"]})'


def rank(query: str, notes: list[dict], project: str | None = None, strict: bool = False) -> list[tuple[float, int, dict]]:
    q = set(tokens(query))
    if not q or not notes:
        return []
    why = bool(WHY.search(query))
    docs = []
    for n in notes:
        weighted = {}
        for w in tokens(n['title']):
            weighted[w] = max(weighted.get(w, 0), 3.0)
        for w in tokens(' '.join(n['topics'])):
            weighted[w] = max(weighted.get(w, 0), 2.0)
        for w in tokens(' '.join([n['summary']] + n['did'])):
            weighted[w] = max(weighted.get(w, 0), 1.0)
        for w in tokens(' '.join(n.get('facts', []))):
            weighted[w] = max(weighted.get(w, 0), 2.0)
        for w in tokens(' '.join(n['decisions'] + n['open'])):
            weighted[w] = max(weighted.get(w, 0), 3.0 if why else 2.0)
        docs.append(weighted)
    df = {w: sum(1 for d in docs if w in d) for w in q}
    idf = {w: math.log(1 + len(docs) / (1 + df[w])) for w in q}
    total = sum(idf.values()) or 1.0
    scored = []
    for n, d in zip(notes, docs):
        hit = [w for w in q if w in d]
        if not hit:
            continue
        cover = sum(idf[w] for w in hit) / total
        weight = sum(idf[w] * d[w] for w in hit) / (total * 3.0)
        score = 0.7 * cover + 0.3 * weight
        if project and n['project'].lower() == project.lower():
            score *= 1.15
        scored.append((score, len(hit), cover, n))
    scored.sort(key=lambda t: (-t[0], t[3]['ended']))
    need = 0.55 if strict else MIN_COVER
    return [(s, h, n) for s, h, c, n in scored if h >= (MIN_TERMS if strict else 1) and (c >= need or h >= 3 and c >= need * 0.8)]


WHY = re.compile(r'\\b(why|decid\\w*|chose|chosen|pick\\w*|instead of|reason)\\b', re.I)
PATHLIKE = re.compile(r'[\w.~/-]*[\w-]\.[A-Za-z0-9]{1,5}\b|[\w.~-]+/[\w./-]+')


def match_files(prompt: str, notes: list[dict]) -> list[dict]:
    """Notes that changed a file the prompt names (full path, or a basename of 5+ characters)."""
    names = {m.group(0).replace('~/', '').strip('./') for m in PATHLIKE.finditer(prompt)}
    names = {n for n in names if len(n) >= 5}
    if not names:
        return []
    hits = []
    for n in notes:
        if any(f == name or f.endswith('/' + name) or ('/' not in name and f.rsplit('/', 1)[-1] == name) for f in n['files'] for name in names):
            hits.append(n)
    return sorted(hits, key=lambda n: n['ended'], reverse=True)


def semantic(query: str, notes: list[dict], at: float = 0.68, top: int = 3) -> list[dict]:
    """Embedding fallback when keywords miss. Loads the model (about 1 s), so only the explicit search uses it."""
    import subprocess
    entries = {k: e for k, e in bs.load_state()['sessions'].items() if e.get('note')}
    vectors = bs.note_embeddings(entries)
    if not vectors or not bs.VENV_PYTHON.exists():
        return []
    proc = subprocess.run([str(bs.VENV_PYTHON), str(Path(bs.__file__).parent / 'embed.py')], input=json.dumps(['Represent this sentence for searching relevant passages: ' + query]),
                          capture_output=True, text=True, timeout=120, env={**os.environ, 'BH_EMBED_CACHE': str(bs.STATE_DIR / 'models')})
    if proc.returncode != 0:
        return []
    q = json.loads(proc.stdout)[0]
    by_path = {str(n['path']): n for n in notes}
    scored = sorted(((sum(a * b for a, b in zip(q, vec)), entries[sid]['note']) for sid, vec in vectors.items()), reverse=True)
    return [by_path[p] for score, p in scored[:top] if score >= at and p in by_path]


RECENT_WORDS = {'last', 'latest', 'recent', 'previous', 'prev', 'past', 'session', 'sessions', 'yesterday', 'today', 'what', 'did', 'we', 'do', 'work', 'worked', 'on', 'the', 'was', 'check'}


def correct(query: str, notes: list[dict]) -> str:
    """Swap query words missing from the vault for their closest vocab word (typo fallback)."""
    import difflib
    vocab = set()
    for n in notes:
        vocab.update(tokens(' '.join([n['title'], *n['topics'], n['summary'], *n['did'], *n['decisions'], *n.get('facts', []), *n['open']])))
    out = []
    for w in re.findall(r'[A-Za-z0-9_.-]+', query):
        t = tokens(w)
        if not t or t[0] in vocab:
            out.append(w)
            continue
        near = difflib.get_close_matches(t[0], vocab, n=1, cutoff=0.8)
        out.append(near[0] if near else w)
    return ' '.join(out)


def index_line(note: dict) -> str:
    """Progressive disclosure: id, date, project, title, a short lead. `recall.py get ID` for the digest."""
    import store
    first = re.split(r'(?<=[.!?])\s', note['summary'], maxsplit=1)[0]
    lead = first if len(first) <= 80 else first[:80].rsplit(' ', 1)[0] + '…'
    return f'{store.note_id(note["rel"])} {note["day"]} {note["project"]} | {note["title"]} — {lead}'


def cmd_search(args) -> None:
    import store
    notes = load_notes()
    by_rel = {n['rel']: n for n in notes}
    words = re.findall(r'[a-z]+', args.query.lower())
    if words and all(w in RECENT_WORDS for w in words) and not args.project:
        # generic "last session" query: keyword match is noise, return newest notes
        out = sorted(notes, key=lambda n: (n['day'], n['rel']), reverse=True)[:max(args.n, 3)]
    else:
        sem = []
        if not args.no_semantic:
            try:
                import semantic as sm
                sem = [by_rel[h['rel']] for h in sm.hybrid(args.query, args.n, args.project) if h.get('rel') in by_rel]
            except Exception:
                sem = semantic(args.query, notes)
        found = match_files(args.query, notes) + sem + [n for _, _, n in rank(args.query, notes, args.project, strict=True)]
        found += [by_rel[r['rel']] for r in store.search(args.query, args.n, args.project) if r['rel'] in by_rel]
        seen, out = set(), []
        for n in found:
            if n['rel'] not in seen:
                seen.add(n['rel'])
                out.append(n)
        if not out:
            fixed = correct(args.query, notes)
            if fixed.lower() != args.query.lower():
                out = [n for _, _, n in rank(fixed, notes, args.project)]
                out += [by_rel[r['rel']] for r in store.search(fixed, args.n, args.project) if r['rel'] in by_rel]
                if out:
                    print(f'(no exact match, showing closest for: {fixed})')
    if not out:
        print('no matching notes')
        return
    for n in out[:args.n]:
        print('- ' + (digest(n, args.chars) if args.full else index_line(n)))
    if not args.full:
        print('(recall.py get ID for the digest)')


def cmd_get(args) -> None:
    import store
    row = store.get(args.id)
    if not row:
        sys.exit('no note with that id')
    note = next((n for n in load_notes() if n['rel'] == row['rel']), None)
    if args.raw:
        print((bs.VAULT / row['rel']).read_text())
    elif note:
        print(digest(note, args.chars))
        for key, label in (('decisions', 'Decisions'), ('facts', 'Fact'), ('open', 'Open')):
            for item in note[key][:5]:
                print(f'  {label}: {item}')


def log_event(**kw) -> None:
    import time
    try:
        bs.STATE_DIR.mkdir(parents=True, exist_ok=True)
        with (bs.STATE_DIR / 'recall.log').open('a') as f:
            f.write(json.dumps({'t': int(time.time()), **kw}) + '\n')
    except OSError:
        pass


def hook_out(event: str, text: str) -> None:
    log_event(ev='inject', kind='start' if event == 'SessionStart' else 'prompt', chars=len(text))
    print(json.dumps({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': text}}))


def seen_file(session: str) -> Path:
    return bs.STATE_DIR / 'live' / f'{session}.recalled'


def hook_prompt() -> None:
    if os.environ.get(bs.CHILD_ENV):
        return
    data = bs.read_hook()
    prompt = str(data.get('prompt', '')).strip()
    if len(prompt) < 25 or prompt.startswith(('/', '!', '#')) or len(tokens(prompt)) < 3:
        return
    session = str(data.get('session_id', ''))
    seen = set()
    if session:
        try:
            seen = set(seen_file(session).read_text().split('\n'))
        except OSError:
            pass
    project = bs.pretty_project(data.get('cwd') or os.getcwd())
    notes = load_notes()
    ordered = match_files(prompt, notes)[:1] + [n for _, _, n in rank(prompt, notes, project, strict=True)]
    hits, keys = [], set(seen)
    for n in ordered:
        if n['rel'] not in keys and len(hits) < HOOK_MAX:
            keys.add(n['rel'])
            hits.append((0, n))
    if not hits:
        return
    if session:
        seen_file(session).parent.mkdir(parents=True, exist_ok=True)
        with seen_file(session).open('a') as f:
            f.writelines(n['rel'] + '\n' for _, n in hits)
    log_event(ev='prompt', session=session, notes=[n['rel'] for _, n in hits])
    lines = ['Memory (past sessions, may be stale; Read the path for detail):'] + ['- ' + digest(n, HOOK_CHARS) for _, n in hits]
    hook_out('UserPromptSubmit', '\n'.join(lines))


def hook_start() -> None:
    if os.environ.get(bs.CHILD_ENV):
        return
    data = bs.read_hook()
    project = bs.pretty_project(data.get('cwd') or os.getcwd())
    notes = [n for n in load_notes() if n['project'].lower() == project.lower()]
    notes.sort(key=lambda n: n['ended'], reverse=True)
    if not notes:
        return
    recent = notes[:START_NOTES]
    topics: dict[str, int] = {}
    for n in notes:
        for t in n['topics']:
            topics[t] = topics.get(t, 0) + 1
    top = ', '.join(t for t, _ in sorted(topics.items(), key=lambda kv: -kv[1])[:6])
    lines = [f'Memory for {project}: {len(notes)} past sessions. Topics: {top}.',
             'Recent: ' + '; '.join(f'{n["day"]} {n["title"]}' for n in recent) + '.']
    opened = next((n for n in recent if n['open']), None)
    if opened:
        lines.append(f'Open from "{opened["title"]}": {opened["open"][0][:140]}')
    if data.get('source') == 'compact':
        mine = bs.load_state()['sessions'].get(str(data.get('session_id')), {}).get('note')
        cur = next((n for n in notes if str(n['path']) == mine), None)
        if cur:
            lines.append(f'This session so far ({cur["title"]}): ' + cur['summary'][:500])
            lines += ['Decided: ' + d[:200] for d in cur['decisions'][:4]] + ['Fact: ' + f[:200] for f in cur.get('facts', [])[:8]] + ['Open: ' + o[:200] for o in cur['open'][:4]]
    try:
        import insights
        import subprocess
        prefs = insights.recent_prefs(project)
        if prefs:
            lines.append('Your past corrections here: ' + ' | '.join(prefs))
        n_open = sum(len(n['open']) for n in notes)
        if n_open:
            lines.append(f'{n_open} open items across {project} notes: recall.py open --project {project}')
        subprocess.Popen([sys.executable, __file__, 'scan'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         stdin=subprocess.DEVNULL, start_new_session=True)
    except Exception:
        pass
    log_event(ev='start', session=str(data.get('session_id', '')), notes=[n['rel'] for n in recent])
    lines.append('Look up more: use the blackhole MCP tool recall_search with keywords (optional project filter)')
    hook_out('SessionStart', '\n'.join(lines))


def hook_precompact() -> None:
    """Summarize the live session before compaction; hook-start (source=compact) then re-injects decisions and open items."""
    import subprocess
    if os.environ.get(bs.CHILD_ENV):
        return
    data = bs.read_hook()
    transcript = data.get('transcript_path')
    if transcript:
        subprocess.run([sys.executable, str(Path(bs.__file__)), 'summarize', '--transcript', transcript, '--force', '--reason', 'pre-compact'],
                       capture_output=True, timeout=85, stdin=subprocess.DEVNULL)


# Code map: where is a symbol, without Read or Grep output in context.
SYMBOLS = {
    ('.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'): re.compile(r'^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)'),
    ('.py',): re.compile(r'^\s*(?:async\s+)?(?:def|class)\s+(\w+)'),
    ('.rs',): re.compile(r'^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|mod)\s+(\w+)'),
    ('.go',): re.compile(r'^(?:func\s+(?:\([^)]*\)\s*)?|type\s+)(\w+)'),
}


def cmd_touched(args) -> None:
    import sqlite3
    import time
    path = bs.STATE_DIR / 'events.db'
    if not path.exists():
        sys.exit('no events yet')
    db = sqlite3.connect(path)
    rows = db.execute('SELECT t, session, project, tool, target FROM events WHERE target LIKE ? ORDER BY t DESC LIMIT ?',
                      (f'%{args.query}%', args.n)).fetchall()
    if not rows:
        print('nothing touched that')
    sessions = bs.load_state().get('sessions', {})
    import store
    for t, session, project, tool, target in rows:
        note = sessions.get(session, {}).get('note')
        nid = store.note_id(Path(note).relative_to(bs.VAULT).as_posix()) if note and str(note).startswith(str(bs.VAULT)) else '-'
        print(f'{time.strftime("%Y-%m-%d", time.localtime(t))} {project} {tool} {target[:100]} (note {nid})')


def code_index(root: str) -> list[tuple[str, int, str]]:
    import subprocess
    run = subprocess.run(['git', '-C', root, 'ls-files'], capture_output=True, text=True)
    out = []
    for rel in run.stdout.splitlines()[:4000]:
        rx = next((r for exts, r in SYMBOLS.items() if rel.endswith(exts)), None)
        full = Path(root) / rel
        if not rx or not full.is_file() or full.stat().st_size > 400_000:
            continue
        for i, line in enumerate(full.read_text(errors='ignore').splitlines(), 1):
            m = rx.match(line)
            if m:
                out.append((rel, i, m.group(1)))
    return out


def git_root(cwd: str) -> str | None:
    import subprocess
    r = subprocess.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
    return r.stdout.strip() or None


def cmd_where(args) -> None:
    root = git_root(args.cwd or os.getcwd())
    if not root:
        sys.exit('not in a git repo')
    q = [w.lower() for w in re.split(r'[\s,]+', args.query) if w]
    scored = []
    for rel, line, name in code_index(root):
        low = name.lower()
        hit = sum(1 for w in q if w in low or w in rel.lower())
        if hit:
            scored.append((hit * 2 + (low in q), rel, line, name))
    scored.sort(key=lambda t: (-t[0], t[1], t[2]))
    for _, rel, line, name in scored[:args.n]:
        print(f'{rel}:{line} {name}')
    if not scored:
        import difflib
        names = {name.lower(): (rel, line, name) for rel, line, name in code_index(root)}
        for w in q:
            for low in difflib.get_close_matches(w, names, n=args.n, cutoff=0.8):
                rel, line, name = names[low]
                print(f'{rel}:{line} {name}  (closest to "{w}")')
                scored.append(1)
    if not scored:
        print('no symbol match')


def cmd_stats(args) -> None:
    """Injections vs. later Reads of the injected note (reads logged by guard-big-read.py)."""
    log = bs.STATE_DIR / 'recall.log'
    if not log.exists():
        print('no log yet')
        return
    rows = [json.loads(l) for l in log.read_text().splitlines() if l.strip()]
    inj = [r for r in rows if r['ev'] == 'prompt']
    reads = {(r['session'], r['note']) for r in rows if r['ev'] == 'read'}
    opened = sum(1 for r in inj for n in r['notes'] if (r['session'], n) in reads)
    total = sum(len(r['notes']) for r in inj)
    print(f'prompt injections: {total}; opened after: {opened}; session-start injections: {sum(1 for r in rows if r["ev"] == "start")}')
    print_budget(rows)


FIXED_TOKENS = 1200      # MCP tool schemas (~950) + skill/agent/command descriptions (~230), per session
RANGED_READ_TOKENS = 600  # assumed cost of `where` plus a 40-line ranged read, instead of the whole file


def print_budget(rows) -> None:
    """Context tokens the plugin added vs. whole-file reads it blocked. Estimates: chars/4, bytes/4."""
    inj = [r for r in rows if r['ev'] == 'inject']
    nud = [r for r in rows if r['ev'] == 'nudge']
    den = [r for r in rows if r['ev'] == 'deny']
    summ = [r for r in rows if r['ev'] == 'summary']
    sessions = sum(1 for r in inj if r.get('kind') == 'start') or 0
    added = sum(r['chars'] for r in inj) // 4 + sum(r['chars'] for r in nud) // 4 + sessions * FIXED_TOKENS
    saved = sum(max(r['bytes'] // 4 - RANGED_READ_TOKENS, 0) for r in den)
    cost = sum(r.get('cost') or 0 for r in summ)
    print(f'added to context (est.): {added} tokens  [{sessions} sessions x {FIXED_TOKENS} fixed, {sum(r["chars"] for r in inj) // 4} injected, {sum(r["chars"] for r in nud) // 4} nudges]')
    print(f'whole-file reads blocked: {len(den)}; saved (est.): {saved} tokens  [file bytes/4 minus {RANGED_READ_TOKENS} per ranged read]')
    print(f'net context (est.): {saved - added:+d} tokens')
    print(f'session summaries (separate, billed to your usage): {len(summ)} calls, {sum(r.get("in", 0) for r in summ)} in / {sum(r.get("out", 0) for r in summ)} out tokens, ${cost:.4f}')
    print('Not counted: tokens `where` and `delegate` saved elsewhere; blocked reads that would have been re-read from cache every turn.')


def cmd_extra(args) -> None:
    import insights
    c = args.command
    if c == 'scan':
        e, p = insights.scan(full=args.full)
        print(f'errors: {e}; corrections: {p}')
        insights.cmd_export(load_notes())
    elif c == 'export':
        insights.cmd_export(load_notes())
    elif c == 'open':
        insights.cmd_open(load_notes(), args.project, args.n)
    elif c == 'errors':
        insights.cmd_errors(args.query, args.n)
    elif c == 'prefs':
        insights.cmd_prefs(args.project, args.n)
    elif c == 'facts':
        insights.cmd_facts(load_notes())
    elif c == 'week':
        insights.cmd_week(load_notes())


MODULES = {  # command -> (module, leading argv)
    'curate': ('curate', []), 'why': ('graph', ['why']), 'related': ('graph', ['related']), 'graph': ('graph', ['graph']),
    'items': ('tracker', ['items']), 'done': ('tracker', ['done']), 'drop': ('tracker', ['drop']), 'reopen': ('tracker', ['reopen']),
    'sync': ('tracker', ['sync']), 'sem': ('semantic', []), 'explain': ('preflight', ['explain']), 'mood': ('mood', ['mood']),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('search')
    s.add_argument('query')
    s.add_argument('-n', type=int, default=5)
    s.add_argument('--project')
    s.add_argument('--chars', type=int, default=420)
    s.add_argument('--no-semantic', action='store_true')
    s.add_argument('--full', action='store_true', help='old behavior: full digests instead of an id index')
    g = sub.add_parser('get')
    g.add_argument('id')
    g.add_argument('--chars', type=int, default=900)
    g.add_argument('--raw', action='store_true')
    w = sub.add_parser('where')
    w.add_argument('query')
    w.add_argument('-n', type=int, default=12)
    w.add_argument('--cwd')
    sub.add_parser('stats')
    tc = sub.add_parser('touched')
    tc.add_argument('query')
    tc.add_argument('-n', type=int, default=10)
    for name in ('scan', 'open', 'errors', 'prefs', 'facts', 'week', 'export'):
        x = sub.add_parser(name)
        x.add_argument('-n', type=int, default=8)
        x.add_argument('--project')
        x.add_argument('--full', action='store_true')
        if name == 'errors':
            x.add_argument('query')
    for name in ('curate', 'why', 'related', 'graph', 'items', 'done', 'drop', 'reopen', 'sync', 'sem', 'explain', 'mood'):
        x = sub.add_parser(name)
        x.add_argument('rest', nargs=argparse.REMAINDER)
    sub.add_parser('hook-precompact')
    sub.add_parser('hook-prompt')
    sub.add_parser('hook-start')
    if len(sys.argv) > 1 and sys.argv[1] in MODULES:
        import importlib
        mod, pre = MODULES[sys.argv[1]]
        sys.exit(importlib.import_module(mod).main(pre + sys.argv[2:]) or 0)
    args = parser.parse_args()
    extra = {c: (lambda: cmd_extra(args)) for c in ('scan', 'open', 'errors', 'prefs', 'facts', 'week', 'export')}
    {**extra, 'search': lambda: cmd_search(args), 'get': lambda: cmd_get(args), 'touched': lambda: cmd_touched(args), 'where': lambda: cmd_where(args), 'hook-prompt': hook_prompt,
     'stats': lambda: cmd_stats(args), 'hook-start': hook_start, 'hook-precompact': hook_precompact}[args.command]()


if __name__ == '__main__':
    try:
        main()
    except BrokenPipeError:
        pass
