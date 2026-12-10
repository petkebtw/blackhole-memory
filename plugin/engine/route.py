#!/usr/bin/env python3
"""route: decide where delegated work runs. Local model when the GPU is free, cloud models while a game runs.

  route.py            print one line: gaming=yes vram=11.2/16.0GB local=no order=deepseek,agy,codex
  route.py --json     the full decide() dict
  route.py --selftest run the mocked tests (no GPU, no network)

decide() -> {gaming, vram_used_mb, vram_total_mb, local_ok, order, reason}
  gaming   a game-like process is running, or a non-model graphics process holds > 2 GB of VRAM (nvidia-smi).
  local_ok not gaming, or VRAM used < 35% of total (room for the local model).
  order    local_ok: local first, then cloud fallbacks. Otherwise cloud only; the caller falls back to Claude last.
Cached 10 s in <state>/route.json. Env: BH_ROUTE_CACHE_S (seconds, 0 = off), BH_ROUTE_FORCE=local|cloud (testing),
BH_CODEX_EXHAUSTED=1. rules.json (~/.config/blackhole-memory/rules.json or BH_RULES) keys:
  game_procs      list of regexes added to the built-in game patterns (matched against comm and command line)
  codex_exhausted true, or a "YYYY-MM-DD" date until which codex is skipped
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HOME = Path.home()
STATE_DIR = Path(os.environ.get('BH_STATE', HOME / '.local' / 'state' / 'bh-sync'))
CACHE_FILE = STATE_DIR / 'route.json'
HOST = os.environ.get('BH_OLLAMA_HOST', 'http://127.0.0.1:11434')
CLOUD = ['deepseek', 'agy', 'codex']
BIG_GPU_MB = 2048          # a graphics process above this counts as a game
LOCAL_MAX_USED = 0.35      # local model needs the GPU at most this full
# Command-line patterns that mean "a game is running" (searched in the process command line).
GAME_PATTERNS = [
    r'steamapps/(common|compatdata)/', r'SteamLaunch\b', r'\bsteam_app_\d+', r'(^|/)gamescope(\s|$)',
    r'(^|/)proton\b|/proton\s+(waitforexitandrun|run)', r'(^|/)(lutris|heroic|retroarch|PCSX2|pcsx2|rpcs3|dolphin-emu|yuzu|ryujinx|cemu|duckstation)\b',
    r'(^|/)(wine|wine64|wine-preloader)\S*\s+\S*\.exe', r'\.exe(\s|$).*steamapps|steamapps.*\.exe',
    r'java\b.*(minecraft|net\.minecraft|MinecraftClient)', r'(^|/)(prismlauncher|PrismLauncher)\b',
]
# Never a game even if the command line mentions one (tools that merely carry the words around).
NOT_GAME_COMM = {'claude', 'node', 'bash', 'sh', 'zsh', 'fish', 'grep', 'rg', 'ps', 'python', 'python3', 'tail', 'cat',
                 'less', 'vim', 'nvim', 'nano', 'ssh', 'tmux', 'git', 'sed', 'awk', 'opencode', 'codex', 'agy', 'bun', 'rsync',
                 'ctx_execute'}
# Wine helper processes that run for any prefix, not just games.
WINE_SYSTEM = re.compile(r'(services|winedevice|plugplay|svchost|explorer|rpcss|conhost|start|winedbg|wineboot|tabtip|steam)\.exe', re.I)
MODEL_SERVERS = re.compile(r'ollama|llama[-_.]?server|llama-cpp|bh-local|llamafile', re.I)
DESKTOP_GFX = re.compile(r'(^|/)(Xorg|X|Xwayland|picom|kwin\w*|plasmashell|gnome-shell|mutter|qs|sway|Hyprland)$')


def _rules() -> dict:
    path = Path(os.environ.get('BH_RULES', HOME / '.config' / 'blackhole-memory' / 'rules.json'))
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def _run(cmd: list[str], timeout: float = 1.5) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError):
        return ''


def read_ps() -> str:
    """One line per process: 'comm<TAB>args'."""
    return _run(['ps', '-eo', 'pid=,comm=,args='])


def read_smi() -> dict | None:
    """{'used': MB, 'total': MB, 'procs': [(name, mb)]} from nvidia-smi, or None when it is missing or fails."""
    gpu = _run(['nvidia-smi', '--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits']).strip().splitlines()
    if not gpu:
        return None
    try:
        used, total = (float(x) for x in gpu[0].split(','))
    except ValueError:
        return None
    procs: list[tuple[str, float]] = []
    # Graphics processes (type G / C+G) only show in the default table, not in --query-compute-apps.
    for line in _run(['nvidia-smi']).splitlines():
        m = re.match(r'\|\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(C\+G|G|C)\s+(.+?)\s+(\d+)MiB\s*\|', line)
        if m:
            procs.append((m.group(3), float(m.group(4))))
    for line in _run(['nvidia-smi', '--query-compute-apps=process_name,used_memory', '--format=csv,noheader,nounits']).splitlines():
        name, _, mem = line.rpartition(',')
        try:
            procs.append((name.strip(), float(mem)))
        except ValueError:
            pass
    return {'used': used, 'total': total, 'procs': procs}


def game_by_process(ps_text: str, extra: list[str]) -> str | None:
    pats = [re.compile(p, re.I) for p in GAME_PATTERNS + [p for p in extra if isinstance(p, str)]]
    me = str(os.getpid())
    for line in ps_text.splitlines():
        parts = line.split(None, 2)
        if len(parts) < 3 or parts[0] == me:
            continue
        comm, args = parts[1], parts[2]
        if comm in NOT_GAME_COMM or comm.startswith('python'):
            continue
        if 'wine' in args.lower() and WINE_SYSTEM.search(args.split()[1] if len(args.split()) > 1 else ''):
            continue
        for p in pats:
            if p.search(args) or p.search(comm):
                return comm
    return None


def game_by_vram(smi: dict | None) -> str | None:
    if not smi:
        return None
    for name, mb in smi['procs']:
        if mb > BIG_GPU_MB and not MODEL_SERVERS.search(name) and not DESKTOP_GFX.search(name):
            return f'{os.path.basename(name.split()[0])} {mb / 1024:.1f}GB'
    return None


def codex_exhausted() -> bool:
    if os.environ.get('BH_CODEX_EXHAUSTED') == '1':
        return True
    v = _rules().get('codex_exhausted')
    if v is True:
        return True
    if isinstance(v, str):
        return time.strftime('%Y-%m-%d') <= v
    return False


def _compute(ps_text: str | None = None, smi: dict | None = ..., rules: dict | None = None) -> dict:
    rules = _rules() if rules is None else rules
    ps_text = read_ps() if ps_text is None else ps_text
    smi = read_smi() if smi is ... else smi
    by_proc = game_by_process(ps_text, rules.get('game_procs') or [])
    by_vram = game_by_vram(smi)
    gaming = bool(by_proc or by_vram)
    used, total = (smi['used'], smi['total']) if smi else (0.0, 0.0)
    local_ok = (not gaming) or (total > 0 and used < LOCAL_MAX_USED * total)
    force = os.environ.get('BH_ROUTE_FORCE')
    if force == 'local':
        local_ok = True
    elif force == 'cloud':
        local_ok = False
    cloud = [a for a in CLOUD if not (a == 'codex' and codex_exhausted())]
    return {'gaming': gaming, 'vram_used_mb': round(used), 'vram_total_mb': round(total), 'local_ok': local_ok,
            'order': (['local'] if local_ok else []) + cloud,
            'reason': by_proc and f'process {by_proc}' or by_vram and f'gpu {by_vram}' or ''}


def decide(use_cache: bool = True) -> dict:
    ttl = float(os.environ.get('BH_ROUTE_CACHE_S', 10))
    if use_cache and ttl > 0:
        try:
            cached = json.loads(CACHE_FILE.read_text())
            if time.time() - cached['at'] < ttl and cached['force'] == os.environ.get('BH_ROUTE_FORCE', ''):
                return cached['d']
        except (OSError, ValueError, KeyError):
            pass
    d = _compute()
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = CACHE_FILE.with_suffix(f'.{os.getpid()}.tmp')
        tmp.write_text(json.dumps({'at': time.time(), 'force': os.environ.get('BH_ROUTE_FORCE', ''), 'd': d}))
        tmp.replace(CACHE_FILE)
    except OSError:
        pass
    return d


def line(d: dict) -> str:
    gb = lambda mb: f'{mb / 1024:.1f}'
    return (f'gaming={"yes" if d["gaming"] else "no"} vram={gb(d["vram_used_mb"])}/{gb(d["vram_total_mb"])}GB '
            f'local={"yes" if d["local_ok"] else "no"} order={",".join(d["order"])}')


# ---- local model reachability (used by bh_sync summaries) ----

def local_up() -> bool:
    try:
        urllib.request.urlopen(HOST + '/api/version', timeout=1).close()
        return True
    except OSError:
        return False


def local_model() -> str:
    if os.environ.get('BH_LOCAL_MODEL'):
        return os.environ['BH_LOCAL_MODEL']
    try:
        with urllib.request.urlopen(HOST + '/api/tags', timeout=2) as r:
            names = {m.get('name') for m in json.load(r).get('models', [])}
        for best in ('qwen3.8:27b', 'gpt-oss:20b'):
            if best in names:
                return best
    except (OSError, ValueError):
        pass
    return 'qwen3:30b-a3b-instruct-2507-q4_K_M'


# ---- self test ----

SMI_FREE = {'used': 900.0, 'total': 16311.0, 'procs': [('/usr/bin/X', 333.0), ('firefox', 175.0)]}
SMI_GAME = {'used': 11500.0, 'total': 16311.0, 'procs': [('/usr/bin/X', 333.0), ('/home/u/.steam/steamapps/common/G/game.exe', 9800.0)]}
SMI_GAME_LOW = {'used': 4200.0, 'total': 16311.0, 'procs': [('/home/u/.steam/steamapps/common/G/game.exe', 3500.0)]}
SMI_OLLAMA = {'used': 12000.0, 'total': 16311.0, 'procs': [('/usr/local/bin/ollama', 11000.0)]}
PS_IDLE = '  100 bash bash\n  200 firefox /usr/lib/firefox/firefox\n  300 claude claude -p "play steamapps/common/x.exe"\n'
PS_GAME = PS_IDLE + ' 4000 reaper reaper SteamLaunch AppId=1 -- /x/proton waitforexitandrun /h/steamapps/common/G/g.exe\n'
PS_WINE_SYS = PS_IDLE + ' 500 services.exe C:\\windows\\system32\\services.exe\n 501 wine64 wine64 C:\\windows\\system32\\winedevice.exe\n'


def selftest() -> None:
    os.environ.pop('BH_ROUTE_FORCE', None)
    os.environ['BH_CODEX_EXHAUSTED'] = '0'
    cases = [
        ('not gaming', PS_IDLE, SMI_FREE, dict(gaming=False, local_ok=True, order=['local', *CLOUD])),
        ('gaming + high vram (process+gpu)', PS_GAME, SMI_GAME, dict(gaming=True, local_ok=False, order=CLOUD)),
        ('gaming by gpu only, high vram', PS_IDLE, SMI_GAME, dict(gaming=True, local_ok=False, order=CLOUD)),
        ('gaming + low vram', PS_GAME, SMI_GAME_LOW, dict(gaming=True, local_ok=True, order=['local', *CLOUD])),
        ('no nvidia-smi, no game', PS_IDLE, None, dict(gaming=False, local_ok=True, order=['local', *CLOUD])),
        ('no nvidia-smi, game proc', PS_GAME, None, dict(gaming=True, local_ok=False, order=CLOUD)),
        ('local model server is not a game', PS_IDLE, SMI_OLLAMA, dict(gaming=False, local_ok=True, order=['local', *CLOUD])),
        ('wine system procs are not a game', PS_WINE_SYS, SMI_FREE, dict(gaming=False, local_ok=True, order=['local', *CLOUD])),
    ]
    bad = 0
    for name, ps, smi, want in cases:
        got = _compute(ps, smi, {})
        ok = all(got[k] == v for k, v in want.items())
        bad += not ok
        print(('ok   ' if ok else 'FAIL ') + name + ('' if ok else f' got {got}'))
    extra = _compute(PS_IDLE + ' 9 mygame /opt/mygame/run\n', SMI_FREE, {'game_procs': [r'/opt/mygame/']})
    ok = extra['gaming']
    bad += not ok
    print(('ok   ' if ok else 'FAIL ') + 'rules.json game_procs')
    os.environ['BH_CODEX_EXHAUSTED'] = '1'
    ok = 'codex' not in _compute(PS_GAME, SMI_GAME, {})['order']
    bad += not ok
    print(('ok   ' if ok else 'FAIL ') + 'codex exhausted skipped')
    sys.exit(1 if bad else 0)


def main() -> None:
    args = sys.argv[1:]
    if '--selftest' in args:
        selftest()
    d = decide(use_cache='--fresh' not in args)
    print(json.dumps(d) if '--json' in args else line(d))


if __name__ == '__main__':
    main()
