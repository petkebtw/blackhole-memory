#!/usr/bin/env python3
"""Live open-item tracker: STATE_DIR/items.json built from Record notes' Open sections."""
import hashlib
import json
import os
import re
import sys

import brain_sync as bs
import recall

ITEMS = bs.STATE_DIR / 'items.json'
CURATED = bs.STATE_DIR / 'curated.json'
STOP = set('the a an and or to of in on for with is are was be it this that as at by from not no use add via into will should need needs check make if when then than also all any new more'.split())


def norm(text: str) -> str:
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]+', ' ', text.lower())).strip()


def item_id(project: str, text: str) -> str:
    return hashlib.sha1(f'{project.lower()}|{norm(text)}'.encode()).hexdigest()[:6]


def terms(text: str) -> set[str]:
    return {w for w in norm(text).split() if len(w) > 2 and w not in STOP}


def load() -> dict:
    try:
        return {i['id']: i for i in json.loads(ITEMS.read_text())}
    except (OSError, ValueError):
        return {}


def save(items: dict) -> None:
    tmp = ITEMS.with_suffix('.tmp')
    tmp.write_text(json.dumps(list(items.values()), indent=1, ensure_ascii=False))
    os.replace(tmp, ITEMS)


def curated_stale() -> tuple[set, set]:
    try:
        data = json.loads(CURATED.read_text())
        rows = data.get('stale_open', []) if isinstance(data, dict) else []
    except (OSError, ValueError):
        return set(), set()
    ids, texts = set(), set()
    for r in rows:
        if isinstance(r, dict):
            if r.get('id'):
                ids.add(str(r['id']))
            if r.get('text'):
                texts.add(norm(r['text']))
        elif isinstance(r, str):
            ids.add(r)
            texts.add(norm(r))
    return ids, texts


NONACT = re.compile(r"\b(ask the user|ask user|asks? (?:the user )?(?:what|whether|if|how)|what felt|how (?:does|did) it feel|restart claude|restart the (?:assistant|claude|session)|restart (?:this|the) session|start a new session|new claude session|\bfeel(?:s|ing)?\b)", re.I)
RESOLVE = re.compile(r"\b(fixed|fixes|works|worked|working|done|resolved|confirmed|verified|passes|passed|shipped|implemented|added|solved)\b", re.I)
STALE_DAYS = 14
STALE_DAYS_ONCE = 7
CONTING = re.compile(r"(^\W*if\b.*\b(check|then|inspect|look|retry|try|fall ?back|otherwise)\b|\bin case\b|\bshould it\b|\bif it (still|does not|doesn't|fails))", re.I)
CHORE_START = re.compile(r"^\W*(open|reload|restart|relaunch|run|re-?run|refresh|start)\b", re.I)
CHORE_ANY = re.compile(r"\b(reload|restart)\b[^.]*\bneeded\b", re.I)
BUILD = re.compile(r"\b(build|fix|decide|decision|implement|wire|add|write|create|change|remove|replace|refactor|migrate|design|investigate|debug)\b", re.I)
FAILWORD = re.compile(r"\b(fail|failed|failing|error|broken|bug|crash|crashed|not work|did not|didn't|doesn't|still)\b", re.I)


