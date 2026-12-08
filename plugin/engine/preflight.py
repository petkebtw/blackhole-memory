#!/usr/bin/env python3
"""Proactive pre-flight for the Claude Code PreToolUse hook.

  preflight.py hook-pretool        read hook JSON on stdin, print additionalContext JSON or nothing
  preflight.py explain TARGET      show what hook-pretool would inject for a path or a command

events.db rule dropped: errors.jsonl rows carry no session or target, so a failure cannot be tied to an edited file.
Never blocks (exit 0, no permissionDecision), silent on any error, stdlib only, no models, no network.
"""
import json
import os
import re
import shlex
import sys
import time
from pathlib import Path

HOME = Path.home()
STATE_DIR = Path(os.environ.get('BRAIN_STATE', HOME / '.local' / 'state' / 'brain-sync'))
ERRORS = STATE_DIR / 'errors.jsonl'
PREFS = STATE_DIR / 'prefs.jsonl'
SEEN = STATE_DIR / 'preflight-seen.json'
TOOLS = {'Edit', 'Write', 'MultiEdit', 'Bash'}
MAX_CHARS = 450
# programs too generic to be worth a warning
GENERIC = {'cd', 'ls', 'echo', 'cat', 'grep', 'head', 'tail', 'sed', 'awk', 'sort', 'wc', 'pwd', 'true', 'false',
           'test', 'export', 'sleep', 'env', 'which', 'printf', 'git', 'python3', 'python', 'bash', 'sh', 'find',
           'timeout', 'time', 'sudo', 'command', 'read', 'set', 'source', 'exec', 'nohup', 'setsid', 'kill', 'pkill', 'pgrep', 'xargs', 'tee', 'cut', 'tr', 'mkdir', 'rm', 'cp', 'mv', 'touch', 'chmod', 'diff'}
WORD = re.compile(r"[A-Za-z0-9_.\-]{3,}")


def _load(path: Path) -> list:
    out = []
    try:
        for line in path.read_text().splitlines():
            try:
                out.append(json.loads(line))
            except ValueError:
                pass
    except OSError:
        pass
    return out


def project_of(cwd: str) -> str:
    try:
        rel = Path(cwd or os.getcwd()).resolve().relative_to(HOME)
        return rel.parts[0].capitalize() if rel.parts else 'General'
    except (ValueError, OSError):
        return 'General'


THRESHOLD = 7
# scoring weights (tuned offline, see preflight eval): exact subcommand/host match, recency, repeat failures, concrete fix
W = {'host': 1, 'chain': 0, 'sub': 1, 'recent': 1, 'recent_days': 30, 'repeat': 1, 'fix': 0, 'proj': 1, 'base': 1}
SUBSKIP = {'error', 'warning', 'info', 'debug', 'quiet', 'panic', 'none', 'true', 'false', 'yes', 'null', 'stdout', 'stderr', 'auto', 'list', 'help', 'version'}
HOSTLIKE = re.compile(r'[A-Za-z][\w.-]*')
CONCRETE = re.compile(r'[\w./~-]+ +(?:-{1,2}\w|[\w./~\'"$-]{2,})')
SEPS = {'|', '&&', '||', ';', '&', '(', ')', ';;', '|&', '\n'}
REDIR = {'<', '>', '>>', '<<', '<<<', '>&', '<&', '&>', '>|'}
DISTINCT = re.compile(r'error|fail|not found|denied|cannot|no such|invalid|unable|refused|fatal|timeout|traceback|exception|fault|password|login|required|unreachable|missing|permission|unauthori|expired|no current|not (?:running|installed|supported|allowed)|exceeded|abort|crash|killed|broken pipe|mismatch', re.I)
CMD_VERBS = re.compile(r'\b(run|start|launch|kill|restart|install|build|use|test|open|close|stop|set|call|invoke|execute|pair|connect)\b', re.I)
EDIT_VERBS = re.compile(r'\b(edit|change|add|remove|delete|rename|revert|keep|fix|update|replace|write|move|restore)\b', re.I)


