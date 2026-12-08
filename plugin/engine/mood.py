#!/usr/bin/env python3
"""Mood stats: fun facts about HOW you type (lexicon only, no LLM). Stores counts, never message text."""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
import time

import brain_sync as bs
from insights import CORRECTION

CACHE = bs.STATE_DIR / 'mood.json'
TTL = 3600
WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

SWEAR = re.compile(r"\b(fuck\w*|fck\w*|shit\w*|bullshit|damn\w*|wtf|stfu|crap\w*|bitch\w*|ass(?:hole)?|dumbass|bastard|piss\w*|hell no)\b", re.I)
ANGRY = re.compile(r"\b(wtf|bruh+|still not|doesn'?t work|doesnt work|not working|broken|again|useless|stupid|ugh+|annoying|why (?:the|is it|are you|did you)|i said|i told you)\b|!!", re.I)
HAPPY = re.compile(r"\b(thanks?|thx|thank you|nice|perfect|love|good|great|awesome|lol|lmao|haha+|works|working now|finally|sick|cool|ty|amazing|beautiful|excellent|wow|brilliant)\b", re.I)
THANKS = re.compile(r"\b(thanks?|thx|thank you|ty)\b", re.I)
CAPS = re.compile(r"\b[A-Z]{3,}\b")
OKCAPS = {'API', 'URL', 'CSS', 'HTML', 'JSON', 'HTTP', 'HTTPS', 'SQL', 'CLI', 'GPU', 'CPU', 'PDF', 'SSH', 'AWS', 'NPM', 'GIT', 'TODO', 'MCP', 'LLM', 'USB', 'RAM', 'PNG', 'JPG', 'SVG', 'XML', 'YAML', 'CSV', 'IDE', 'OK', 'TTS', 'UI', 'UX', 'DNS', 'VPS', 'EOF', 'ADHD', 'NOT', 'AI'}
AUTO = re.compile(r"<(?:system-reminder|task-notification|command-|local-command|user-prompt|bash-|hook)|pasted_content|\[Request interrupted|Caveat:|^\s*[<\[/]|SessionStart|hook (?:success|additional)", re.I)


def _is_angry(text: str) -> bool:
    if ANGRY.search(text) or CORRECTION.search(text):
        return True
    return any(w not in OKCAPS for w in CAPS.findall(text))


