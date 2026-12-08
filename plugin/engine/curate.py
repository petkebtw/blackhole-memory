#!/usr/bin/env python3
"""Autonomous memory curator for the brain-sync vault.

curate           dry run, prints report
curate --apply   writes Insights/Curation-<date>.md, Insights/Curated-Facts.md
                 and STATE_DIR/curated.json. Never touches Record notes.
nightly()        runs apply only if the last run is older than 20h.
"""
from __future__ import annotations

import json
import re
import sys
import time
from datetime import date, datetime
from pathlib import Path

import brain_sync as bs
import recall

JACCARD = 0.5
NORM_JACCARD = 0.45
STALE_DAYS = 30
NIGHTLY_HOURS = 20
NEG = re.compile(r"\b(not|never|no longer|don't|dont|instead of|stop|avoid|drop(?:ped)?|revert(?:ed)?|"
                 r"switch(?:ed)? (?:to|from)|replac(?:ed|e)|rather than|without)\b", re.I)
SWITCH = re.compile(r"\b(?:switch(?:ed)? to|replac(?:ed|e) (?:with|by)|instead of|migrat(?:ed|e) to)\s+`?([\w./+-]+)", re.I)
NUM = re.compile(r'(?<![\w.])\d{2,5}(?![\w.])')
PATH = re.compile(r'(?:~|/)[\w./-]{3,}')


def state_file() -> Path:
    return bs.STATE_DIR / 'curated.json'


def nid(note: dict) -> str:
    return note['rel'].removesuffix('.md')


def tokset(text: str) -> set[str]:
    return set(recall.tokens(text))


def jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def parse_day(s: str) -> date | None:
    try:
        return datetime.strptime(s[:10], '%Y-%m-%d').date()
    except ValueError:
        return None


