#!/usr/bin/env python3
"""local agent: a model served by Ollama, with tools into blackhole memory.

  local_agent.py chat [--cwd DIR] [--read-only]   interactive: talk to it, it codes, writes notes, forwards tasks
  local_agent.py ask  [--cwd DIR] [--write] TASK  one shot: print the final answer (used by delegate.py local)

Tools: recall_search, recall_get, vault_search, find_note, open_note, open_items, mark_item, read_file, list_notes, note_write, write_file,
and delegate_to, which is off unless BH_LOCAL_DELEGATE=1 (and never available in `ask`).
Everything runs on this machine. Files are touched only inside --cwd; notes only inside the vault's local-notes/.
Writes (note_write, write_file) are on in chat unless --read-only, and in ask only with --write.
Env: BH_LOCAL_MODEL, BH_LOCAL_CTX, BH_OLLAMA_HOST, BH_VAULT, BH_NOTES_DIR (where notes go; default <vault>/local-notes).
"""
from __future__ import annotations

import argparse
import datetime
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HOST = os.environ.get('BH_OLLAMA_HOST', 'http://127.0.0.1:11434')
MODEL = os.environ.get('BH_LOCAL_MODEL', 'qwen3:30b-a3b-instruct-2507-q4_K_M')
CTX = int(os.environ.get('BH_LOCAL_CTX', 16384))
HERE = Path(__file__).resolve().parent
VAULT = Path(os.environ.get('BH_VAULT', Path.home() / '.local' / 'share' / 'blackhole-memory' / 'vault'))
NOTES = Path(os.environ.get('BH_NOTES_DIR') or VAULT / 'local-notes')
OLLAMA = Path.home() / '.local' / 'bin' / 'ollama'
BRAIN = os.environ.get('BH_BRAIN_API', 'http://127.0.0.1:37778')  # brain-sync viewer: semantic search + open items
OBSIDIAN = Path(os.environ.get('BH_OBSIDIAN_VAULT') or VAULT)  # the vault whose note paths vault_search returns
MAX_STEPS = 12
MAX_TOOL_OUT = 6000
OTHER_AGENTS = ('deepseek', 'agy', 'codex')
VISION = os.environ.get('BH_VISION_MODEL', 'qwen2.5vl:7b')  # reads images for the text model
RUN_SHELL = False  # set by the terminal chat, which confirms every command

SYSTEM = (
    'You are the local assistant inside the user\'s second brain (blackhole memory). You run on their own PC. '
    'You write clear notes, write and fix code, and answer questions. Be concise and direct. '
    'Always answer in the language of the user\'s last message (Hungarian if they write Hungarian). Refer to notes by title, not by file path. '
    'To find something in their notes or past work ("where is X", "find X"), call find_note: it searches and opens the best match in the viewer. Say in one short line which note you opened and mention other hits only if useful. Never claim you opened something unless find_note or open_note returned "opened". '
    'Use open_items to list their open items and mark_item to close or drop one when asked. '
    'Use recall_search only for blackhole-memory digests. Never say you cannot find something before trying find_note with different keywords. '
    'Show code in a fenced block in your reply. Call write_file only when the user explicitly says to save, create or change a file. Call note_write only when the user asks for a note. '
    'Never invent file contents: read_file first.'
)


def delegate_on() -> bool:
    return os.environ.get('BH_LOCAL_DELEGATE') == '1'


def tool_schema(name: str, desc: str, props: dict, req: list[str]) -> dict:
    return {'type': 'function', 'function': {'name': name, 'description': desc,
            'parameters': {'type': 'object', 'properties': props, 'required': req}}}


