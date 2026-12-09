#!/usr/bin/env python3
"""local_chat: the terminal chat for local_agent, styled after Claude Code, built on prompt_toolkit.

Enter sends. Alt+Enter, Ctrl+J or a trailing backslash starts a new line. "?" on an empty line lists the shortcuts.
Ctrl+V pastes an image from the clipboard (or text when there is none); pasting or dropping an image file path
attaches it too. Long pastes collapse to [Pasted text #1 +40 lines]. Up/Down and Ctrl+R use the history.
Typing "/" opens the command menu. Ctrl+C stops a reply, or clears the line; twice quits.

Images are read by a vision model (BH_VISION_MODEL) and described to the text model.
Needs: pip install prompt_toolkit. Clipboard images need wl-paste (Wayland) or xclip (X11).
"""
from __future__ import annotations

import json
import os
import random
import re
import select
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.request
from pathlib import Path

from prompt_toolkit import PromptSession
from prompt_toolkit.application import get_app
from prompt_toolkit.auto_suggest import AutoSuggestFromHistory
from prompt_toolkit.completion import Completer, Completion
from prompt_toolkit.filters import Condition
from prompt_toolkit.history import FileHistory
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.keys import Keys
from prompt_toolkit.styles import Style

import local_agent as la

STATE = Path(os.environ.get('BH_STATE_DIR', Path.home() / '.local' / 'state' / 'blackhole-memory'))
IMG_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'}
PASTE_FOLD_LINES = 12

RESET, BOLD, DIM = '\033[0m', '\033[1m', '\033[2m'
ORANGE = '\033[38;2;215;119;87m'
GREY = '\033[38;2;136;136;136m'
RED = '\033[38;2;224;108;108m'
GREEN = '\033[38;2;98;200;130m'
YELLOW = '\033[38;2;229;192;123m'

COMMANDS = {
    '/help': 'show shortcuts and commands',
    '/clear': 'start a new conversation',
    '/reset': 'same as /clear',
    '/model': 'show or switch the model',
    '/image': 'attach an image file',
    '/status': 'show model, folder and settings',
    '/cwd': 'show the working folder',
    '/exit': 'quit',
}
VERBS = ['Thinking', 'Pondering', 'Working', 'Musing', 'Reasoning', 'Digging', 'Reading', 'Mulling']

TOOL_NAMES = {
    'read_file': 'Read', 'open_note': 'Read', 'recall_get': 'Read', 'edit_file': 'Update', 'write_file': 'Write',
    'note_write': 'Write', 'run_shell': 'Bash', 'vault_search': 'Search', 'find_note': 'Search',
    'recall_search': 'Search', 'list_notes': 'List', 'open_items': 'Items', 'mark_item': 'Update', 'delegate_to': 'Delegate',
}


def width() -> int:
    return max(20, shutil.get_terminal_size((80, 24)).columns)


def out(s: str = '', end: str = '\n') -> None:
    sys.stdout.write(s + end)
    sys.stdout.flush()


# ---------- images, paste, clipboard ----------

class State:
    def __init__(self) -> None:
        self.images: dict[int, Path] = {}
        self.pastes: dict[int, str] = {}
        self.n_img = 0
        self.n_paste = 0

    def clear(self) -> None:
        self.images.clear()
        self.pastes.clear()


def _run(cmd: list[str]) -> bytes | None:
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=5)
        return p.stdout if p.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def clip_image() -> bytes | None:
    """PNG bytes from the clipboard, or None when it holds no image."""
    if shutil.which('wl-paste') and os.environ.get('WAYLAND_DISPLAY'):
        types = (_run(['wl-paste', '--list-types']) or b'').decode(errors='ignore')
        for t in ('image/png', 'image/jpeg', 'image/webp'):
            if t in types:
                return _run(['wl-paste', '--type', t])
    if shutil.which('xclip') and os.environ.get('DISPLAY'):
        types = (_run(['xclip', '-selection', 'clipboard', '-t', 'TARGETS', '-o']) or b'').decode(errors='ignore')
        for t in ('image/png', 'image/jpeg', 'image/webp'):
            if t in types:
                return _run(['xclip', '-selection', 'clipboard', '-t', t, '-o'])
    return None