def _segments(cmd: str) -> list[tuple[str, set[str]]]:
    """Split a shell command into (program, specific tokens): subcommands, flags, path/file names."""
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        toks = cmd.split()
    segs, cur, expect, skip, subdone = [], None, True, False, True
    for t in toks:
        if skip:
            skip = False
            continue
        if t in REDIR:
            skip = True
            continue
        if t in SEPS or t in ('for', 'do', 'done', 'if', 'then', 'fi', 'while', 'else'):
            expect = True
            cur = None
            continue
        if expect:
            if '=' in t.split('/')[0]:
                continue
            expect = False
            name = os.path.basename(t)
            if name in GENERIC or len(name) <= 2 or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.+-]*', name):
                cur = None
            else:
                cur = (name, set())
                segs.append(cur)
                subdone = False
            continue
        if cur is None:
            continue
        if not subdone and not t.startswith('-') and '=' not in t and '/' not in t and HOSTLIKE.fullmatch(t) and len(t) >= 2:
            subdone = True  # first plain word after the program: subcommand or ssh host alias
            cur[1].add('sub:' + t.lower())
        if cur is not None and ' ' in t.strip() and cur[0] in ('ssh', 'mosh'):
            w = t.strip().split()[0]
            if re.fullmatch(r'[A-Za-z][\w.-]{2,}', w) and w not in GENERIC:
                cur[1].add('rem:' + w.lower())  # remote program run over ssh
        if t.startswith('--') and len(t) > 3:
            cur[1].add(t.split('=')[0].lower())
        elif t.startswith('-') or len(t) < 3:
            continue
        elif '/' in t or t.startswith('~') or re.search(r'\.[A-Za-z0-9]{1,5}$', t):
            if len(t) > 4:
                cur[1].add('path:' + os.path.basename(t.rstrip('/')))
        elif re.fullmatch(r'[a-z][a-z0-9_-]{2,}', t):
            cur[1].add(t)
    return segs[:6]


def targets(tool: str, ti: dict) -> tuple[list[str], list[str]]:
    """Return (paths, programs)."""
    if tool in ('Edit', 'Write', 'MultiEdit'):
        p = str(ti.get('file_path') or '')
        return ([p] if p else []), []
    segs = _segments(str(ti.get('command') or ''))
    paths = [t[5:] for _, ts in segs for t in ts if t.startswith('path:')]  # basenames
    return paths[:4], [n for n, _ in segs][:3]


def _distinct(err: str) -> bool:
    return len(re.findall(r'[A-Za-z]{3,}', err)) >= 2 and bool(DISTINCT.search(err)) and not err.startswith(('/usr/', '/bin/'))


def _age_days(ts: str, now: float) -> float:
    try:
        return abs(now - time.mktime(time.strptime(ts[:19], '%Y-%m-%dT%H:%M:%S'))) / 86400
    except (ValueError, OverflowError):
        return 999.0


def find_errors(tool: str, paths: list[str], segs: list, project: str, records: list | None = None,
                now: float | None = None) -> list[tuple[int, str]]:
    res = []
    if not segs and not paths:
        return res
    now = time.time() if now is None else now
    recs = _load(ERRORS) if records is None else records
    rep = {}  # same program + same failure text -> count
    parsed = []
    for e in recs:
        err = str(e.get('error', '')).strip()
        fix = str(e.get('fix') or '').strip()
        cmd = str(e.get('cmd', ''))
        if len(fix) < 6 or fix == cmd.strip() or not _distinct(err):
            continue
        old = _segments(cmd) if tool == 'Bash' else []
        parsed.append((e, err, fix, cmd, old))
        for oprog, _ in old[:1]:
            k = (oprog, err[:40].lower())
            rep[k] = rep.get(k, 0) + 1
    for e, err, fix, cmd, old in parsed:
        score = 0
        if tool == 'Bash':
            best = 0
            for prog, toks in segs:
                for oprog, otoks in old:
                    if prog != oprog:
                        continue
                    who = re.match(r'^(?:\S+: )?([A-Za-z][\w.+-]*): ', err)
                    if who and who.group(1).lower() not in ('error', 'fatal', 'warning', 'traceback', 'exception', prog.lower()):
                        continue  # failure came from another program in the chain
                    shared = toks & otoks
                    plain = {t for t in shared if not t.startswith(('sub:', 'rem:'))}
                    if not plain and not any(t.startswith('sub:') for t in shared):
                        continue  # need program AND a further specific token
                    sc = 2 + min(2, len(plain)) + (1 if any(t.startswith('path:') for t in plain) else 0)
                    if any(t.startswith('sub:') and t[4:] not in SUBSKIP for t in shared):
                        sc += W['sub'] + (W['host'] if prog in ('ssh', 'scp', 'mosh', 'rsync', 'sftp') else 0)
                    if any(t.startswith('rem:') for t in shared):
                        sc += 1
                    if rep.get((oprog, err[:40].lower()), 0) >= 2:
                        sc += W['repeat']
                    if len(old) >= 3:
                        sc -= W['chain']  # failure in a long chain is hard to attribute
                    best = max(best, sc)
            score = best
        else:
            if any(p in cmd or p.replace(str(HOME), '~') in cmd for p in paths):
                score = 4  # exact file path
        if not score:
            continue
        score += W['base'] + (W['proj'] if str(e.get('project', '')).lower() == project.lower() else 0)
        if _age_days(str(e.get('ts', '')), now) <= W['recent_days']:
            score += W['recent']
        if tool == 'Bash' and CONCRETE.search(fix) and len(fix) >= 12:
            score += W['fix']
        res.append((score, f"past error: {err[:60]} -> fixed by: {fix[:80]}"))
    return res