def by_project(notes: list[dict]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for n in sorted(notes, key=lambda n: (n['day'], n['ended'])):
        out.setdefault(n['project'], []).append(n)
    return out


def find_duplicates(notes: list[dict]) -> list[dict]:
    groups = []
    for proj, ns in by_project(notes).items():
        items = [(nid(n), n['day'], d, tokset(d)) for n in ns for d in n['decisions']]
        parent = list(range(len(items)))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i
        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                if items[i][0] != items[j][0] and (jaccard(items[i][3], items[j][3]) >= JACCARD
                                                   or jaccard(_norm(items[i][3]), _norm(items[j][3])) >= NORM_JACCARD):
                    parent[find(i)] = find(j)
        comp: dict[int, list[int]] = {}
        for i in range(len(items)):
            comp.setdefault(find(i), []).append(i)
        for idxs in comp.values():
            if len(idxs) > 1 and len({items[i][0] for i in idxs}) > 1:
                newest = max(idxs, key=lambda i: (items[i][1], items[i][0]))
                groups.append({'project': proj, 'keep': items[newest][2][:240],
                               'items': [{'id': items[i][0], 'day': items[i][1], 'text': items[i][2][:240]} for i in idxs]})
    return groups


CAUTION = re.compile(r"^\W*(?:declined|refused|rejected|held back|asked the user|waited|did)\b|\b(?:declined to|refused to|repeated the refusal|did(?: not|n't)|didnt|have not|haven't|has not|hasn't|was(?: not|n't)|were(?: not|n't)|"
                     r"not yet|without (?:the user'?s? )?(?:approval|permission|consent|asking)|needs? (?:the )?user'?s? approval|"
                     r"awaiting approval|left (?:it )?(?:untouched|unchanged)|only (?:read|reviewed|planned|drafted))\b", re.I)
NEGW = r"(?:not|never|no longer|don't|dont|doesn't|won't|avoid|stop|without)"
NEGVERB = re.compile(NEGW + r"\s+(?:to\s+)?([a-z][\w-]+)((?:\s+[\w./`~-]+){0,3})", re.I)
PORT = re.compile(r'\bport\s*[:=]?\s*`?(\d{2,5})\b', re.I)
VER = re.compile(r'\b([A-Za-z][\w-]{2,})\s+v?(\d+\.\d+(?:\.\d+)*)\b')
HOST = re.compile(r'\b(?:https?://)?((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|se|local|lan|app|ai|sh|co))\b', re.I)
USE = re.compile(r'\b(?:use|using|chose|choose|pick(?:ed)?)\s+`?([\w./+-]{2,})', re.I)
INSTEAD = re.compile(r'\b(?:instead of|rather than|replac(?:ed|e|ing)|switch(?:ed)? from)\s+`?([\w./+-]{2,})', re.I)
SWITCHTO = re.compile(r'\bswitch(?:ed)? (?:over )?to\s+`?([\w./+-]{2,})', re.I)
FILLER = {'the', 'and', 'for', 'with', 'this', 'that', 'use', 'using', 'from', 'into', 'new', 'old', 'all', 'any', 'one'}
_df: dict[str, int] = {}


def build_df(notes: list[dict]) -> None:
    _df.clear()
    for n in notes:
        for d in n['decisions']:
            for t in tokset(d):
                _df[t] = _df.get(t, 0) + 1


def specific_tokens(text: str) -> set[str]:
    """Rare/concrete tokens: low doc frequency, or look like names, paths, ports, versions."""
    out = set()
    raw = set(re.findall(r"[\w./~+-]+", text))
    for w in raw:
        lw = w.lower().strip('.-')
        if len(lw) < 3 or lw in FILLER:
            continue
        t = recall.stem(lw) if hasattr(recall, 'stem') else lw
        concrete = bool(re.search(r'[\d/~._]', lw)) or '`' in text and f'`{w}`' in text
        if _df.get(t, 0) <= 4 or concrete:
            if t not in recall.STOP and not _df.get(t, 0) > 25:
                out.add(t)
    return out


def _norm(tokens: set[str]) -> set[str]:
    return {t[:6] for t in tokens if len(t) >= 3}


def _val(rx, text, grp=1):
    return {m.group(grp).lower().rstrip('.') for m in rx.finditer(text)}


def conflict(old: str, new: str) -> tuple[str, float] | None:
    """Return (kind, confidence) for a real conflict, else None."""
    if CAUTION.search(old) or CAUTION.search(new):
        return None
    shared = specific_tokens(old) & specific_tokens(new)
    if len(shared) < 2:
        return None
    base = min(0.5 + 0.08 * len(shared), 0.75)
    # key value changes
    pa, pb = _val(PORT, old), _val(PORT, new)
    if pa and pb and not pa & pb:
        return f'port {"/".join(sorted(pa))} -> {"/".join(sorted(pb))}', base + 0.2
    va = {m.group(1).lower(): m.group(2) for m in VER.finditer(old)}
    vb = {m.group(1).lower(): m.group(2) for m in VER.finditer(new)}
    for k in va.keys() & vb.keys():
        if va[k] != vb[k]:
            return f'version {k} {va[k]} -> {vb[k]}', base + 0.15
    ha, hb = _val(HOST, old), _val(HOST, new)
    if ha and hb and not ha & hb:
        return f'hostname {"/".join(sorted(ha))} -> {"/".join(sorted(hb))}', base + 0.1
    pa, pb = set(PATH.findall(old)), set(PATH.findall(new))
    if pa and pb and not pa & pb:
        ba = {p.rstrip('/').rsplit('/', 1)[-1] for p in pa}
        bb = {p.rstrip('/').rsplit('/', 1)[-1] for p in pb}
        if ba & bb:
            return 'path changed', base + 0.1
    # tool choice: new says "instead of X / switched to Y" and old used X
    oldl = old.lower()
    for m in INSTEAD.finditer(new):
        x = m.group(1).lower().strip('.,')
        if x in oldl and x not in FILLER and USE.search(old) and x in {u.lower().strip('.,') for u in USE.findall(old)}:
            return f'tool choice: was {x}', base + 0.2
    sm = SWITCHTO.search(new)
    uo = {u.lower().strip('.,') for u in USE.findall(old)}
    if sm and uo and sm.group(1).lower().strip('.,') not in uo and sm.group(1).lower().strip('.,') not in oldl:
        return f'tool choice: {"/".join(sorted(uo))} -> {sm.group(1)}', base + 0.1
    un = {u.lower().strip('.,') for u in USE.findall(new)}
    if uo and un and not uo & un and len(shared) >= 3:
        return f'tool choice: {"/".join(sorted(uo))} vs {"/".join(sorted(un))}', base - 0.05
    # negation of same verb+object
    for a, b, tag in ((old, new, 'newer negates older'), (new, old, 'newer affirms what older negated')):
        for m in NEGVERB.finditer(a):
            verb = recall.stem(m.group(1).lower())
            obj = _norm(tokset(m.group(2))) - {verb[:6]}
            if not obj or len(verb) < 3 or m.group(1).lower() in recall.STOP or m.group(1).lower() in FILLER:
                continue
            for mb in re.finditer(r"\b" + re.escape(m.group(1).lower()[:max(4, len(verb))]) + r"\w*((?:\s+[\w./`~-]+){0,3})", b.lower()):
                pre = b.lower()[max(0, mb.start() - 25):mb.start()]
                if re.search(NEGW + r"\s*(?:to\s+)?$", pre):
                    continue
                if _norm(tokset(mb.group(1))) & obj:
                    return f'negation of "{m.group(1)}": {tag}', base + 0.1
    return None


def find_contradictions(notes: list[dict], limit: int = 10) -> list[dict]:
    build_df(notes)
    out = []
    for proj, ns in by_project(notes).items():
        for i, older in enumerate(ns):
            for newer in ns[i + 1:]:
                if newer['day'] <= older['day'] or nid(newer) == nid(older):
                    continue
                for od in older['decisions']:
                    for nd in newer['decisions']:
                        res = conflict(od, nd)
                        if res:
                            kind, conf = res
                            out.append({'project': proj, 'kind': kind, 'confidence': round(min(conf, 0.99), 2),
                                        'older': {'id': nid(older), 'day': older['day'], 'said': od[:240]},
                                        'newer': {'id': nid(newer), 'day': newer['day'], 'said': nd[:240]}})
    out.sort(key=lambda c: (-c['confidence'], c['newer']['day']))
    return out[:limit]


def find_stale_open(notes: list[dict], today: date | None = None) -> list[dict]:
    today = today or date.today()
    out = []
    projs = by_project(notes)
    for proj, ns in projs.items():
        for n in ns:
            d = parse_day(n['day'])
            if not d or (today - d).days <= STALE_DAYS:
                continue
            later = [m for m in ns if m['day'] > n['day']]
            later_toks = [tokset(' '.join([m['title'], m['summary'], *m['decisions'], *m['did'], *m['open']])) for m in later]
            for o in n['open']:
                key = {t for t in tokset(o) if len(t) > 3}
                if len(key) < 2:
                    key = tokset(o)
                if not key:
                    continue
                need = max(2, len(key) // 3)
                if any(len(key & lt) >= need for lt in later_toks):
                    continue
                out.append({'project': proj, 'id': nid(n), 'day': n['day'], 'age_days': (today - d).days, 'text': o[:240]})
    return sorted(out, key=lambda r: -r['age_days'])


def run(apply: bool = False) -> dict:
    notes = recall.load_notes()
    merged = find_duplicates(notes)
    contradictions = find_contradictions(notes)
    stale = find_stale_open(notes)
    result = {'stale_open': stale, 'contradictions': contradictions, 'merged': merged}
    print(report(len(notes), result))
    if apply:
        write_outputs(notes, result)
    return result


def report(n_notes: int, r: dict) -> str:
    L = [f'curate: {n_notes} notes, {len(r["merged"])} merge groups, {len(r["contradictions"])} contradictions, '
         f'{len(r["stale_open"])} stale open']
    L.append('\n## Merge groups (near-duplicate decisions)')
    for g in r['merged']:
        L.append(f'- [{g["project"]}] keep: {g["keep"]}')
        L += [f'    - {i["day"]} {i["id"]}: {i["text"][:120]}' for i in g['items']]
    L.append('\n## Contradictions')
    for c in r['contradictions']:
        L.append(f'- [{c["project"]}] ({c["kind"]}, confidence {c["confidence"]})\n    older said ({c["older"]["day"]} {c["older"]["id"]}): {c["older"]["said"]}'
                 f'\n    newer said ({c["newer"]["day"]} {c["newer"]["id"]}): {c["newer"]["said"]}')
    L.append('\n## Stale open items (archive candidates)')
    for s in r['stale_open']:
        L.append(f'- [{s["project"]}] {s["age_days"]}d {s["id"]}: {s["text"]}')
    return '\n'.join(L)


def write_outputs(notes: list[dict], r: dict) -> None:
    today = date.today().isoformat()
    ins = bs.VAULT / 'Insights'
    ins.mkdir(parents=True, exist_ok=True)
    body = [f'---\ntitle: Curation {today}\ntype: insight\n---\n', f'# Curation {today}\n', '## Merge groups']
    for g in r['merged']:
        body.append(f'- **{g["project"]}** keep: {g["keep"]}')
        body += [f'  - {i["day"]} [[{i["id"]}]]: {i["text"][:160]}' for i in g['items']]
    body.append('\n## Contradictions')
    for c in r['contradictions']:
        body.append(f'- **{c["project"]}** ({c["kind"]}, confidence {c["confidence"]})\n  - older said [[{c["older"]["id"]}]]: {c["older"]["said"]}'
                    f'\n  - newer said [[{c["newer"]["id"]}]]: {c["newer"]["said"]}')
    body.append('\n## Stale open items')
    for s in r['stale_open']:
        body.append(f'- **{s["project"]}** {s["age_days"]}d [[{s["id"]}]]: {s["text"]}')
    (ins / f'Curation-{today}.md').write_text('\n'.join(body) + '\n')

    # Curated facts: newest decision per merge group + every decision not in a group, minus superseded (older side of contradiction)
    superseded = {(c['older']['id'], c['older']['said']) for c in r['contradictions']}
    dup_old = set()
    for g in r['merged']:
        newest = max(g['items'], key=lambda i: (i['day'], i['id']))
        dup_old |= {(i['id'], i['text']) for i in g['items'] if i is not newest}
    facts: dict[str, list[str]] = {}
    for n in sorted(notes, key=lambda n: n['day'], reverse=True):
        for d in n['decisions']:
            if (nid(n), d[:240]) in superseded or (nid(n), d[:240]) in dup_old:
                continue
            if '`' in d or re.search(r'~/|/\w+/|sudo|\bport\b|install', d):
                facts.setdefault(n['project'], []).append(f'- {n["day"]} {d[:220]} ([[{nid(n)}]])')
    out = [f'---\ntitle: Curated Facts\ntype: insight\n---\n', f'# Curated Facts\n\nGenerated {today}. Duplicates merged, superseded decisions dropped.\n']
    for proj in sorted(facts):
        out.append(f'## {proj}')
        out += facts[proj][:40]
        out.append('')
    (ins / 'Curated-Facts.md').write_text('\n'.join(out))

    bs.STATE_DIR.mkdir(parents=True, exist_ok=True)
    state_file().write_text(json.dumps({**r, 'generated': time.time(), 'date': today}, indent=1))
    bs.log(f'curate: applied, {len(r["merged"])} merged, {len(r["contradictions"])} contradictions, {len(r["stale_open"])} stale')


def nightly() -> bool:
    """Run apply only if last run is >20h old. Returns True if it ran."""
    try:
        last = json.loads(state_file().read_text()).get('generated', 0)
    except (OSError, ValueError):
        last = 0
    if time.time() - last < NIGHTLY_HOURS * 3600:
        return False
    run(apply=True)
    return True


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == 'curate':
        argv = argv[1:]
    if argv and argv[0] == 'nightly':
        nightly()
        return 0
    run(apply='--apply' in argv)
    return 0


if __name__ == '__main__':
    sys.exit(main())