def clip_text() -> str:
    for cmd in (['wl-paste', '--no-newline'], ['xclip', '-selection', 'clipboard', '-o'], ['xsel', '-ob']):
        if shutil.which(cmd[0]):
            res = _run(cmd)
            if res is not None:
                return res.decode(errors='replace')
    return ''


def image_path(text: str) -> Path | None:
    """A pasted or dropped path to an image file, or None."""
    t = text.strip().strip('\'"')
    if t.startswith('file://'):
        t = t[7:]
    t = re.sub(r'\\(.)', r'\1', t)
    if '\n' in t or not t:
        return None
    p = Path(t).expanduser()
    return p if p.suffix.lower() in IMG_EXT and p.is_file() else None


def expand(text: str, state: State) -> tuple[str, list[tuple[int, Path]]]:
    """Fold the placeholders back into the message; return the text and the images still referenced."""
    for k, body in state.pastes.items():
        text = re.sub(rf'\[Pasted text #{k} \+\d+ lines\]', lambda m, b=body: b, text)
    used = [(k, p) for k, p in state.images.items() if f'[Image #{k}]' in text]
    return text, used


# ---------- prompt ----------

class SlashCompleter(Completer):
    def get_completions(self, document, complete_event):
        t = document.text_before_cursor
        if t.startswith('/model '):
            for m in ollama_models():
                if m.startswith(t[7:]):
                    yield Completion(m, start_position=-len(t[7:]))
            return
        if t.startswith('/') and ' ' not in t:
            for c, d in COMMANDS.items():
                if c.startswith(t):
                    yield Completion(c, start_position=-len(t), display_meta=d)


def ollama_models() -> list[str]:
    try:
        with urllib.request.urlopen(la.HOST + '/api/tags', timeout=2) as r:
            return [m['name'] for m in json.load(r).get('models', [])]
    except (OSError, ValueError, KeyError):
        return []


def build_bindings(state: State) -> KeyBindings:
    kb = KeyBindings()
    empty = Condition(lambda: get_app().current_buffer.text == '')

    def add_image(event, path: Path) -> None:
        state.n_img += 1
        state.images[state.n_img] = path
        event.current_buffer.insert_text(f'[Image #{state.n_img}]')

    def insert_text(event, text: str) -> None:
        text = text.replace('\r\n', '\n').replace('\r', '\n')
        p = image_path(text)
        if p:
            add_image(event, p)
        elif text.count('\n') >= PASTE_FOLD_LINES:
            state.n_paste += 1
            state.pastes[state.n_paste] = text
            event.current_buffer.insert_text(f'[Pasted text #{state.n_paste} +{text.count(chr(10)) + 1} lines]')
        else:
            event.current_buffer.insert_text(text)

    @kb.add('enter')
    def _(event):
        b = event.current_buffer
        if b.complete_state and b.complete_state.current_completion:
            b.apply_completion(b.complete_state.current_completion)
        elif b.text.endswith('\\'):
            b.delete_before_cursor(1)
            b.insert_text('\n')
        else:
            b.validate_and_handle()

    @kb.add('escape', 'enter')
    @kb.add('c-j')
    def _(event):
        event.current_buffer.insert_text('\n')

    @kb.add('?', filter=empty)
    def _(event):
        event.app.run_in_terminal(lambda: out(help_text()))

    @kb.add(Keys.BracketedPaste)
    def _(event):
        insert_text(event, event.data)

    @kb.add('c-v')
    def _(event):
        data = clip_image()
        if data:
            p = STATE / 'images' / f'clip-{int(time.time() * 1000)}.png'
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
            add_image(event, p)
        else:
            insert_text(event, clip_text())

    @kb.add('c-d', filter=empty)
    def _(event):
        event.app.exit(exception=EOFError)

    return kb


# ---------- output ----------

class Spinner:
    FRAMES = '·✢✳✶✻✽✻✶✳✢'

    def __init__(self) -> None:
        self.thread: threading.Thread | None = None
        self.ev = threading.Event()

    def start(self) -> None:
        self.stop()
        self.ev = threading.Event()
        t0, word, ev = time.time(), random.choice(VERBS), self.ev

        def loop() -> None:
            i = 0
            while not ev.is_set():
                el = int(time.time() - t0)
                sys.stdout.write(f'\r\033[K{ORANGE}{self.FRAMES[i % len(self.FRAMES)]} {word}…{RESET} {GREY}({el}s · ctrl+c to interrupt){RESET}')
                sys.stdout.flush()
                i += 1
                ev.wait(0.12)

        self.thread = threading.Thread(target=loop, daemon=True)
        self.thread.start()

    def stop(self) -> None:
        if self.thread:
            self.ev.set()
            self.thread.join()
            self.thread = None
            sys.stdout.write('\r\033[K')
            sys.stdout.flush()