S = lambda d: {'type': 'string', 'description': d}  # noqa: E731
TOOLS = [
    tool_schema('recall_search', 'Search past-session memory digests. Returns an id index.', {'query': S('keywords')}, ['query']),
    tool_schema('recall_get', 'Read one memory digest by id from recall_search.', {'id': S('digest id')}, ['id']),
    tool_schema('find_note', 'Find a note in the user\'s Obsidian vault AND open the best match in the viewer (the map flies to it). Use for "where is X", "show me X", "find X". Returns "path | title | project day | lead" lines; the first one is what got opened.', {'query': S('keywords or a question')}, ['query']),
    tool_schema('vault_search', 'Search the Obsidian vault without opening anything. Returns "path | title | project day | lead" lines.', {'query': S('keywords or a question')}, ['query']),
    tool_schema('open_note', 'Open a note in the viewer: the map flies to its star and the note opens. Use a path from vault_search.', {'path': S('vault-relative note path')}, ['path']),
    tool_schema('open_items', 'List the user\'s open items (unresolved TODOs from past sessions) with ids.', {}, []),
    tool_schema('mark_item', 'Set an open item to done, dropped or open.', {'id': S('item id from open_items'), 'status': S('done | dropped | open')}, ['id', 'status']),
    tool_schema('read_file', 'Read a text file (relative to the working dir, or a vault path).', {'path': S('file path')}, ['path']),
    tool_schema('list_notes', 'List notes previously saved with note_write.', {}, []),
    tool_schema('note_write', 'Save a markdown note into the vault.',
                {'title': S('short title'), 'body': S('markdown body'), 'tags': S('comma-separated tags, optional')}, ['title', 'body']),
    tool_schema('write_file', 'Create or overwrite a file inside the working dir.', {'path': S('relative path'), 'content': S('full file content')}, ['path', 'content']),
    tool_schema('edit_file', 'Replace one exact piece of text in an existing file inside the working dir. The old text must occur exactly once.',
                {'path': S('relative path'), 'old': S('exact text to replace'), 'new': S('replacement text')}, ['path', 'old', 'new']),
    tool_schema('run_shell', 'Run a shell command in the working dir (the user confirms each one). Use for tests, git, listing files.', {'command': S('shell command')}, ['command']),
    tool_schema('delegate_to', 'Forward a bounded task to another AI agent. It returns only the final answer.',
                {'agent': S('deepseek | agy | codex'), 'task': S('self-contained task text, no secrets')}, ['agent', 'task']),
]