def _jacc(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def _stem(w: str) -> str:
    for suf in ('ing', 'ed', 'es', 's'):
        if len(w) > 4 and w.endswith(suf):
            return w[:-len(suf)]
    return w


def _stems(text: str) -> set:
    return {_stem(w) for w in terms(text)}


def _manual(it: dict) -> bool:
    return bool(it.get('manual')) or it.get('closed_by') == 'manual'


def _daynum(d: str):
    import datetime
    try:
        return datetime.date.fromisoformat(d)
    except ValueError:
        return None


def sync() -> dict:
    import datetime
    today = datetime.date.today()
    with bs.state_lock():
        items = load()
        notes = sorted(recall.load_notes(), key=lambda n: (n['ended'], n['rel']))
        for n in notes:
            for o in n['open']:
                iid = item_id(n['project'], o)
                if iid not in items:
                    items[iid] = {'id': iid, 'project': n['project'], 'text': o, 'status': 'open',
                                  'first_seen_note': n['rel'], 'first_day': n['day'], 'closed_day': '',
                                  'closed_by': '', 'note': ''}
        ids, texts = curated_stale()
        ended = {n['rel']: n['ended'] for n in notes}
        for it in items.values():
            if _manual(it):
                it['manual'] = True
                continue
            # reset auto-derived state, recompute below
            it.update(status='open', closed_day='', closed_by='', note='', auto=True)
            it.pop('merged_into', None)
            it['seen_in'] = 1
            it['last_day'] = it['first_day']
        # (4) non-actionable
        for it in items.values():
            if it.get('manual') or it['status'] != 'open':
                continue
            if NONACT.search(it['text']):
                it.update(status='dropped', closed_day=today.isoformat(), closed_by='auto', note='non-actionable')
            elif (CHORE_START.search(it['text']) or CHORE_ANY.search(it['text'])) and not BUILD.search(re.split(r'(?<=[.!?])\s', it['text'])[0].replace('build', '')):
                it.update(status='dropped', closed_day=today.isoformat(), closed_by='auto', note='chore')
        # (1) dedupe within project
        by_proj = {}
        for it in items.values():
            if not it.get('manual') and it['status'] == 'open':
                by_proj.setdefault(it['project'], []).append(it)
        for lst in by_proj.values():
            lst.sort(key=lambda i: (i['first_day'], i['id']))
            canon = []
            for it in lst:
                t, st = terms(it['text']), _stems(it['text'])
                for c in canon:
                    ct, cst = terms(c['text']), _stems(c['text'])
                    if _jacc(t, ct) >= 0.6 or (len(st) >= 3 and len(cst) >= 3 and _jacc(st, cst) >= 0.6):
                        c['seen_in'] += it.get('seen_in', 1)
                        c['last_day'] = max(c['last_day'], it['first_day'])
                        it.update(status='dup', merged_into=c['id'], closed_by='auto', note='duplicate')
                        break
                else:
                    canon.append(it)
        # (3) done / (2) stale
        for it in items.values():
            if it.get('manual') or it['status'] != 'open':
                continue
            keys = terms(it['text'])
            if CONTING.search(it['text']):
                t0 = ended.get(it['first_seen_note'], '')
                failed = False
                for n in notes:
                    if n['project'] == it['project'] and n['rel'] != it['first_seen_note'] and n['ended'] > t0:
                        for line in list(n.get('problems') or []) + list(n['decisions']) + list(n['did']):
                            if FAILWORD.search(line) and len(keys & terms(line)) >= 2:
                                failed = True
                                break
                    if failed:
                        break
                if not failed:
                    it.update(status='dropped', closed_day=today.isoformat(), closed_by='auto', note='contingency')
                    continue
            if len(keys) < 2:
                continue
            t0 = ended.get(it['first_seen_note'], '')
            later = [n for n in notes if n['project'] == it['project'] and n['rel'] != it['first_seen_note'] and n['ended'] > t0]
            hit = None
            for n in later:
                body = terms(' '.join(n['decisions'] + n['did'] + [n['summary']] + list(n.get('problems') or [])))
                if len(keys & body) / len(keys) >= 0.6:
                    hit = n
                    break
                for line in list(n['decisions']) + list(n.get('problems') or []):
                    if RESOLVE.search(line) and len(keys & terms(line)) >= max(2, int(len(keys) * 0.4 + 0.5)):
                        hit = n
                        break
                if hit:
                    break
            if hit:
                it.update(status='done', closed_day=hit['day'], closed_by=hit['rel'])
                continue
            d = _daynum(it['first_day'])
            limit = STALE_DAYS if it.get('seen_in', 1) > 1 else STALE_DAYS_ONCE
            if d and (today - d).days > limit:
                ref = {k for k in keys}
                mention = False
                for n in later:
                    if n['day'] > it['first_day']:
                        txt = terms(' '.join(n['decisions'] + n['did'] + n['open'] + [n['summary']]))
                        if len(ref & txt) >= 2:
                            mention = True
                            break
                if not mention:
                    it.update(status='stale', closed_day=today.isoformat(), closed_by='auto', note='expired' if limit == STALE_DAYS_ONCE else 'no later mention')
            if it['status'] == 'open' and (it['id'] in ids or norm(it['text']) in texts):
                it['status'] = 'stale'
        recent = {n['project'] for n in notes[-3:]}
        for it in items.values():
            it['priority'] = priority(it, recent)
        save(items)
    return counts(items)


def priority(it: dict, recent: set) -> int:
    p = 0
    if it.get('seen_in', 1) >= 2:
        p += 2
    if BUILD.search(it['text']):
        p += 2
    if it['project'] in recent:
        p += 1
    return p


def _key(i: dict):
    return (i.get('priority', 0), i.get('last_day', i['first_day']), i.get('seen_in', 1))


def _ended(notes: list, rel: str) -> str:
    for n in notes:
        if n['rel'] == rel:
            return n['ended']
    return ''


def counts(items: dict) -> dict:
    c = {'open': 0, 'done': 0, 'stale': 0, 'dropped': 0, 'dup': 0}
    for i in items.values():
        c[i['status']] = c.get(i['status'], 0) + 1
    return c


def board_json() -> dict:
    out = {'open': [], 'done': [], 'stale': [], 'dropped': [], 'dup': []}
    for i in sorted(load().values(), key=_key, reverse=True):
        out.setdefault(i['status'], []).append(i)
    return out


def set_status(iid: str, status: str) -> bool:
    with bs.state_lock():
        items = load()
        it = items.get(iid)
        if not it:
            return False
        it['status'] = status
        it['manual'] = True
        it.pop('auto', None)
        if status == 'open':
            it['closed_day'] = it['closed_by'] = ''
        else:
            it['closed_day'] = it['closed_day'] or __import__('datetime').date.today().isoformat()
            it['closed_by'] = it['closed_by'] or 'manual'
        save(items)
    return True


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else 'items'
    rest = argv[1:]
    if cmd == 'sync':
        print(' '.join(f'{k}={v}' for k, v in sync().items()))
    elif cmd == 'items':
        project = rest[rest.index('--project') + 1] if '--project' in rest else None
        show_all = '--all' in rest
        if not ITEMS.exists():
            sync()
        rows = [i for i in load().values() if (show_all or i['status'] == 'open')
                and (not project or i['project'].lower() == project.lower())]
        rows.sort(key=_key, reverse=True)
        for i in rows[:15]:
            tag = '' if i['status'] == 'open' else f" [{i['status']}]"
            print(f"{i['id']} p{i.get('priority', 0)} {i['project']} {i['first_day']} x{i.get('seen_in', 1)} {i['text'][:120]}{tag}")
        if not rows:
            print('no items')
    elif cmd in ('done', 'drop', 'reopen') and rest:
        status = {'done': 'done', 'drop': 'dropped', 'reopen': 'open'}[cmd]
        ok = set_status(rest[0], status)
        print(f'{rest[0]} -> {status}' if ok else f'unknown id {rest[0]}')
        return 0 if ok else 1
    else:
        print('usage: tracker.py sync | items [--project P] [--all] | done|drop|reopen ID')
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