def tool_label(name: str, a: dict) -> str:
    shown = TOOL_NAMES.get(name, name.replace('_', ' ').title())
    key = next((k for k in ('command', 'path', 'query', 'title', 'id', 'agent') if k in a), None)
    arg = str(a[key]) if key else (json.dumps(a, ensure_ascii=False) if a else '')
    arg = clean(' '.join(arg.split()))
    return f'{shown}({arg[:90] + "…" if len(arg) > 90 else arg})'


def result_lines(name: str, a: dict, res: str) -> list[str]:
    lines: list[str] = []
    res = clean(res)
    first = res.strip().split('\n')[0] if res.strip() else '(no output)'
    more = max(0, len(res.strip().split('\n')) - 1)
    if res.startswith(('refused', 'the user declined', 'no such', 'old text')):
        lines.append(f'{RED}{first[:150]}{RESET}')
    elif name == 'edit_file' and res.startswith('edited'):
        old, new = clean(str(a.get('old', ''))).split('\n'), clean(str(a.get('new', ''))).split('\n')
        lines.append(f'Updated {clean(Path(str(a.get("path", ""))).name)} with {len(new)} additions and {len(old)} removals')
        for ln in old[:6]:
            lines.append(f'{RED}- {ln[:width() - 12]}{RESET}')
        for ln in new[:6]:
            lines.append(f'{GREEN}+ {ln[:width() - 12]}{RESET}')
    elif name in ('write_file', 'note_write', 'mark_item'):
        lines.append(first[:150])
    elif name == 'read_file':
        lines.append(f'Read {len(res.splitlines())} lines')
    else:
        lines.append(first[:150] + (f' {GREY}… +{more} lines{RESET}' if more else ''))
    return lines


def getkey() -> bytes:
    fd = sys.stdin.fileno()
    import termios
    import tty
    old = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        ch = os.read(fd, 1)
        if ch == b'\x1b' and select.select([fd], [], [], 0.05)[0]:
            ch += os.read(fd, 2)
        return ch
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


BAD_CATS = ('Cc', 'Cf', 'Zl', 'Zp', 'Co', 'Cn')  # control, format (bidi, zero width), separators, private, unassigned


def clean(s: str) -> str:
    """Untrusted text (model tokens, tool output, file names) made safe for the terminal: no ESC, no bidi or invisible characters."""
    return ''.join(c if c in '\n\t' or unicodedata.category(c) not in BAD_CATS
                   else (f'\\x{ord(c):02x}' if ord(c) < 256 else f'\\u{ord(c):04x}') for c in s)




def confirm_cmd(cmd: str) -> bool:
    """Claude Code style permission menu. Defaults to No, so a stray Enter never runs a command."""
    if clean(cmd) != cmd:  # escape codes, bidi or zero-width characters could redraw this prompt and hide what really runs
        out(f'  {RED}refused: the command contains control or invisible characters: {clean(cmd)!r}{RESET}')
        return False
    out(f'{DIM}  ┌─ command{RESET}')
    for ln in cmd.split('\n'):
        out(f'{DIM}  │{RESET} {ln}')
    out(f'{DIM}  └─{RESET}')
    out(f'  {BOLD}Do you want to run this command?{RESET}')
    sel = 1  # 0 = Yes, 1 = No
    opts = ['Yes', 'No']

    def draw(first: bool) -> None:
        if not first:
            sys.stdout.write('\033[2A')
        for i, o in enumerate(opts):
            cur = i == sel
            sys.stdout.write(f'\r\033[K  {ORANGE + "❯" + RESET if cur else " "} {ORANGE if cur else GREY}{i + 1}. {o}{RESET}\n')
        sys.stdout.flush()

    if not sys.stdin.isatty():
        return False
    import termios
    time.sleep(0.4)  # keys typed ahead while the model worked must not answer this prompt
    termios.tcflush(sys.stdin.fileno(), termios.TCIFLUSH)
    draw(True)
    while True:
        k = getkey()
        if k in (b'\x1b[A', b'\x1b[B'):
            sel = 1 - sel
        elif k in (b'1', b'y', b'Y'):
            sel = 0
            draw(False)
            return True
        elif k in (b'2', b'n', b'N', b'\x1b', b'\x03'):
            sel = 1
            draw(False)
            return False
        elif k in (b'\r', b'\n'):
            return sel == 0
        draw(False)


