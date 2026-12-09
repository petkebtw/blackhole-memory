#!/usr/bin/env python3
"""delegate: send a bounded task to another agent CLI and print only its final answer.

The other agent reads the files itself, so their contents never enter Claude's context.

  delegate.py deepseek "TASK"   opencode, free DeepSeek model: bulk search, summaries, boilerplate, first-pass review
  delegate.py codex "TASK"      codex exec: second opinion, code review, isolated edits (add --write)
  delegate.py agy "TASK"        Antigravity CLI: research and long-context reading (read-only is by prompt only)
  delegate.py local "TASK"      local Ollama model (BH_LOCAL_MODEL) with memory/note/file tools; runs on this PC and never forwards on (add --write for notes/files)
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


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('agent', choices=['deepseek', 'codex', 'agy', 'local'])
    ap.add_argument('task')
    ap.add_argument('--cwd', default=os.getcwd())
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--max-chars', type=int, default=2500)
    ap.add_argument('--timeout', type=int, default=300)
    a = ap.parse_args()
    if a.write and os.environ.get('BH_ALLOW_WRITE') != '1':
        sys.exit('write refused: set BH_ALLOW_WRITE=1 to allow edits')
    if a.agent in ('deepseek', 'agy') and os.environ.get('BH_DELEGATE_TRUST') != '1':
        sys.exit(f'{a.agent} refused: it cannot be forced read-only (it can edit files and run commands). '
                 'Set BH_DELEGATE_TRUST=1 to accept that, or use codex, which runs in a read-only sandbox.')
    prompt = (CONCISE if a.write else READONLY) + a.task
    if a.agent == 'codex':
        with tempfile.NamedTemporaryFile('r', suffix='.txt') as out:
            code, stdout, err = run(['codex', 'exec', '--skip-git-repo-check', '--ephemeral', '-C', a.cwd,
                                     '-s', 'workspace-write' if a.write else 'read-only', '-o', out.name, prompt], a.cwd, a.timeout)
            text = out.read().strip() or stdout.strip()
    elif a.agent == 'local':
        code, stdout, err = run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'local_agent.py'), 'ask', '--cwd', a.cwd]
                                + (['--write'] if a.write else []) + [prompt], a.cwd, a.timeout)
        text = stdout.strip()
    elif a.agent == 'deepseek':
        code, stdout, err = run(['opencode', 'run', '-m', DEEPSEEK_MODEL] + (['--auto'] if a.write else []) + [prompt], a.cwd, a.timeout)
        text = stdout.strip()
    else:
        code, stdout, err = run(['agy', '-p', prompt] + (['--mode', 'accept-edits'] if a.write else []), a.cwd, a.timeout)
        text = stdout.strip()
    if code != 0 and not text:
        sys.exit(f'{a.agent} failed ({code}): {err.strip()[-300:]}')
    if len(text) > a.max_chars:
        text = text[:a.max_chars].rsplit('\n', 1)[0] + f'\n…[cut at {a.max_chars} chars; ask a narrower question]'
    print(text)


if __name__ == '__main__':
    main()
