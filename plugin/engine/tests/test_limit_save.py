#!/usr/bin/env python3
"""Simulate the statusline tap crossing the usage threshold on a temp BH_STATE/BH_VAULT with a mock summarizer.
Run: python3 plugin/engine/tests/test_limit_save.py   (no Claude, no network, no GPU)"""
import json, os, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BH_SYNC = HERE.parent / 'bh_sync.py'
tmp = Path(tempfile.mkdtemp(prefix='bh-limit-test-'))
state, vault, proj = tmp / 'state', tmp / 'vault', tmp / 'projects'
proj.mkdir()
count = tmp / 'count'
env = dict(os.environ, BH_STATE=str(state), BH_VAULT=str(vault), MOCK_COUNT=str(count),
           BH_SUMMARIZER_CMD=f'{sys.executable} {HERE / "mock_summarizer.py"}')
env.pop('BH_SYNC_CHILD', None)


def transcript(name: str, extra: int = 0) -> Path:
    p = proj / f'{name}.jsonl'
    rows = [{'type': 'ai-title', 'aiTitle': name}]
    for i in range(4 + extra):
        rows.append({'type': 'user', 'cwd': '/home/x/app', 'timestamp': f'2026-12-10T10:0{i % 10}:00Z', 'message': {'role': 'user', 'content': f'{name} prompt {i}'}})
        rows.append({'type': 'assistant', 'timestamp': f'2026-12-10T10:0{i % 10}:30Z', 'message': {'role': 'assistant', 'content': [
            {'type': 'text', 'text': f'reply {i}'}, {'type': 'tool_use', 'name': 'Read', 'input': {'file_path': '/x/a'}}] * 2}})
    p.write_text('\n'.join(json.dumps(r) for r in rows) + '\n')
    return p


def tap(session: str, path: Path, five: float, resets: int, seven: float = 10) -> float:
    payload = json.dumps({'session_id': session, 'transcript_path': str(path),
                          'rate_limits': {'five_hour': {'used_percentage': five, 'resets_at': resets},
                                          'seven_day': {'used_percentage': seven, 'resets_at': resets + 99999}}})
    t = time.time()
    out = subprocess.run([sys.executable, str(BH_SYNC), 'statusline-tap'], input=payload, capture_output=True, text=True, env=env)
    dur = time.time() - t
    assert out.stdout == payload, 'tap must pass stdin through unchanged'
    return dur


def calls() -> int:
    return len(count.read_text().split()) if count.exists() else 0


def log_lines(needle: str) -> list[str]:
    f = state / 'bh-sync.log'
    return [l for l in f.read_text().splitlines() if needle in l] if f.exists() else []


def wait(pred, secs=20):
    end = time.time() + secs
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.2)
    return False


fails = []
def check(name, ok, info=''):
    print(('ok   ' if ok else 'FAIL ') + name + (f' {info}' if info else ''))
    if not ok:
        fails.append(name)


a, b = transcript('sess-a'), transcript('sess-b')
tap('sess-a', a, 40, 1000); tap('sess-b', b, 40, 1000)
time.sleep(0.5)
check('below threshold: nothing saved', calls() == 0 and not log_lines('usage'))

tap('sess-a', a, 84.9, 1000)
check('84.9% is below the 85 default', not log_lines('usage'))

dur = tap('sess-a', a, 91, 1000)
check('tap at 91% returns fast', dur < 0.35, f'{dur * 1000:.0f} ms incl. interpreter start')
check('log line', wait(lambda: log_lines('usage 91% -> saving 2 sessions')), str(log_lines('usage')))
check('both sessions summarized', wait(lambda: calls() == 2 and len(list(vault.rglob('Record - *.md'))) == 2), f'calls={calls()}')

tap('sess-b', b, 92, 1000)
tap('sess-a', a, 93, 1000)
time.sleep(1.5)
check('same window fires once', len(log_lines('usage')) == 1 and calls() == 2, f'log={len(log_lines("usage"))} calls={calls()}')

tap('sess-a', a, 91, 2000)
check('new window logs again', wait(lambda: len(log_lines('usage')) == 2))
time.sleep(1.5)
check('unchanged sessions are not summarized twice', calls() == 2 and 'saving 0 sessions' in log_lines('usage')[-1], f'calls={calls()}')

transcript('sess-b', extra=2)
tap('sess-a', a, 95, 3000)
check('changed session re-saved alone', wait(lambda: calls() == 3 and 'saving 1 sessions' in (log_lines('usage') or [''])[-1]), f'calls={calls()} {log_lines("usage")[-1:]}')

tap('sess-a', a, 10, 3000, seven=93)
check('seven-day window fires too', wait(lambda: len(log_lines('usage')) == 4), str(len(log_lines('usage'))))
print(f'tmp dir: {tmp}')
sys.exit(1 if fails else 0)