def run_turn(messages: list[dict], tools: la.Tools, text: str, images: list[tuple[int, Path]]) -> None:
    snap = len(messages)
    spin = Spinner()
    st = {'open': False, 'bol': True}

    def end_text() -> None:
        if st['open']:
            out()
            st['open'] = False

    def on_token(t: str) -> None:
        spin.stop()
        if not st['open']:
            t = t.lstrip('\n')
            if not t:
                return
            sys.stdout.write(f'{BOLD}●{RESET} ')
            st['open'] = True
        sys.stdout.write(clean(t).replace('\n', '\n  '))
        sys.stdout.flush()

    def on_tool(name: str, a: dict) -> None:
        spin.stop()
        end_text()
        out(f'{GREEN}●{RESET} {BOLD}{tool_label(name, a)}{RESET}')

    def on_result(name: str, a: dict, res: str) -> None:
        for i, ln in enumerate(result_lines(name, a, res)):
            out(f'  {GREY}⎿{RESET}  {ln}' if i == 0 else f'     {ln}')
        spin.start()

    try:
        content = text
        for k, p in images:
            out(f'{GREEN}●{RESET} {BOLD}Image(#{k} {clean(p.name)}){RESET}')
            spin.start()
            desc = la.describe_image(str(p), text)
            spin.stop()
            out(f'  {GREY}⎿{RESET}  read with {la.VISION}')
            content += f'\n\n[Image #{k} ({p.name}), described by a vision model: {desc}]'
        messages.append({'role': 'user', 'content': content})
        spin.start()
        la.turn(messages, tools, on_token, on_tool, on_result)
        spin.stop()
        end_text()
    except KeyboardInterrupt:
        spin.stop()
        end_text()
        del messages[snap:]
        out(f'  {GREY}⎿{RESET}  {YELLOW}Interrupted{RESET}')
    except SystemExit as e:
        spin.stop()
        end_text()
        del messages[snap:]
        out(f'  {GREY}⎿{RESET}  {RED}{clean(str(e))}{RESET}')


def box(lines: list[str]) -> str:
    inner = min(width() - 4, max(len(re.sub(r'\033\[[0-9;]*m', '', ln)) for ln in lines) + 1)
    top = f'{ORANGE}╭{"─" * (inner + 2)}╮{RESET}'
    bot = f'{ORANGE}╰{"─" * (inner + 2)}╯{RESET}'
    body = []
    for ln in lines:
        pad = inner - len(re.sub(r'\033\[[0-9;]*m', '', ln))
        body.append(f'{ORANGE}│{RESET} {ln}{" " * max(0, pad)} {ORANGE}│{RESET}')
    return '\n'.join([top, *body, bot])


def welcome(cwd: str, read_only: bool) -> str:
    return box([f'{ORANGE}✻{RESET} {BOLD}Welcome to bh-local{RESET}', '',
                f'{GREY}  /help for help, /status for your current setup{RESET}', '',
                f'{GREY}  model: {la.MODEL}{RESET}', f'{GREY}  cwd: {cwd}{RESET}',
                f'{GREY}  writes: {"off" if read_only else "on, shell commands ask first"}{RESET}'])


def help_text() -> str:
    rows = [('Enter', 'send'), ('Alt+Enter / Ctrl+J / \\', 'new line'), ('Ctrl+V', 'paste text or image'),
            ('Ctrl+R', 'search history'), ('Up / Down', 'previous / next message'), ('/', 'command menu'),
            ('Ctrl+C', 'stop a reply, clear line, twice to quit'), ('Ctrl+D', 'quit (empty line)')]
    cmds = [f'{ORANGE}{c:<9}{RESET}{GREY}{d}{RESET}' for c, d in COMMANDS.items()]
    return ('\n' + f'{BOLD}Shortcuts{RESET}\n' + '\n'.join(f'  {k:<24}{GREY}{d}{RESET}' for k, d in rows)
            + f'\n\n{BOLD}Commands{RESET}\n' + '\n'.join('  ' + c for c in cmds)
            + f'\n\n{GREY}Paste or drop an image file path to attach it. Tools: notes, memory, files, edit, shell (asks first).{RESET}\n')