class Tools:
    def __init__(self, cwd: str, write: bool, ui=None, confirm=None):
        self.cwd = Path(cwd).resolve()
        self.write = write
        self.confirm = confirm  # callback(command) -> bool; only the terminal chat sets it
        self.ui = ui  # callback(dict) that drives the viewer; None in the CLI

    def _inside(self, path: str, roots: list[Path]) -> Path | None:
        p = Path(path).expanduser()
        p = (p if p.is_absolute() else self.cwd / p).resolve()
        return p if any(p == r or r in p.parents for r in roots) else None

    def _run(self, script: str, args: list[str], timeout: int = 60) -> str:
        try:
            p = subprocess.run([sys.executable, str(HERE / script), *args], capture_output=True, text=True,
                               timeout=timeout, stdin=subprocess.DEVNULL, cwd=self.cwd)
        except subprocess.TimeoutExpired:
            return f'timed out after {timeout}s'
        return (p.stdout or p.stderr).strip()

    def call(self, name: str, a: dict) -> str:
        try:
            out = getattr(self, 't_' + name)(**a)
        except TypeError as e:
            out = f'bad arguments: {e}'
        except Exception as e:  # tool errors go back to the model, not the user's terminal
            out = f'{name} failed: {e}'
        return out[:MAX_TOOL_OUT]

    def _brain(self, path: str, body: dict | None = None):
        req = urllib.request.Request(BRAIN + path, json.dumps(body).encode() if body is not None else None,
                                     {'Content-Type': 'application/json', 'X-Brain': '1'} if body is not None else {})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except OSError as e:
            raise RuntimeError(f'brain server at {BRAIN} not reachable: {e}')

    def t_vault_search(self, query: str) -> str:
        hits = self._brain('/api/search?n=6&q=' + urllib.parse.quote(query))
        return '\n'.join(f"{h['rel']} | {h.get('title', '')} | {h.get('project', '')} {h.get('day', '')} | {h.get('lead', '')[:160]}" for h in hits) or 'no hits'

    def t_find_note(self, query: str) -> str:
        res = self.t_vault_search(query)
        top = res.split(' | ')[0] if res != 'no hits' else ''
        if top:
            res += '\n[' + self.t_open_note(top) + ' (the first hit). In your reply name the note by its title, never by its path.]'
        return res

    def t_open_note(self, path: str) -> str:
        p = (OBSIDIAN / path).resolve()
        if OBSIDIAN.resolve() not in p.parents or p.suffix != '.md' or not p.is_file():
            return f'no such note: {path}. Call vault_search and use a path it returned.'
        if not self.ui:
            return 'no viewer attached; tell the user the path instead'
        self.ui({'action': 'open', 'path': path})
        return 'opened in the viewer'

    def t_open_items(self) -> str:
        items = self._brain('/api/focus?n=15')
        return '\n'.join(f"{i['id']} | {i.get('project', '')} | {i['text'][:140]}" for i in items) or 'nothing open'

    def t_mark_item(self, id: str, status: str) -> str:
        if not self.write:
            return 'refused: writes are off for this run'
        if status not in ('done', 'dropped', 'open'):
            return 'status must be done, dropped or open'
        return 'ok' if self._brain('/api/item', {'id': id, 'status': status}).get('ok') else 'item not found'

    def t_recall_search(self, query: str) -> str:
        return self._run('recall.py', ['search', query]) or 'no hits'

    def t_recall_get(self, id: str) -> str:
        return self._run('recall.py', ['get', id]) or 'not found'

    def t_read_file(self, path: str) -> str:
        p = self._inside(path, [self.cwd, VAULT, NOTES])
        if not p:
            return f'refused: {path} is outside {self.cwd} and the vault'
        return p.read_text(errors='replace')

    def t_list_notes(self) -> str:
        return '\n'.join(sorted(f.name for f in NOTES.glob('*.md'))) or 'no notes yet'

    def t_note_write(self, title: str, body: str, tags: str = '') -> str:
        if not self.write:
            return 'refused: writes are off for this run'
        NOTES.mkdir(parents=True, exist_ok=True)
        slug = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')[:60] or 'note'
        now = datetime.datetime.now()
        f = NOTES / f'{now:%Y-%m-%d}-{slug}.md'
        n = 2
        while f.exists():
            f = NOTES / f'{now:%Y-%m-%d}-{slug}-{n}.md'
            n += 1
        tag_list = [t.strip() for t in tags.split(',') if t.strip()]
        f.write_text(f'---\ntitle: {json.dumps(title)}\ndate: {now:%Y-%m-%d %H:%M}\nsource: local-agent\ntags: {json.dumps(tag_list)}\n---\n\n{body.strip()}\n')
        return f'saved {f}'

    def t_write_file(self, path: str, content: str) -> str:
        if not self.write:
            return 'refused: writes are off for this run'
        p = self._inside(path, [self.cwd])
        if not p:
            return f'refused: {path} is outside {self.cwd}'
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content)
        return f'wrote {p} ({len(content)} chars)'

    def t_edit_file(self, path: str, old: str, new: str) -> str:
        if not self.write:
            return 'refused: writes are off for this run'
        p = self._inside(path, [self.cwd])
        if not p or not p.is_file():
            return f'no such file inside {self.cwd}: {path}'
        text = p.read_text()
        if text.count(old) != 1:
            return f'old text occurs {text.count(old)} times, it must occur exactly once'
        p.write_text(text.replace(old, new))
        return f'edited {p}'

    def t_run_shell(self, command: str) -> str:
        if not (RUN_SHELL and self.confirm and self.write):
            return 'refused: running commands is only available in the terminal chat with writes on'
        if not self.confirm(command):
            return 'the user declined to run this command'
        try:
            p = subprocess.run(command, shell=True, cwd=self.cwd, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return 'timed out after 120s'
        return f'exit {p.returncode}\n' + (p.stdout + p.stderr)[-MAX_TOOL_OUT:]

    def t_delegate_to(self, agent: str, task: str) -> str:
        if not delegate_on():
            return 'refused: forwarding to other AIs is off. The user must set BH_LOCAL_DELEGATE=1 to allow it.'
        if agent not in OTHER_AGENTS:
            return f'agent must be one of {OTHER_AGENTS}'
        if not self.write and agent != 'codex':
            return 'refused: read-only runs may only forward to codex (deepseek/agy cannot be forced read-only)'
        if agent in ('deepseek', 'agy') and os.environ.get('BH_DELEGATE_TRUST') != '1':
            return 'refused: deepseek/agy need BH_DELEGATE_TRUST=1'
        return self._run('delegate.py', ['--cwd', str(self.cwd), '--', agent, task], 330) or 'no output'


def describe_image(path: str, question: str = '') -> str:
    """Have the vision model describe an image, so the text model can talk about it."""
    prompt = 'Describe this image in detail for someone who cannot see it. Transcribe all visible text exactly.'
    if question:
        prompt += f' The user asks: {question}'
    body = json.dumps({'model': VISION, 'stream': False, 'keep_alive': '60s', 'options': {'num_ctx': 8192},
                       'messages': [{'role': 'user', 'content': prompt, 'images': [base64.b64encode(Path(path).read_bytes()).decode()]}]}).encode()
    req = urllib.request.Request(HOST + '/api/chat', body, {'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.load(r)['message']['content'].strip()
    except urllib.error.HTTPError as e:
        msg = e.read().decode()[:200]
        return f'(could not read the image: {msg}. Install the vision model with: ollama pull {VISION})'


def up() -> bool:
    try:
        urllib.request.urlopen(HOST + '/api/version', timeout=2)
        return True
    except OSError:
        return False


def ensure_server() -> None:
    if up():
        return
    exe = str(OLLAMA) if OLLAMA.exists() else 'ollama'
    log = open(Path.home() / '.local' / 'ollama-dl' / 'serve.log', 'ab') if (Path.home() / '.local' / 'ollama-dl').is_dir() else subprocess.DEVNULL
    subprocess.Popen([exe, 'serve'], stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
    for _ in range(40):
        if up():
            return
        time.sleep(0.5)
    sys.exit('ollama server did not start')


def chat_once(messages: list[dict], on_token=None) -> dict:
    tools = [t for t in TOOLS if (t['function']['name'] != 'delegate_to' or delegate_on()) and (t['function']['name'] != 'run_shell' or RUN_SHELL)]
    body = json.dumps({'model': MODEL, 'messages': messages, 'tools': tools, 'stream': True, 'keep_alive': '15m',
                       'options': {'num_ctx': CTX, 'temperature': 0.4}}).encode()
    req = urllib.request.Request(HOST + '/api/chat', body, {'Content-Type': 'application/json'})
    content, calls = '', []
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            for line in r:
                m = json.loads(line).get('message', {})
                if m.get('content'):
                    content += m['content']
                    if on_token:
                        on_token(m['content'])
                calls += m.get('tool_calls') or []
    except urllib.error.HTTPError as e:
        sys.exit(f'ollama error {e.code}: {e.read().decode()[:300]}')
    msg = {'role': 'assistant', 'content': content}
    if calls:
        msg['tool_calls'] = calls
    return msg


def turn(messages: list[dict], tools: Tools, on_token=None, on_tool=None, on_result=None) -> str:
    """Run the model until it stops calling tools. Returns the final text."""
    for _ in range(MAX_STEPS):
        msg = chat_once(messages, on_token)
        messages.append(msg)
        if not msg.get('tool_calls'):
            return msg['content'].strip()
        for c in msg['tool_calls']:
            fn = c['function']
            args = fn.get('arguments') or {}
            if isinstance(args, str):
                args = json.loads(args or '{}')
            if on_tool:
                on_tool(fn['name'], args)
            out = tools.call(fn['name'], args)
            if on_result:
                on_result(fn['name'], args, out)
            messages.append({'role': 'tool', 'tool_name': fn['name'], 'content': out})
    return 'stopped: too many tool steps'


def _print_tok(t: str) -> None:
    print(t, end='', flush=True)


def _print_tool(name: str, args: dict) -> None:
    print(f"\n\033[2m[{name} {json.dumps(args, ensure_ascii=False)[:120]}]\033[0m", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='mode', required=True)
    c = sub.add_parser('chat')
    c.add_argument('--cwd', default=os.getcwd())
    c.add_argument('--read-only', action='store_true')
    q = sub.add_parser('ask')
    q.add_argument('task')
    q.add_argument('--cwd', default=os.getcwd())
    q.add_argument('--write', action='store_true')
    a = ap.parse_args()
    ensure_server()
    if a.mode == 'ask':
        os.environ.pop('BH_LOCAL_DELEGATE', None)  # one-shot runs started by another agent never forward on
    messages = [{'role': 'system', 'content': SYSTEM + (' Use delegate_to to forward a bounded job to another AI (deepseek, agy, codex); never put secrets in the task.' if delegate_on() else '')}]
    if a.mode == 'ask':
        messages.append({'role': 'user', 'content': a.task})
        print(turn(messages, Tools(a.cwd, a.write)))
        return
    try:
        import local_chat  # prompt_toolkit UI: paste, images, history
    except ImportError:
        local_chat = None
    if local_chat:
        local_chat.run(a.cwd, a.read_only)
        return
    tools = Tools(a.cwd, not a.read_only)
    print(f'local agent: {MODEL} | cwd {tools.cwd} | writes {"off" if a.read_only else "on"} | /exit to quit, /reset to clear', flush=True)
    while True:
        try:
            line = input('\n\033[1myou>\033[0m ').strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return
        if line in ('/exit', '/quit'):
            return
        if line == '/reset':
            messages = messages[:1]
            print('cleared')
            continue
        if line:
            messages.append({'role': 'user', 'content': line})
            print('\033[1mai>\033[0m ', end='', flush=True)
            turn(messages, tools, _print_tok, _print_tool)
            print()


if __name__ == '__main__':
    main()
