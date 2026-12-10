#!/usr/bin/env python3
"""delegate: send a bounded task to another agent CLI and print only its final answer.

The other agent reads the files itself, so their contents never enter Claude's context.

  delegate.py deepseek "TASK"   opencode, free DeepSeek model: bulk search, summaries, boilerplate, first-pass review
  delegate.py codex "TASK"      codex exec: second opinion, code review, isolated edits (add --write)
  delegate.py agy "TASK"        Antigravity CLI: research and long-context reading (read-only is by prompt only)
  delegate.py local "TASK"      local Ollama model (BH_LOCAL_MODEL) with memory/note/file tools; runs on this PC and never forwards on (add --write for notes/files)
  delegate.py auto "TASK"       pick by game/VRAM state (route.py): local when the GPU is free, cloud while gaming; Claude is told to do it itself last. Answer starts with [agent, gaming]
  Options: --cwd DIR  --write (allow edits; default is read-only)  --max-chars N (default 2500)  --timeout SEC (default 300)
Task text goes to a third-party service: never include secrets.

Safety gates (checked here, so they hold for the MCP tool and the plain CLI alike):
  --write needs BH_ALLOW_WRITE=1.
  deepseek (opencode) and agy cannot be forced read-only: opencode writes files even without --auto, and a read-only
  bubblewrap mount did not stop it. They are refused unless BH_DELEGATE_TRUST=1. codex runs in its own read-only sandbox.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
import time

DEEPSEEK_MODEL = os.environ.get('BH_DEEPSEEK_MODEL', 'opencode/deepseek-v4.1-flash-free')
READONLY = 'Read-only task: do not modify, create or delete any file. Answer concisely: findings first, file:line references, no preamble.\n\n'
CONCISE = 'Answer concisely: result first, file:line references, no preamble.\n\n'


def run(cmd: list[str], cwd: str, timeout: int) -> tuple[int, str, str]:
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return 124, '', f'timed out after {timeout}s'
    except FileNotFoundError as e:
        return 127, '', str(e)


def refusal(agent: str, write: bool) -> str | None:
    """Safety gates. Same checks for explicit agents and for auto routing."""
    if write and os.environ.get('BH_ALLOW_WRITE') != '1':
        return 'write refused: set BH_ALLOW_WRITE=1 to allow edits'
    if agent in ('deepseek', 'agy') and os.environ.get('BH_DELEGATE_TRUST') != '1':
        return (f'{agent} refused: it cannot be forced read-only (it can edit files and run commands). '
                'Set BH_DELEGATE_TRUST=1 to accept that, or use codex, which runs in a read-only sandbox.')
    return None


def call(agent: str, task: str, cwd: str, write: bool, timeout: int) -> tuple[int, str, str]:
    """Run one agent. Returns (exit code, answer text, error text)."""
    prompt = (CONCISE if write else READONLY) + task
    if agent == 'codex':
        with tempfile.NamedTemporaryFile('r', suffix='.txt') as out:
            code, stdout, err = run(['codex', 'exec', '--skip-git-repo-check', '--ephemeral', '-C', cwd,
                                     '-s', 'workspace-write' if write else 'read-only', '-o', out.name, prompt], cwd, timeout)
            text = out.read().strip() or stdout.strip()
    elif agent == 'local':
        code, stdout, err = run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'local_agent.py'), 'ask', '--cwd', cwd]
                                + (['--write'] if write else []) + [prompt], cwd, timeout)
        text = stdout.strip()
    elif agent == 'deepseek':
        code, stdout, err = run(['opencode', 'run', '-m', DEEPSEEK_MODEL] + (['--auto'] if write else []) + [prompt], cwd, timeout)
        text = stdout.strip()
    else:
        code, stdout, err = run(['agy', '-p', prompt] + (['--mode', 'accept-edits'] if write else []), cwd, timeout)
        text = stdout.strip()
    return code, text, err


def auto(task: str, cwd: str, write: bool, timeout: int) -> str:
    """Route by game/VRAM state (route.py), try each agent in order, tag the answer. Claude is the last resort and is never spawned."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import route
    d = route.decide()
    tag_extra = ', gaming' if d['gaming'] else ''
    deadline = time.time() + timeout
    notes = []
    for i, agent in enumerate(d['order']):
        why = refusal(agent, write)
        if why:
            notes.append(f'{agent}: {why.split(":")[0].split(" (")[0]}')
            continue
        left = int(deadline - time.time())
        if left < 10:
            notes.append('out of time')
            break
        code, text, err = call(agent, task, cwd, write, min(left, 150) if agent == 'local' else left)
        if text and not (code != 0 and not text):
            return f'[{agent}{tag_extra}{", fallback" if i else ""}]\n{text}'
        notes.append(f'{agent}: failed ({code})')
    return f'[claude{tag_extra}, do it yourself]\nNo delegate available ({"; ".join(notes) or "none"}). Do this task yourself.'


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('agent', choices=['auto', 'deepseek', 'codex', 'agy', 'local'])
    ap.add_argument('task')
    ap.add_argument('--cwd', default=os.getcwd())
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--max-chars', type=int, default=2500)
    ap.add_argument('--timeout', type=int, default=300)
    a = ap.parse_args()
    if a.agent == 'auto':
        text = auto(a.task, a.cwd, a.write, a.timeout)
    else:
        why = refusal(a.agent, a.write)
        if why:
            sys.exit(why)
        code, text, err = call(a.agent, a.task, a.cwd, a.write, a.timeout)
        if code != 0 and not text:
            sys.exit(f'{a.agent} failed ({code}): {err.strip()[-300:]}')
    if len(text) > a.max_chars:
        text = text[:a.max_chars].rsplit('\n', 1)[0] + f'\n…[cut at {a.max_chars} chars; ask a narrower question]'
    print(text)


if __name__ == '__main__':
    main()