def find_prefs(tool: str, keys: list[str], project: str) -> list[tuple[int, str]]:
    res = []
    verbs = CMD_VERBS if tool == 'Bash' else EDIT_VERBS
    kw = [k.lower() for k in keys if k and len(k) >= 4]
    for p in _load(PREFS):
        text = str(p.get('text', ''))
        low = text.lower()
        if low.startswith('stop hook feedback') or len(text) < 12:
            continue
        hit = any(re.search(r'(?<![a-z0-9])' + re.escape(k) + r'(?![a-z0-9])', low) for k in kw)
        proj = project != 'General' and project.lower() in low and bool(verbs.search(text))
        if hit:
            res.append((5 + (1 if str(p.get('project', '')).lower() == project.lower() else 0), f"you said: {text[:110]}"))
        elif proj:
            res.append((4, f"you said: {text[:110]}"))
    return res


def build(data: dict, session: str, dedupe: bool) -> str:
    return _build(data, session, dedupe)[0]


def _build(data: dict, session: str, dedupe: bool) -> tuple[str, int, str]:
    none = ('', 0, '')
    tool = data.get('tool_name', '')
    if tool not in TOOLS:
        return none
    ti = data.get('tool_input') or {}
    paths, progs = targets(tool, ti)
    if not paths and not progs:
        return none
    project = project_of(data.get('cwd', ''))
    segs = _segments(str(ti.get('command') or '')) if tool == 'Bash' else []
    keys = progs + [os.path.basename(p) for p in paths]
    keys = [k for k in keys if len(k) >= 4 and k.lower() not in GENERIC]
    cands = find_errors(tool, paths, segs, project) + find_prefs(tool, keys, project)
    cands = [c for c in cands if c[0] >= THRESHOLD]
    cands.sort(key=lambda c: -c[0])
    seen = {}
    if dedupe:
        try:
            seen = json.loads(SEEN.read_text())
        except (OSError, ValueError):
            seen = {}
    done = set(seen.get(session, [])) if session else set()
    picked, keys_new, top = [], [], 0
    for sc, line in cands:
        h = line[:60]
        if h in done or h in keys_new:
            continue
        picked.append(line)
        keys_new.append(h)
        top = max(top, sc)
        if len(picked) == 2:
            break
    if not picked:
        return none
    if dedupe and session:
        seen[session] = list(done | set(keys_new))
        if len(seen) > 40:  # keep file small
            for k in sorted(seen)[:len(seen) - 40]:
                seen.pop(k)
        try:
            SEEN.parent.mkdir(parents=True, exist_ok=True)
            SEEN.write_text(json.dumps(seen))
        except OSError:
            pass
    out = 'Preflight: ' + ' | '.join(picked)
    out = out if len(out) <= MAX_CHARS else out[:MAX_CHARS - 1] + '…'
    target = (paths[0] if tool != 'Bash' else ' '.join(progs))[:120]
    return out, top, target


def _log(session: str, tool: str, target: str, score: int, text: str) -> None:
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        with open(STATE_DIR / 'preflight.log', 'a') as f:
            f.write('\t'.join([time.strftime('%Y-%m-%dT%H:%M:%S'), session, tool, target.replace('\t', ' '), str(score),
                               text[:200].replace('\n', ' ')]) + '\n')
    except OSError:
        pass


def hook_pretool() -> None:
    try:
        data = json.loads(sys.stdin.read() or '{}')
        sid = str(data.get('session_id', ''))
        text, score, target = _build(data, sid, True)
        if text:
            _log(sid, str(data.get('tool_name', '')), target, score, text)
            print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'additionalContext': text}}))
    except Exception:
        pass


def explain(arg: str) -> None:
    looks_cmd = ' ' in arg.strip() or not arg.startswith(('/', '~', '.'))
    data = {'tool_name': 'Bash' if looks_cmd else 'Edit',
            'tool_input': {'command': arg} if looks_cmd else {'file_path': os.path.expanduser(arg)},
            'cwd': os.getcwd()}
    try:
        text = build(data, '', False)
    except Exception as e:
        text = f'error: {e}'
    print(text or 'nothing strong to warn about')


def main(argv: list[str]) -> int:
    try:
        if argv and argv[0] == 'hook-pretool':
            hook_pretool()
        elif len(argv) > 1 and argv[0] == 'explain':
            explain(' '.join(argv[1:]))
        else:
            print(__doc__)
    except Exception:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
