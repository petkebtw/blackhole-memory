#!/usr/bin/env python3
"""local_chat: the terminal chat for local_agent, styled after Claude Code, built on prompt_toolkit.

Enter sends. Alt+Enter, Ctrl+J or a trailing backslash starts a new line. "?" on an empty line lists the shortcuts.
Ctrl+V pastes an image from the clipboard (or text when there is none); pasting or dropping an image file path
attaches it too. Long pastes collapse to [Pasted text #1 +40 lines]. Up/Down and Ctrl+R use the history.
Typing "/" opens the command menu. Ctrl+C stops a reply, or clears the line; twice quits.

Shift+Tab (or /auto, /ask, --auto, BH_LOCAL_AUTO=1) turns auto mode on: shell commands run without asking, except the
risky ones (see RISKY RULES below, plus ~/.config/blackhole-memory/rules.json keys bh_local_risky / bh_local_safe).

Images are read by a vision model (BH_VISION_MODEL) and described to the text model.
Needs: pip install prompt_toolkit. Clipboard images need wl-paste (Wayland) or xclip (X11).
"""
from __future__ import annotations

import json
import os
import random
import re
import select
import shlex
import shutil
import subprocess
import sys
import threading
import tempfile
import time
import unicodedata
import urllib.request
from pathlib import Path