def _texts(content) -> list[str]:
    if isinstance(content, str):
        return [content]
    if isinstance(content, list):
        if any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content):
            return []
        return [b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text']
    return []


def scan_file(path) -> dict:
    """-> {'day|hour|project': [msgs, angry, happy, swears, thanks]} plus '_maxw': longest words."""
    agg: dict[str, list[int]] = {}
    maxw = 0
    cwd = ''
    for line in path.open(errors='replace'):
        if '"type":"user"' not in line and '"type": "user"' not in line:
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get('isSidechain') or d.get('type') != 'user' or d.get('isMeta'):
            if d.get('cwd'):
                cwd = d['cwd']
            continue
        cwd = d.get('cwd') or cwd
        ts = d.get('timestamp')
        if not ts:
            continue
        for text in _texts((d.get('message') or {}).get('content')):
            text = text.strip()
            if len(text) < 3 or AUTO.search(text):
                continue
            try:
                t = dt.datetime.fromisoformat(ts.replace('Z', '+00:00')).astimezone()
            except ValueError:
                continue
            proj = bs.pretty_project(cwd or str(bs.HOME))
            row = agg.setdefault(f'{t:%Y-%m-%d}|{t.hour}|{proj}', [0, 0, 0, 0, 0])
            row[0] += 1
            sw = len(SWEAR.findall(text))
            row[3] += sw
            if sw or _is_angry(text):
                row[1] += 1
            elif HAPPY.search(text):
                row[2] += 1
            row[4] += len(THANKS.findall(text))
            nw = len(text.split())
            if nw <= 1500:  # longer is almost surely a paste
                maxw = max(maxw, nw)
    agg['_maxw'] = [maxw]
    return agg


def _pct(a: int, b: int) -> float:
    return round(100 * a / b, 1) if b else 0.0


def _build(files: dict) -> dict:
    cells: dict[tuple, list[int]] = {}
    maxw = 0
    for agg in files.values():
        maxw = max(maxw, agg.get('_maxw', [0])[0])
        for k, v in agg.items():
            if k == '_maxw':
                continue
            day, hour, proj = k.split('|', 2)
            c = cells.setdefault((day, int(hour), proj), [0] * 5)
            for i in range(5):
                c[i] += v[i]
    by_day: dict[str, list[int]] = {}
    hours = [0] * 24
    wd = [[0, 0, 0] for _ in range(7)]
    proj: dict[str, list[int]] = {}
    thanks = 0
    for (day, hour, p), v in cells.items():
        d = by_day.setdefault(day, [0] * 4)
        for i in range(4):
            d[i] += v[i]
        hours[hour] += v[0]
        w = wd[dt.date.fromisoformat(day).weekday()]
        w[0] += v[0]; w[1] += v[1]; w[2] += v[2]
        q = proj.setdefault(p, [0, 0, 0, 0])
        q[0] += v[0]; q[1] += v[1]; q[2] += v[2]; q[3] += v[3]
        thanks += v[4]
    all_days = sorted(by_day)
    tot = [sum(by_day[d][i] for d in all_days) for i in range(4)]
    days = [{'day': d, 'msgs': by_day[d][0], 'angry': by_day[d][1], 'happy': by_day[d][2], 'swears': by_day[d][3]} for d in all_days[-45:]]
    weekday = [{'name': WD[i], 'msgs': wd[i][0], 'angry_pct': _pct(wd[i][1], wd[i][0]), 'happy_pct': _pct(wd[i][2], wd[i][0])} for i in range(7)]
    top = sorted(proj.items(), key=lambda kv: -kv[1][0])[:8]
    projects = [{'project': k, 'msgs': v[0], 'angry_pct': _pct(v[1], v[0]), 'happy_pct': _pct(v[2], v[0])} for k, v in top]

    facts: list[str] = []
    msgs = tot[0]
    if msgs:
        ws = [w for w in weekday if w['msgs'] >= 20]
        if ws:
            g = max(ws, key=lambda w: w['angry_pct'])
            c = min(ws, key=lambda w: w['angry_pct'])
            facts.append(f"Grumpiest weekday: {g['name']} ({g['angry_pct']:.0f}% of messages grumpy). Calmest: {c['name']} ({c['angry_pct']:.0f}%).")
        nd = [d for d in all_days if by_day[d][0] >= 10]
        if nd:
            n = max(nd, key=lambda d: (by_day[d][2] / by_day[d][0], by_day[d][0]))
            facts.append(f"Nicest day: {n} with {_pct(by_day[n][2], by_day[n][0]):.0f}% happy messages out of {by_day[n][0]}.")
        ph = max(range(24), key=lambda h: hours[h])
        night = sum(hours[0:5])
        facts.append(f"Peak typing hour: {ph:02d}:00. Night owl score: {_pct(night, msgs):.0f}% of messages sent between 00:00 and 05:00.")
        pc = [(k, v) for k, v in proj.items() if v[0] >= 30]
        if pc:
            k, v = max(pc, key=lambda kv: kv[1][3] / kv[1][0])
            facts.append(f"Most-cursed project: {k} ({v[3]} swears in {v[0]} messages).")
        facts.append(f"{tot[3]} swear words in total, {tot[3] * 100 / msgs:.1f} per 100 messages.")
        facts.append(f"You said thanks {thanks} times ({thanks * 100 / msgs:.1f} per 100 messages).")
        best = cur = 0
        prev = None
        for d in all_days:
            calm = by_day[d][3] == 0 and by_day[d][1] <= 0.15 * by_day[d][0]
            dd = dt.date.fromisoformat(d)
            if calm and prev is not None and (dd - prev).days == 1 and cur:
                cur += 1
            else:
                cur = 1 if calm else 0
            best = max(best, cur)
            prev = dd
        if best:
            facts.append(f"Longest calm streak: {best} day{'s' if best != 1 else ''} in a row with zero swearing and few grumpy messages.")
        facts.append(f"Longest message you ever typed: {maxw} words.")
        # weekly trend: last 7 days vs previous 7 days
        if len(all_days) >= 2:
            last = dt.date.fromisoformat(all_days[-1])

            def rate(lo: int, hi: int):
                m = a = 0
                for d in all_days:
                    age = (last - dt.date.fromisoformat(d)).days
                    if lo <= age < hi:
                        m += by_day[d][0]; a += by_day[d][1]
                return m, a
            m1, a1 = rate(0, 7)
            m0, a0 = rate(7, 14)
            if m1 >= 10 and m0 >= 10:
                r1, r0 = _pct(a1, m1), _pct(a0, m0)
                mood = 'calmer' if r1 < r0 else 'grumpier' if r1 > r0 else 'the same'
                facts.append(f"This week is {mood} than last: {r1:.0f}% grumpy vs {r0:.0f}%.")
    return {
        'updated': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'totals': {'msgs': msgs, 'angry': tot[1], 'happy': tot[2], 'swears': tot[3], 'days': len(all_days)},
        'days': days, 'weekday': weekday, 'hours': hours, 'projects': projects, 'facts': [f for f in facts if ' 0 times' not in f and 'streak: 1 day' not in f][:9],
    }


def summary(force: bool = False) -> dict:
    cache: dict = {}
    if CACHE.exists():
        try:
            cache = json.loads(CACHE.read_text())
        except ValueError:
            cache = {}
        if not force and cache.get('result') and time.time() - CACHE.stat().st_mtime < TTL:
            return cache['result']
    files = {} if force else cache.get('files', {})
    live = set()
    for path in bs.PROJECTS.glob('*/*.jsonl'):
        if 'claude-mem' in path.parent.name:
            continue
        key = str(path)
        live.add(key)
        m = path.stat().st_mtime
        ent = files.get(key)
        if ent and ent.get('m') == m:
            continue
        files[key] = {'m': m, 'agg': scan_file(path)}
    files = {k: v for k, v in files.items() if k in live}
    result = _build({k: v['agg'] for k, v in files.items()})
    bs.STATE_DIR.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps({'result': result, 'files': files}))
    return result


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    r = summary(force='--force' in argv)
    if '--json' in argv:
        print(json.dumps(r, indent=1))
        return 0
    t = r['totals']
    print(f"Mood: {t['msgs']} messages over {t['days']} days, {t['angry']} grumpy, {t['happy']} happy, {t['swears']} swears.\n")
    for f in r['facts']:
        print('- ' + f)
    print()
    for w in r['weekday']:
        n = round(w['angry_pct'] / 100 * 20)
        print(f"{w['name']} {'█' * n}{'░' * (20 - n)} {w['angry_pct']:.0f}% angry")
    return 0


if __name__ == '__main__':
    sys.exit(main())
