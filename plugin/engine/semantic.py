#!/usr/bin/env python3
"""Hybrid search: reciprocal-rank fusion of FTS5/bm25 keywords and embedding cosine.

  semantic.py search QUERY [-n 5] [--project P]
  semantic.py status
  semantic.py warm            embed every uncached note (background job)

Degrades to TF-IDF vectors when the venv or embeddings are missing. Search never embeds notes
(cache read only); only the query is embedded. `warm` fills the cache.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path

import brain_sync as bs

PREFIX = 'Represent this sentence for searching relevant passages: '
RRF_K = 60
RECENCY = 0.0015            # max boost for the newest note (RRF scores top out near 0.033)
SEM_MIN = float(os.environ.get('BRAIN_SEM_MIN', 0.60))     # absolute cosine floor for sem-only hits (bge-small)
SEM_BAND = 0.06             # sem-only hit must be within this of the top cosine
SEM_SURE = 0.72             # cosine this high needs no lexical overlap
SEM_TOP = 0.64              # a sem-only hit this high AND in the top cluster needs no lexical overlap
SEM_CAP = 2                 # max sem-only hits per query
PROJ_BOOST = 1.3            # RRF multiplier: hit project == cwd project
PROJ_PENALTY = 0.75         # RRF multiplier: other project, when a keyword hit exists
TFIDF_MIN = float(os.environ.get('BRAIN_TFIDF_MIN', 0.2))  # floor for the TF-IDF fallback
POOL = 20


def _entries() -> dict:
    try:
        return {k: e for k, e in bs.load_state()['sessions'].items() if e.get('note')}
    except Exception:
        return {}


def _cached_vectors(entries: dict) -> tuple[dict[str, list[float]], int]:
    """({note path: vector} from the cache only, total notes). No model run."""
    try:
        cache = json.loads(bs.EMBED_CACHE.read_text())
    except (OSError, ValueError):
        cache = {}
    out, total = {}, 0
    for entry in entries.values():
        path = Path(entry.get('note', ''))
        if not path.exists():
            continue
        total += 1
        try:
            h = hashlib.sha1(bs.note_text(path).encode()).hexdigest()
        except OSError:
            continue
        if h in cache:
            out[str(path)] = cache[h]
    return out, total


def _embed_query(query: str) -> list[float] | None:
    if not bs.VENV_PYTHON.exists():
        return None
    try:
        proc = subprocess.run([str(bs.VENV_PYTHON), str(Path(bs.__file__).parent / 'embed.py')], input=json.dumps([PREFIX + query]),
                              capture_output=True, text=True, timeout=120,
                              env={**os.environ, 'BRAIN_EMBED_CACHE': str(bs.STATE_DIR / 'models')})
        return json.loads(proc.stdout)[0] if proc.returncode == 0 else None
    except Exception:
        return None


def _tfidf_rank(query: str, entries: dict) -> list[tuple[str, float]]:
    try:
        vectors = bs.note_vectors(entries)
    except Exception:
        return []
    words = [w for w in bs.WORD.findall(query.lower()) if w not in bs.STOP]
    if not words:
        return []
    q = {w: 1 + math.log(words.count(w)) for w in set(words)}
    norm = math.sqrt(sum(x * x for x in q.values())) or 1
    scored = []
    for sid, vec in vectors.items():
        score = sum(x * vec.get(w, 0.0) for w, x in q.items()) / norm
        if score >= TFIDF_MIN:
            scored.append((entries[sid]['note'], score))
    return sorted(scored, key=lambda t: -t[1])


def _sem_rank(query: str, entries: dict) -> list[tuple[str, float]]:
    """[(note path, score)] best first, already past the sem-only floor."""
    _sem_rank.cosine = False
    vectors, _ = _cached_vectors(entries)
    q = _embed_query(query) if vectors else None
    if q is None:
        return _tfidf_rank(query, entries)
    _sem_rank.cosine = True
    scored = [(p, sum(a * b for a, b in zip(q, v))) for p, v in vectors.items()]
    return sorted(((p, s) for p, s in scored if s >= SEM_MIN), key=lambda t: -t[1])


GENERIC = set('fix fixes fixing bug issue issues problem work working help get got make making build built'.split())


def _stem(w: str) -> str:
    return re.sub(r'(ing|ed|es|s|er|ly)$', '', w) if len(w) > 4 else w


def _cwd_project() -> str | None:
    cwd = os.environ.get('CLAUDE_PROJECT_DIR') or os.getcwd()
    try:
        name = bs.pretty_project(cwd)
    except Exception:
        return None
    return None if name == 'General' else name.lower()


_TOK = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
RARE_IDF = 3.0     # stem in <= ~6 notes of 166: one match is enough evidence
TITLE_IDF = 1.5    # stem in <= ~35 notes: a title match alone is enough
TOPIC_IDF = 2.0    # stem in <= ~22 notes: a topic match alone is enough
SPREAD_IDF = 4.0   # body-only matches must add up to this much idf
_LEX: dict = {}


def _stems(text: str) -> set[str]:
    out = set()
    for t in _TOK.findall(text.lower()):
        for w in ([t, t.replace('-', '')] + t.split('-')) if '-' in t else [t]:
            if len(w) >= 2 and w not in bs.STOP:
                out.add(_stem(w))
    return out


def _lex_index(notes: list[dict]) -> tuple[dict, dict]:
    """({rel: (title stems, topic stems, body stems)}, {stem: idf}), cached per note set."""
    key = tuple(n['rel'] for n in notes)
    if _LEX.get('key') != key:
        docs, df = {}, {}
        for n in notes:
            t = _stems(n['title'])
            tp = _stems(' '.join(map(str, n['topics'])))
            body = _stems(' '.join([n['summary'], ' '.join(map(str, n['decisions'])), ' '.join(map(str, n['open'])),
                                    ' '.join(map(str, n['did']))]))
            docs[n['rel']] = (t, tp, body)
            for w in t | tp | body:
                df[w] = df.get(w, 0) + 1
        N = len(notes)
        _LEX.update(key=key, docs=docs, idf={w: math.log((N + 1) / (d + 0.5)) for w, d in df.items()}, n=N)
    return _LEX['docs'], _LEX['idf']


def _evidence(query: str, notes: list[dict]) -> dict[str, float]:
    """{rel: score} for notes with enough lexical evidence. Rare stems and title/topic hits weigh most."""
    docs, idf = _lex_index(notes)
    qs = _stems(' '.join(w for w in _TOK.findall(query.lower()) if w not in GENERIC))
    if not qs:
        return {}
    unknown = math.log((_LEX['n'] + 1) / 0.5)
    out = {}
    for rel, (t, tp, body) in docs.items():
        score, hit, ok, raw = 0.0, 0, False, 0.0
        for w in qs:
            i = idf.get(w, unknown)
            mult = 3.0 if w in t else 2.0 if w in tp else 0.6 if w in body else 0.0
            if not mult:
                continue
            hit += 1
            score += i * mult
            raw += i
            if (i >= RARE_IDF and (len(qs) == 1 or w in t or w in tp)) or (w in t and i >= TITLE_IDF) or (w in tp and i >= TOPIC_IDF):
                ok = True
        if hit and (ok or (hit >= min(len(qs), 2) and raw >= SPREAD_IDF)):
            out[rel] = score * (1 + 0.5 * (hit - 1))
    return out


def _lex_rank(query: str, notes: list[dict], project: str | None) -> list[str]:
    ev = _evidence(query, notes)
    by = {n['rel']: n for n in notes}
    rels = [r for r in ev if not project or by[r]['project'].lower() == project.lower()]
    return sorted(rels, key=lambda r: (-ev[r], r))[:POOL]


def hybrid(query: str, n: int = 5, project: str | None = None) -> list[dict]:
    """Notes (recall.load_notes shape) plus score and why ('kw', 'sem', 'both'). Never raises."""
    try:
        import recall
        notes = recall.load_notes()
        by_rel = {n_['rel']: n_ for n_ in notes}
        by_path = {str(n_['path']): n_ for n_ in notes}
        kw = _lex_rank(query, notes, project)
        ranked = _sem_rank(query, _entries())
        cosine = getattr(_sem_rank, 'cosine', False)
        top = ranked[0][1] if ranked else 0.0
        kwset = set(kw)
        lexok = set(_evidence(query, notes))
        sem, sem_only = [], 0
        for p, s in ranked[:POOL]:
            note = by_path.get(p)
            if not note or (project and note['project'].lower() != project.lower()):
                continue
            if cosine and note['rel'] not in kwset:
                if s < top - SEM_BAND or s < SEM_MIN:
                    continue
                if s < SEM_SURE and note['rel'] not in lexok and not (s >= SEM_TOP and s >= top - 0.015):
                    continue
                if sem_only >= SEM_CAP:
                    continue
                sem_only += 1
            sem.append(note['rel'])
        score: dict[str, float] = {}
        for ranking in (kw, sem):
            for i, rel in enumerate(ranking):
                score[rel] = score.get(rel, 0.0) + 1.0 / (RRF_K + i + 1)
        cwd_proj = None if project else _cwd_project()
        if cwd_proj:
            for rel in score:
                if by_rel[rel]['project'].lower() == cwd_proj:
                    score[rel] *= PROJ_BOOST
                elif kw:
                    score[rel] *= PROJ_PENALTY
        days = sorted({by_rel[r]['day'] for r in score})
        for rel in score:
            frac = days.index(by_rel[rel]['day']) / max(1, len(days) - 1) if len(days) > 1 else 0.0
            score[rel] += RECENCY * frac
        out = []
        for rel, s in sorted(score.items(), key=lambda t: (-t[1], t[0]))[:n]:
            note = dict(by_rel[rel])
            note['score'] = round(s, 5)
            note['why'] = 'both' if rel in kw and rel in sem else 'kw' if rel in kw else 'sem'
            out.append(note)
        return out
    except Exception:
        return []


def embed_status() -> str:
    entries = _entries()
    vectors, total = _cached_vectors(entries)
    venv = bs.VENV_PYTHON.exists()
    models = bs.STATE_DIR / 'models'
    model = models.exists() and any(models.iterdir())
    lines = [f'venv: {"yes" if venv else "no"} ({bs.VENV_PYTHON})',
             f'model cached: {"yes" if model else "no"} ({models})',
             f'notes embedded: {len(vectors)} / {total}',
             f'mode: {"embeddings" if venv and vectors else "tfidf fallback"}']
    text = '\n'.join(lines)
    print(text)
    return text


def warm() -> int:
    """Embed every uncached note. Returns the embedded count (0 when no venv or failure)."""
    try:
        vectors = bs.note_embeddings(_entries())
    except Exception as e:
        print(f'warm failed: {e}', file=sys.stderr)
        return 0
    n = len(vectors or {})
    print(f'embedded {n} notes' if vectors is not None else 'no venv or embed failed')
    return n


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog='semantic.py')
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('search')
    s.add_argument('query')
    s.add_argument('-n', type=int, default=5)
    s.add_argument('--project')
    sub.add_parser('status')
    sub.add_parser('warm')
    args = ap.parse_args(argv)
    if args.cmd == 'status':
        embed_status()
    elif args.cmd == 'warm':
        warm()
    else:
        import store
        hits = hybrid(args.query, args.n, args.project)
        if not hits:
            print('no matching notes')
        for h in hits:
            first = re.split(r'(?<=[.!?])\s', h['summary'], maxsplit=1)[0][:80]
            print(f'{store.note_id(h["rel"])} {h["why"]:4} {h["score"]:.4f} {h["day"]} {h["project"]} | {h["title"]} — {first}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