from prompt_toolkit import PromptSession
from prompt_toolkit.application import get_app, run_in_terminal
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
    '/auto': 'run safe shell commands without asking',
    '/ask': 'ask before every shell command (default)',
    '/exit': 'quit',
}
# ---------- RISKY RULES: edit here ----------
# Auto mode (Shift+Tab) runs shell commands without asking unless risky() below returns a reason.
# Everything is data: add a name to a set or a row to a dict. Per-user extras go in
# ~/.config/blackhole-memory/rules.json: "bh_local_risky" (regexes searched in the command, always ask) and
# "bh_local_safe" (regexes that must match the WHOLE command, skip the built-in checks; use sparingly).
RISKY_CMDS = {  # command name -> reason, whatever the arguments
    **{c: f'{c}: privilege escalation' for c in ('sudo', 'doas', 'su', 'pkexec', 'run0')},
    **{c: f'{c}: destructive' for c in ('dd', 'shred', 'wipefs', 'truncate', 'fdisk', 'sfdisk', 'gdisk', 'parted', 'cryptsetup', 'losetup')},
    **{c: f'{c}: kills processes' for c in ('kill', 'pkill', 'killall', 'xkill')},
    **{c: f'{c}: changes system services' for c in ('systemctl', 'service', 'rc-service', 'rc-update', 'launchctl', 'init', 'telinit')},
    **{c: f'{c}: system level change' for c in ('mount', 'umount', 'reboot', 'shutdown', 'halt', 'poweroff', 'crontab', 'at', 'iptables', 'nft',
                                                'ufw', 'modprobe', 'insmod', 'rmmod', 'sysctl', 'passwd', 'useradd', 'userdel', 'usermod',
                                                'groupadd', 'visudo', 'chroot', 'setcap', 'chsh')},
    **{c: f'{c}: remote access' for c in ('ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'socat', 'telnet', 'ftp')},
    **{c: f'{c}: containers or infrastructure' for c in ('docker', 'podman', 'kubectl', 'helm', 'terraform', 'ansible', 'ansible-playbook')},
    'eval': 'eval', 'npx': 'npx downloads and runs code', 'bunx': 'bunx downloads and runs code', 'pipx': 'pipx installs packages',
}
RISKY_CMD_PREFIXES = {'mkfs': 'mkfs: destructive'}  # mkfs, mkfs.ext4, ...
PKG_SUBS = {  # package manager -> subcommands that install, remove or upgrade ('*' = any)
    'pip': {'install', 'uninstall', 'download'}, 'pip3': {'install', 'uninstall', 'download'},
    'uv': {'add', 'remove', 'sync', 'pip', 'tool', 'publish', 'self'},
    'npm': {'install', 'i', 'add', 'ci', 'uninstall', 'remove', 'rm', 'update', 'upgrade', 'link', 'publish', 'exec', 'x', '-g'},
    'pnpm': {'install', 'i', 'add', 'uninstall', 'remove', 'rm', 'update', 'up', 'link', 'publish', 'dlx', 'exec'},
    'yarn': {'install', 'add', 'remove', 'upgrade', 'link', 'publish', 'global', 'dlx'},
    'bun': {'install', 'i', 'add', 'remove', 'rm', 'update', 'link', 'publish', 'x'},
    'cargo': {'install', 'uninstall', 'add', 'remove', 'publish', 'update', 'login', 'yank'},
    'gem': {'install', 'uninstall', 'update'}, 'go': {'install', 'get'},
    'apt': {'install', 'remove', 'purge', 'autoremove', 'upgrade', 'full-upgrade', 'dist-upgrade', 'update', 'reinstall', 'build-dep', 'satisfy'},
    'apt-get': {'install', 'remove', 'purge', 'autoremove', 'upgrade', 'dist-upgrade', 'update', 'reinstall', 'build-dep'},
    'dpkg': {'-i', '--install', '-r', '--remove', '-P', '--purge'},
    'dnf': {'install', 'remove', 'erase', 'upgrade', 'update', 'reinstall', 'downgrade', 'autoremove'},
    'yum': {'install', 'remove', 'erase', 'upgrade', 'update', 'reinstall', 'downgrade', 'autoremove'},
    'zypper': {'install', 'in', 'remove', 'rm', 'update', 'up', 'dist-upgrade', 'dup'},
    'apk': {'add', 'del', 'upgrade', 'update'}, 'brew': {'install', 'uninstall', 'remove', 'upgrade', 'reinstall', 'tap', 'untap'},
    'snap': {'install', 'remove', 'refresh'}, 'flatpak': {'install', 'uninstall', 'update'},
    'conda': {'install', 'remove', 'uninstall', 'update', 'create'}, 'mamba': {'install', 'remove', 'uninstall', 'update', 'create'},
    'emerge': {'*'}, 'eselect': {'*'}, 'etc-update': {'*'}, 'dispatch-conf': {'*'},
}
EMERGE_SAFE_FLAGS = {'-p', '--pretend', '-s', '--search', '-S', '--searchdesc', '--info', '--version', '-h', '--help'}
GIT_RISKY = {  # git subcommand -> (flags/args that make it risky, '*' = always, reason)
    'push': ({'*'}, 'git push'), 'reset': ({'--hard', '--merge', '--keep'}, 'git reset --hard'),
    'clean': ({'-f', '--force', '-fd', '-fx', '-fdx', '-xf', '-df', '-fX'}, 'git clean -f'),
    'checkout': ({'--', '.', '-f', '--force', '-B'}, 'git checkout discards changes'),
    'restore': ({'.', ':/', '--source', '-W', '--worktree'}, 'git restore discards changes'),
    'switch': ({'-f', '--force', '--discard-changes'}, 'git switch discards changes'),
    'branch': ({'-D', '--delete', '-f', '--force'}, 'git branch -D'),
    'tag': ({'-d', '--delete', '-f', '--force'}, 'git tag delete'),
    'stash': ({'drop', 'clear'}, 'git stash drop'), 'filter-branch': ({'*'}, 'git filter-branch'),
    'update-ref': ({'-d'}, 'git update-ref -d'), 'reflog': ({'expire', 'delete'}, 'git reflog expire'),
    'gc': ({'--prune', '--prune=now'}, 'git gc --prune'), 'prune': ({'*'}, 'git prune'),
    'config': ({'--global', '--system'}, 'git config --global'), 'rebase': ({'--root', '--exec'}, 'git rebase'),
}
SECRET_RE = re.compile(r'(\.ssh\b|\.gnupg\b|(?<![\w])\.env\b|credential|(?<![\w])tokens?\b|(?<![\w])secrets?\b|id_rsa|id_ed25519|id_ecdsa|\.netrc|\.aws\b|'
                       r'\.kube\b|\.pgpass|\.npmrc|\.pypirc|\.docker/config|\.config/[^/\s]+/secret|\.password|passwd\b|shadow\b|private[_-]?key|\.pem\b)', re.I)
PIPE_SHELLS = {'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash', 'source', 'eval', 'busybox'}
PIPE_LANGS = {'python', 'python3', 'perl', 'ruby', 'node', 'php', 'lua', 'deno', 'bun'}  # risky only after a fetcher or decoder
FETCHERS = {'curl', 'wget', 'nc', 'ncat', 'fetch', 'base64', 'openssl', 'xxd', 'gunzip', 'zcat'}
WRAPPERS = {'env', 'command', 'nohup', 'time', 'nice', 'ionice', 'timeout', 'stdbuf', 'builtin', 'exec', 'xargs', 'setsid'}
XARGS_RISKY = {'rm', 'mv', 'cp', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'truncate', 'dd', 'sed', 'perl', 'sh', 'bash'}
CODE_FLAGS = {'python': '-c', 'python3': '-c', 'perl': '-e', 'ruby': '-e', 'node': '-e', 'php': '-r', 'sh': '-c', 'bash': '-c', 'zsh': '-c', 'dash': '-c'}
DANGEROUS_CODE = re.compile(r'os\.(system|popen|remove|unlink|rmdir|removedirs|rename|chmod|chown|exec|spawn)|subprocess|rmtree|shutil\.|'
                            r'\beval\b|\bexec\b|__import__|\bsocket\b|urllib|requests|\bopen\s*\(|pathlib|\bsystem\s*\(|child_process|`|'
                            r'\bfs\.|\brm\s|\bsudo\b|File\.(delete|write)|unlink|\bIO\.popen', re.I)
SAFE_DEV = {'/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin', '/dev/tty'}
ENV_RISKY = {'LD_PRELOAD', 'LD_LIBRARY_PATH', 'PATH', 'PYTHONPATH', 'SHELL', 'IFS', 'BASH_ENV', 'ENV', 'NODE_OPTIONS', 'PYTHONSTARTUP'}
RULES_FILE = Path(os.environ.get('BH_RULES', Path.home() / '.config' / 'blackhole-memory' / 'rules.json'))

MODE = {'auto': False, 'cwd': os.getcwd()}  # shared by the key binding, the toolbar and confirm_cmd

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


def set_auto(on: bool) -> str:
    """Switch auto mode and return the one-line notice. Auto mode needs writes on, since run_shell is off without them."""
    if on and not MODE.get('shell', True):
        return f'  {GREY}⎿{RESET}  {YELLOW}auto mode needs writes on: this chat is read-only, no commands run{RESET}'
    MODE['auto'] = on
    if on:
        return f'  {GREY}⎿{RESET}  {ORANGE}auto-approve on{RESET}{GREY}: safe commands run unasked, risky ones still ask (shift+tab or /ask to turn off){RESET}'
    return f'  {GREY}⎿{RESET}  auto-approve off{GREY}: every command asks first{RESET}'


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
        run_in_terminal(lambda: out(help_text()))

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

    @kb.add('s-tab')
    def _(event):
        run_in_terminal(lambda: out(set_auto(not MODE["auto"])))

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


# ---------- risky(): decides what auto mode may run without asking ----------

def _load_rules() -> dict:
    try:
        d = json.loads(RULES_FILE.read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _user_regexes(rules: dict, key: str) -> list:
    found = []
    for r in rules.get(key) or []:
        try:
            found.append(re.compile(r))
        except (re.error, TypeError):
            pass  # a broken pattern in rules.json is ignored, never fatal
    return found


def _roots(cwd: str) -> list[str]:
    roots = {os.path.realpath(cwd), os.path.realpath(la.VAULT), os.path.realpath(tempfile.gettempdir()), os.path.realpath('/tmp')}
    return sorted(roots)


def _inside(path: str, roots: list[str]) -> bool:
    return path in SAFE_DEV or any(path == r or path.startswith(r.rstrip(os.sep) + os.sep) for r in roots)


def _escapes(token: str, cur: str, roots: list[str]) -> str | None:
    """The token if it names a path that resolves outside the allowed roots, else None."""
    t = token
    if t.startswith('-'):
        if '=' not in t:
            return None
        t = t.split('=', 1)[1]
    if not (t.startswith(('/', '~')) or '..' in t.split('/')):
        return None  # a plain relative name stays under cur; cur itself is checked when cd moves it
    full = os.path.expanduser(t) if t.startswith('~') else os.path.join(cur, t)
    return None if _inside(os.path.realpath(full), roots) else token


def _split(cmd: str):
    """shlex tokens grouped into segments: (words, redirect targets, piped_in). Raises ValueError on a parse failure."""
    lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    segs, words, redirs, pipe_in, pending = [], [], [], False, None
    for t in lex:
        if re.fullmatch(r'[;&|()<>]+', t):
            if '<(' in t or '>(' in t:
                raise ValueError('process substitution')
            if re.fullmatch(r'&?[<>]{1,3}[&|]?', t):
                if t == '<<':
                    raise ValueError('heredoc')
                pending = t
                continue
            segs.append((words, redirs, pipe_in))
            words, redirs, pipe_in = [], [], t in ('|', '|&')
        elif pending:
            if not (pending in ('>&', '<&') and re.fullmatch(r'\d+|-', t)):
                redirs.append(t)
            pending = None
        else:
            words.append(t)
    if pending:
        raise ValueError('dangling redirect')
    segs.append((words, redirs, pipe_in))
    return [sg for sg in segs if sg[0] or sg[1]]


def _git_risk(args: list[str]) -> str | None:
    i, sub = 0, None
    while i < len(args):
        a = args[i]
        if a == '-c':
            return 'git -c overrides config (can run commands)'
        if a in ('-C', '--git-dir', '--work-tree', '--namespace'):
            i += 2
            continue
        if a.startswith('-'):
            i += 1
            continue
        sub = a
        break
    if sub not in GIT_RISKY:
        return None
    flags, reason = GIT_RISKY[sub]
    rest = args[i + 1:]
    if '*' in flags or any(a in flags for a in rest):
        return reason
    if sub == 'clean' and any(re.fullmatch(r'-[a-zA-Z]*f[a-zA-Z]*', a) for a in rest):
        return reason
    return None


def _pkg_risk(name: str, args: list[str]) -> str | None:
    subs = PKG_SUBS.get(name)
    if subs is None:
        return None
    if name in ('pacman', 'yay', 'paru'):
        return None
    if '*' in subs:
        return None if name == 'emerge' and any(a in EMERGE_SAFE_FLAGS for a in args) else f'{name}: package change'
    return f'{name}: package change' if any(a in subs for a in args) else None


def _code_risk(base: str, args: list[str], cwd: str) -> str | None:
    flag = CODE_FLAGS.get(base)
    if not flag:
        return None
    for i, a in enumerate(args):
        if a == flag or re.fullmatch(r'-[a-zA-Z]*' + flag[1], a):
            code = args[i + 1] if i + 1 < len(args) else ''
            if base in ('sh', 'bash', 'zsh', 'dash'):
                inner = risky(code, cwd)
                return f'{base} -c: {inner}' if inner else None
            return f'{base} {flag} runs system code' if DANGEROUS_CODE.search(code) else None
    return None


def _segment_risk(words, redirs, pipe_in, st, cur_ref, roots, cwd):
    """Reason this one command is risky, or None. st carries what earlier segments did (fetched, in_pipe_fetch)."""
    w = list(words)
    xargs = False
    while w:
        if re.fullmatch(r'[A-Za-z_]\w*=.*', w[0]):
            if w[0].split('=', 1)[0] in ENV_RISKY:
                return f'sets {w[0].split("=", 1)[0]}'
            w.pop(0)
            continue
        if os.path.basename(w[0]) in WRAPPERS:
            xargs = xargs or os.path.basename(w[0]) == 'xargs'
            w.pop(0)
            while w and (w[0].startswith('-') or re.fullmatch(r'\d+(\.\d+)?[smhd]?', w[0]) or re.fullmatch(r'[A-Za-z_]\w*=.*', w[0])):
                if re.fullmatch(r'[A-Za-z_]\w*=.*', w[0]) and w[0].split('=', 1)[0] in ENV_RISKY:
                    return f'sets {w[0].split("=", 1)[0]}'
                v = w.pop(0)
                if xargs and v in ('-I', '-n', '-P', '-L', '-d', '-E', '-s') and w:
                    w.pop(0)
            continue
        break
    cur = cur_ref[0]
    for t in redirs:
        if _escapes(t, cur, roots):
            return f'redirect outside cwd: {t}'
    if not w:
        return None
    name, args = os.path.basename(w[0]), w[1:]
    base = re.sub(r'(?<=[a-z])[\d.]+$', '', name)  # python3.12 -> python
    if name in RISKY_CMDS:
        return RISKY_CMDS[name]
    for pre, why in RISKY_CMD_PREFIXES.items():
        if name.startswith(pre):
            return why
    if pipe_in and base in PIPE_SHELLS:
        return f'pipe into {name}'
    if base in PIPE_SHELLS | PIPE_LANGS and (st['fetch_in_pipe'] and pipe_in or st['fetched']):
        return f'{name} runs downloaded or decoded code'
    if xargs and name in XARGS_RISKY:
        return f'xargs {name}'
    if base in ('python', 'pypy') and len(args) >= 2 and args[0] == '-m' and args[1] in PKG_SUBS:
        name, args = args[1], args[2:]
    r = _code_risk(base, args, cwd) or _pkg_risk(name, args)
    if r:
        return r
    if name in ('pacman', 'yay', 'paru'):
        for a in args:
            if (re.fullmatch(r'-[A-Za-z]+', a) and re.search(r'[SRUF]', a) and not re.search(r'[sipq]', a)) or a in ('--sync', '--remove', '--upgrade'):
                return f'{name}: package change'
    if name == 'git':
        r = _git_risk(args)
        if r:
            return r
    if name == 'rm':
        if any(re.fullmatch(r'-[a-zA-Z]*[rRf][a-zA-Z]*', a) or a in ('--recursive', '--force', '--no-preserve-root') for a in args):
            return 'rm -r/-f'
        if any(re.search(r'[*?\[]', a) for a in args):
            return 'rm with a glob'
    if name in ('chmod', 'chown', 'chgrp') and any(re.fullmatch(r'-[a-zA-Z]*R[a-zA-Z]*', a) or a == '--recursive' for a in args):
        return f'{name} -R'
    if name == 'make' and any(a in ('install', 'uninstall', 'distclean') for a in args):
        return f'make {[a for a in args if a in ("install", "uninstall", "distclean")][0]}'
    if name == 'find' and any(a in ('-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprintf', '-fls') for a in args):
        return 'find with -exec or -delete'
    if name == 'base64' and any(a in ('--decode', '-D') or re.fullmatch(r'-[a-zA-Z]*d[a-zA-Z]*', a) for a in args):
        return 'base64 decode'
    if name in FETCHERS:
        st['fetched'] = st['fetched'] or name in ('curl', 'wget', 'nc', 'ncat', 'fetch')
        st['fetch_in_pipe'] = True
    if name not in ('echo', 'printf', 'true', 'false'):
        for a in ([w[0]] if '/' in w[0] else []) + args:
            e = _escapes(a, cur, roots)
            if e:
                return f'path outside cwd: {e}'
    if name == 'cd':
        tgt = [a for a in args if not a.startswith('-')]
        if not tgt or tgt[0] in ('-', '~'):
            return 'cd outside cwd'
        full = os.path.realpath(os.path.join(cur, os.path.expanduser(tgt[0])))
        if not _inside(full, roots):
            return f'path outside cwd: {tgt[0]}'
        cur_ref[0] = full
    return None


def _risky(cmd: str, cwd: str) -> str | None:
    if not cmd.strip():
        return None
    if '\n' in cmd or '\r' in cmd or '\x00' in cmd:
        return 'multi-line command'
    if '`' in cmd or '$(' in cmd:
        return 'command substitution'
    m = SECRET_RE.search(cmd)
    if m:
        return f'touches secrets: {m.group(0)}'
    try:
        segs = _split(cmd)
    except ValueError as e:
        hit = re.search(r'\b(sudo|doas|su|pkexec|rm|dd|mkfs\S*|shred|eval|kill|pkill|killall|curl|wget|git)\b', cmd)
        return f'cannot parse ({e})' + (f', mentions {hit.group(1)}' if hit else '')
    if re.search(r'\$[A-Za-z_{]', ' '.join(' '.join(sg[0] + sg[1]) for sg in segs)):
        return 'shell variable in command'
    roots = _roots(cwd)
    cur_ref = [os.path.realpath(cwd)]
    st = {'fetched': False, 'fetch_in_pipe': False}
    for words, redirs, pipe_in in segs:
        if not pipe_in:
            st['fetch_in_pipe'] = False
        r = _segment_risk(words, redirs, pipe_in, st, cur_ref, roots, cwd)
        if r:
            return r
    return None


def risky(cmd: str, cwd: str | None = None) -> str | None:
    """Why this shell command needs the user's ok in auto mode (a short reason), or None when it may run unasked."""
    cwd = cwd or MODE['cwd']
    rules = _load_rules()
    for rx in _user_regexes(rules, 'bh_local_risky'):
        if rx.search(cmd):
            return f'rules.json: {rx.pattern}'
    try:
        reason = _risky(cmd, cwd)
    except Exception as e:  # an analysis bug must never wave a command through
        return f'could not analyse command ({type(e).__name__})'
    if reason and not re.search(r'[;&|`\n]|\$\(', cmd):  # bh_local_safe only clears single commands, never chains
        if any(rx.fullmatch(cmd.strip()) for rx in _user_regexes(rules, 'bh_local_safe')):
            return None
    return reason



def confirm_cmd(cmd: str) -> bool:
    """Claude Code style permission menu. Defaults to No, so a stray Enter never runs a command."""
    if clean(cmd) != cmd:  # escape codes, bidi or zero-width characters could redraw this prompt and hide what really runs
        out(f'  {RED}refused: the command contains control or invisible characters: {clean(cmd)!r}{RESET}')
        return False
    reason = None
    if MODE['auto']:
        reason = risky(cmd)
        if reason is None:
            shown = cmd if len(cmd) < width() - 10 else cmd[:width() - 13] + '...'
            out(f'{DIM}  auto: {shown}{RESET}')
            return True
    out(f'{DIM}  ┌─ command{RESET}' if reason is None else f'{DIM}  ┌─{RESET} {YELLOW}needs ok: {clean(reason)}{RESET}')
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
                f'{GREY}  writes: {"off" if read_only else ("on, safe shell commands run unasked (auto)" if MODE["auto"] else "on, shell commands ask first")}{RESET}'])


def help_text() -> str:
    rows = [('Enter', 'send'), ('Alt+Enter / Ctrl+J / \\', 'new line'), ('Ctrl+V', 'paste text or image'),
            ('Ctrl+R', 'search history'), ('Up / Down', 'previous / next message'), ('/', 'command menu'),
            ('Shift+Tab', 'toggle auto-approve for shell commands'), ('Ctrl+C', 'stop a reply, clear line, twice to quit'), ('Ctrl+D', 'quit (empty line)')]
    cmds = [f'{ORANGE}{c:<9}{RESET}{GREY}{d}{RESET}' for c, d in COMMANDS.items()]
    return ('\n' + f'{BOLD}Shortcuts{RESET}\n' + '\n'.join(f'  {k:<24}{GREY}{d}{RESET}' for k, d in rows)
            + f'\n\n{BOLD}Commands{RESET}\n' + '\n'.join('  ' + c for c in cmds)
            + f'\n\n{GREY}Paste or drop an image file path to attach it. Tools: notes, memory, files, edit, shell (asks first, unless auto-approve is on).{RESET}\n')


def status_text(cwd, read_only: bool) -> str:
    rows = [('model', la.MODEL), ('vision', la.VISION), ('server', la.HOST), ('context', f'{la.CTX} tokens'), ('cwd', str(cwd)),
            ('writes', 'off' if read_only else 'on'), ('shell', 'off' if read_only else ('auto-approve, risky ones ask' if MODE['auto'] else 'ask every time')), ('forwarding', 'on' if la.delegate_on() else 'off (BH_LOCAL_DELEGATE=1 to enable)')]
    return '\n'.join(f'  {GREY}{k:<11}{RESET}{v}' for k, v in rows)


def run(cwd: str, read_only: bool, auto: bool = False) -> None:
    la.ensure_server()
    la.RUN_SHELL = not read_only
    MODE['shell'] = not read_only
    MODE['cwd'] = str(Path(cwd).expanduser().resolve())
    MODE['auto'] = bool(not read_only and (auto or os.environ.get('BH_LOCAL_AUTO') == '1'))
    state = State()
    tools = la.Tools(cwd, not read_only, confirm=confirm_cmd)
    MODE['cwd'] = str(tools.cwd)
    system = la.SYSTEM + (' Use edit_file for small changes to existing files and run_shell to run tests or commands; the user approves each command, or auto mode runs the safe ones.' if not read_only else '')
    messages: list[dict] = [{'role': 'system', 'content': system}]
    STATE.mkdir(parents=True, exist_ok=True)

    def message():
        return [('class:rule', '─' * width() + '\n'), ('class:prompt', '> ')]

    def toolbar():
        right = f'{la.MODEL} '
        left = ' ? for shortcuts' + (f'  ·  {len(state.images)} image(s)' if state.images else '')
        mode = '' if read_only else ('  ·  auto-approve on (shift+tab)' if MODE['auto'] else '  ·  shift+tab: auto-approve')
        pad = ' ' * max(1, width() - len(left) - len(mode) - len(right))
        return [('class:rule', '─' * width() + '\n'), ('class:hint', left), ('class:auto' if MODE['auto'] else 'class:hint', mode), ('class:hint', pad + right)]

    session: PromptSession = PromptSession(
        message=message, history=FileHistory(str(STATE / 'chat-history')), auto_suggest=AutoSuggestFromHistory(),
        key_bindings=build_bindings(state), multiline=True, prompt_continuation=lambda w, n, s: '  ',
        completer=SlashCompleter(), complete_while_typing=True, bottom_toolbar=toolbar, reserve_space_for_menu=0,
        style=Style.from_dict({'bottom-toolbar': 'noreverse', 'rule': '#555555', 'hint': '#888888', 'auto': '#d77757', 'prompt': 'bold',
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
        if line in ('/auto', '/ask'):
            out(set_auto(line == '/auto') + '\n')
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


def main() -> None:
    import argparse
    ap = argparse.ArgumentParser(description='bh-local terminal chat (usually started as: bh-local, i.e. local_agent.py chat).')
    ap.add_argument('--cwd', default=os.getcwd())
    ap.add_argument('--read-only', action='store_true')
    ap.add_argument('--auto', action='store_true', help='start in auto-approve mode: safe shell commands run unasked, risky ones still ask (also BH_LOCAL_AUTO=1)')
    a = ap.parse_args()
    run(a.cwd, a.read_only, a.auto)


if __name__ == '__main__':
    main()