def status_text(cwd, read_only: bool) -> str:
    rows = [('model', la.MODEL), ('vision', la.VISION), ('server', la.HOST), ('context', f'{la.CTX} tokens'), ('cwd', str(cwd)),
            ('writes', 'off' if read_only else 'on'), ('forwarding', 'on' if la.delegate_on() else 'off (BH_LOCAL_DELEGATE=1 to enable)')]
    return '\n'.join(f'  {GREY}{k:<11}{RESET}{v}' for k, v in rows)


def run(cwd: str, read_only: bool) -> None:
    la.ensure_server()
    la.RUN_SHELL = not read_only
    state = State()
    tools = la.Tools(cwd, not read_only, confirm=confirm_cmd)
    system = la.SYSTEM + (' Use edit_file for small changes to existing files and run_shell to run tests or commands; the user approves each command.' if not read_only else '')
    messages: list[dict] = [{'role': 'system', 'content': system}]
    STATE.mkdir(parents=True, exist_ok=True)

    def message():
        return [('class:rule', '─' * width() + '\n'), ('class:prompt', '> ')]

    def toolbar():
        right = f'{la.MODEL} '
        left = ' ? for shortcuts' + (f'  ·  {len(state.images)} image(s)' if state.images else '')
        return [('class:rule', '─' * width() + '\n'), ('class:hint', left + ' ' * max(1, width() - len(left) - len(right)) + right)]

    session: PromptSession = PromptSession(
        message=message, history=FileHistory(str(STATE / 'chat-history')), auto_suggest=AutoSuggestFromHistory(),
        key_bindings=build_bindings(state), multiline=True, prompt_continuation=lambda w, n, s: '  ',
        completer=SlashCompleter(), complete_while_typing=True, bottom_toolbar=toolbar, reserve_space_for_menu=0,
        style=Style.from_dict({'bottom-toolbar': 'noreverse', 'rule': '#555555', 'hint': '#888888', 'prompt': 'bold',
                               'auto-suggestion': '#666666', 'completion-menu': 'bg:default #888888',
                               'completion-menu.completion.current': 'bg:default #d77757',
                               'completion-menu.meta.completion': 'bg:default #666666',
                               'completion-menu.meta.completion.current': 'bg:default #d77757'}))
    out(welcome(str(tools.cwd), read_only) + '\n')
    last_int = 0.0
    while True:
        try:
            line = session.prompt().strip()
        except KeyboardInterrupt:
            if time.time() - last_int < 2:
                return
            last_int = time.time()
            out(f'{GREY}  Press Ctrl+C again to quit{RESET}')
            continue
        except EOFError:
            return
        out(f'{GREY}{"─" * width()}{RESET}')
        if not line:
            continue
        if line in ('/exit', '/quit'):
            return
        if line == '/help':
            out(help_text())
            continue
        if line in ('/clear', '/reset'):
            messages[:] = messages[:1]
            state.clear()
            out(f'  {GREY}⎿{RESET}  conversation cleared\n')
            continue
        if line == '/cwd':
            out(f'  {tools.cwd}')
            continue
        if line == '/status':
            out(status_text(tools.cwd, read_only) + '\n')
            continue
        if line.startswith('/model'):
            name = line[6:].strip()
            if name:
                la.MODEL = name
            out(f'  {GREY}⎿{RESET}  model: {la.MODEL}\n')
            continue
        if line.startswith('/image'):
            p = image_path(line[6:])
            if not p:
                out(f'  {GREY}⎿{RESET}  {RED}no image file at that path{RESET}')
                continue
            state.n_img += 1
            state.images[state.n_img] = p
            line = f'[Image #{state.n_img}] What is in this image?'
        elif line.startswith('/') and ' ' not in line and line in COMMANDS:
            continue
        text, used = expand(line, state)
        out()
        run_turn(messages, tools, text, used)
        out()
        state.clear()
