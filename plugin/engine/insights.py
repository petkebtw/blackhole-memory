#!/usr/bin/env python3
"""Second-brain extras: open items, error->fix log, your corrections, per-project facts, weekly digest.

  recall.py open [--project P]        unresolved Open items across notes, newest first
  recall.py errors "<error text>"     past errors and what fixed them
  recall.py prefs [--project P]       your past corrections
  recall.py facts                     write vault/<Project>/Facts.md from decisions
  recall.py week                      write vault/Weekly/<year>-W<nn>.md
  recall.py scan                      refresh errors/prefs from transcripts (runs at session end)
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
from pathlib import Path

import brain_sync as bs
from redact import redact_row

STATE = bs.STATE_DIR / 'insights.json'
ERRORS = bs.STATE_DIR / 'errors.jsonl'
PREFS = bs.STATE_DIR / 'prefs.jsonl'

# user message that reads as a correction or standing rule
CORRECTION = re.compile(
    r"^\W*(no\b|nope|don'?t|do not|dont|stop\b|never\b|always\b|not that|that'?s (not|wrong)|wrong|i said|i told you|"
    r"why did you|why are you|instead\b|use .{1,40} (not|instead)|please don'?t|keep |remember)", re.I)
SKIP_ERR = re.compile(r"user doesn't want|permission|was blocked|classifier|interrupted|request was rejected|auto mode", re.I)
NOISE_ERR = re.compile(r'^(\s*$|Exit code \d+\s*$|Traceback|\s+File |\s+at )')


def _load(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text().splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out


def _decisive(text: str) -> str:
    """Shortest decisive error line: last non-noise line that looks like an error, else the last non-empty line."""
    lines = [l.strip() for l in text.splitlines() if l.strip() and not NOISE_ERR.match(l)]
    for l in reversed(lines):
        if re.search(r'error|fail|not found|denied|cannot|can\'t|no such|invalid|unable|refused|fatal', l, re.I):
            return l[:200]
    return (lines[-1] if lines else text.strip())[:200]


def _result_text(block: dict) -> str:
    c = block.get('content')
    if isinstance(c, list):
        return ' '.join(x.get('text', '') for x in c if isinstance(x, dict))
    return str(c or '')


def scan_file(path: Path) -> tuple[list[dict], list[dict]]:
    errors, prefs = [], []
    calls: dict[str, tuple[str, str]] = {}   # tool_use_id -> (tool, command)
    pending: list[dict] = []                 # failed Bash calls awaiting a fix
    cwd = ''
    for line in path.open(errors='replace'):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get('isSidechain') or d.get('type') not in ('user', 'assistant'):
            continue
        cwd = d.get('cwd') or cwd
        msg = d.get('message') or {}
        content = msg.get('content')
        if d['type'] == 'assistant' and isinstance(content, list):
            for b in content:
                if isinstance(b, dict) and b.get('type') == 'tool_use' and b.get('name') == 'Bash':
                    calls[b['id']] = ('Bash', str(b.get('input', {}).get('command', '')))
        elif d['type'] == 'user' and isinstance(content, str):
            text = content.strip()
            if 6 <= len(text) <= 300 and not text.startswith(('<', '[', '/')) and CORRECTION.search(text):
                prefs.append({'project': bs.pretty_project(cwd or str(bs.HOME)), 'text': text, 'ts': d.get('timestamp', '')})
        elif d['type'] == 'user' and isinstance(content, list):
            for b in content:
                if not (isinstance(b, dict) and b.get('type') == 'tool_result' and b.get('tool_use_id') in calls):
                    continue
                cmd = calls[b['tool_use_id']][1]
                text = _result_text(b)
                if b.get('is_error') and not SKIP_ERR.search(text):
                    pending.append({'project': bs.pretty_project(cwd or str(bs.HOME)), 'error': _decisive(text),
                                    'cmd': cmd[:200], 'ts': d.get('timestamp', ''), 'fix': ''})
                elif pending and not b.get('is_error'):
                    for p in pending:       # first success after a failure: the next different command is the fix
                        if not p['fix'] and cmd[:200] != p['cmd'] and (set(re.findall(r'[\w.-]{4,}', cmd)) & set(re.findall(r'[\w.-]{4,}', p['cmd']))):
                            p['fix'] = cmd[:240]
                    errors.extend(p for p in pending if p['fix'])
                    pending = [p for p in pending if not p['fix']]
    return errors, prefs


def scan(full: bool = False) -> tuple[int, int]:
    state = {} if full or not STATE.exists() else json.loads(STATE.read_text())
    errors, prefs = ([] if full else _load(ERRORS)), ([] if full else _load(PREFS))
    seen_e = {(e['error'], e['fix']) for e in errors}
    seen_p = {p['text'] for p in prefs}
    for path in bs.PROJECTS.glob('*/*.jsonl'):
        if 'claude-mem' in path.parent.name:
            continue
        m = path.stat().st_mtime
        if state.get(str(path)) == m:
            continue
        state[str(path)] = m
        e, p = scan_file(path)
        errors += [x for x in e if (x['error'], x['fix']) not in seen_e and not seen_e.add((x['error'], x['fix']))]
        prefs += [x for x in p if x['text'] not in seen_p and not seen_p.add(x['text'])]
    bs.STATE_DIR.mkdir(parents=True, exist_ok=True)
    for path, rows in ((ERRORS, errors), (PREFS, prefs)):
        path.write_text(''.join(json.dumps(redact_row(x)) + '\n' for x in rows))
        os.chmod(path, 0o600)
    STATE.write_text(json.dumps(state))
    return len(errors), len(prefs)


def cmd_open(notes: list[dict], project: str | None, n: int) -> None:
    rows = [(note['ended'], note['project'], note['title'], o, note['rel'])
            for note in notes if not project or note['project'].lower() == project.lower() for o in note['open']]
    for ended, proj, title, o, rel in sorted(rows, reverse=True)[:n]:
        print(f'- [{ended[:10]} {proj}] {o[:220]} ({rel})')
    if not rows:
        print('no open items')


def cmd_errors(query: str, n: int) -> None:
    from recall import tokens
    q = set(tokens(query))
    scored = []
    for e in _load(ERRORS):
        hit = len(q & set(tokens(e['error'] + ' ' + e['cmd'])))
        if hit:
            scored.append((hit, e['ts'], e))
    for _, _, e in sorted(scored, reverse=True)[:n]:
        print(f'- [{e["ts"][:10]} {e["project"]}] {e["error"]}\n    failed: {e["cmd"][:120]}\n    fixed by: {e["fix"][:160]}')
    if not scored:
        print('no match (run: recall.py scan)')


def recent_prefs(project: str, n: int = 3) -> list[str]:
    rows = [p for p in _load(PREFS) if p['project'].lower() == project.lower()]
    rows.sort(key=lambda p: p['ts'], reverse=True)
    return [p['text'][:140] for p in rows[:n]]


def cmd_prefs(project: str | None, n: int) -> None:
    rows = [p for p in _load(PREFS) if not project or p['project'].lower() == project.lower()]
    for p in sorted(rows, key=lambda p: p['ts'], reverse=True)[:n]:
        print(f'- [{p["ts"][:10]} {p["project"]}] {p["text"]}')


def cmd_facts(notes: list[dict]) -> None:
    by: dict[str, list[tuple[str, str]]] = {}
    for n in sorted(notes, key=lambda n: n['ended'], reverse=True):
        for d in n['decisions']:
            if '`' in d or re.search(r'~/|/\w+/|sudo|\bport\b|install', d):
                by.setdefault(n['project'], []).append((n['day'], d))
    for proj, items in by.items():
        seen, lines = set(), []
        for day, d in items:
            if d not in seen:
                seen.add(d)
                lines.append(f'- {d} _({day})_')
        out = bs.VAULT / proj / 'Facts.md'
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(f'---\ntitle: "Facts: {proj}"\ntype: "facts"\nproject: "{proj}"\n---\n'
                       f'Decisions that name a command, path or setup detail. Generated by `recall.py facts`; do not edit.\n\n'
                       + '\n'.join(lines[:60]) + '\n')
        print(f'{out.relative_to(bs.VAULT)}: {len(lines[:60])} facts')


def cmd_week(notes: list[dict]) -> None:
    today = dt.date.today()
    iso = today.isocalendar()
    since = (today - dt.timedelta(days=7)).isoformat()
    week = [n for n in notes if n['day'] >= since]
    by: dict[str, list[dict]] = {}
    for n in week:
        by.setdefault(n['project'], []).append(n)
    lines = [f'---\ntitle: "Week {iso[0]}-W{iso[1]:02d}"\ntype: "weekly"\n---\n',
             f'{len(week)} sessions across {len(by)} projects, {since} to {today.isoformat()}.\n']
    for proj, ns in sorted(by.items(), key=lambda kv: -len(kv[1])):
        lines.append(f'## {proj} ({len(ns)})')
        lines += [f'- {n["day"]} [[{n["rel"].removesuffix(".md")}|{n["title"]}]]' for n in sorted(ns, key=lambda n: n['day'])]
        lines.append('')
    lines.append('## Still open')
    lines += [f'- [{n["project"]}] {o[:160]}' for n in sorted(week, key=lambda n: n['ended'], reverse=True) for o in n['open'][:1]][:12]
    log = bs.STATE_DIR / 'recall.log'
    if log.exists():
        rows = _load(log)
        inj = sum(len(r['notes']) for r in rows if r['ev'] == 'prompt')
        lines += ['', '## Memory use', f'- injections: {inj}; session starts: {sum(1 for r in rows if r["ev"] == "start")}; note reads: {sum(1 for r in rows if r["ev"] == "read")}']
    out = bs.VAULT / 'Weekly' / f'{iso[0]}-W{iso[1]:02d}.md'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text('\n'.join(lines) + '\n')
    print(out.relative_to(bs.VAULT))


def cmd_export(notes: list[dict]) -> None:
    """Write vault/Insights/{Open items,Errors,Corrections}.md so Obsidian shows them."""
    out = bs.VAULT / 'Insights'
    out.mkdir(parents=True, exist_ok=True)

    def write(name: str, body: str) -> None:
        (out / f'{name}.md').write_text(f'---\ntitle: "{name}"\ntype: "insights"\n---\n{body}\n')

    by: dict[str, list[str]] = {}
    for n in sorted(notes, key=lambda n: n['ended'], reverse=True):
        for o in n['open']:
            by.setdefault(n['project'], []).append(f'- [ ] {o[:240]} ([[{n["rel"].removesuffix(".md")}|{n["day"]}]])')
    body = 'Open items from session notes, newest first. Generated by `recall.py export`; many may already be done.\n\n'
    body += '\n\n'.join(f'## {p}\n' + '\n'.join(v[:15]) for p, v in sorted(by.items(), key=lambda kv: -len(kv[1])))
    write('Open items', body)

    errs = sorted(_load(ERRORS), key=lambda e: e['ts'], reverse=True)[:150]
    body = 'Past errors and the command that came next (a guess, not proof). Newest first.\n\n'
    for e in errs:
        body += f'### {e["error"][:110]}\n{e["ts"][:10]} · {e["project"]}\n\nFailed: `{e["cmd"][:140].splitlines()[0] if e["cmd"] else ""}`\n\nThen: `{e["fix"][:180].splitlines()[0]}`\n\n'
    write('Errors', body)

    by_p: dict[str, list[str]] = {}
    for p in sorted(_load(PREFS), key=lambda p: p['ts'], reverse=True):
        by_p.setdefault(p['project'], []).append(f'- {p["text"]} _({p["ts"][:10]})_')
    body = 'Times you corrected or gave a standing rule. Shown to Claude at session start (latest 3 per project).\n\n'
    body += '\n\n'.join(f'## {p}\n' + '\n'.join(v) for p, v in sorted(by_p.items()))
    write('Corrections', body)
    print(f'Insights/: open {sum(len(v) for v in by.values())}, errors {len(errs)}, corrections {sum(len(v) for v in by_p.values())}')
