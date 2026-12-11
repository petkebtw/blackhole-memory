"""auto_allow: strict ALLOWLIST that decides which shell commands bh-local auto mode may run without asking.

Fails closed: check() returns None only when the whole command is understood and every part is on the list.
Anything else returns a short reason and the caller shows the Yes/No menu.

How it works (see plugin/README.md, "bh-local auto mode"):
  1. The raw string is screened: ASCII only, no control chars, none of  ; & < > ` $ ( ) { } ! \\ # newline, and ~ only
     inside a word (HEAD~1). Glob characters * ? [ ] are accepted only inside quotes, for pattern arguments.
  2. A single trailing `2>&1` and up to 3 `|` stages are split out by hand; the later stages must be plain filters.
  3. Each stage is tokenized twice (own strict tokenizer and shlex) and both must agree.
  4. argv[0] must be a bare name in ALLOW. Its validator accepts only listed flags and checks every path operand with
     realpath() against the allowed roots, so symlinks, `..` and relative names cannot escape.

To extend: add a row to ALLOW (Spec for flag-style commands or a function for odd ones), or put
{"cmd": "name", "args": "regex"} rows under "bh_local_safe" in ~/.config/blackhole-memory/rules.json.
"""
from __future__ import annotations

import os
import re
import shlex
import shutil
from dataclasses import dataclass, field

SECRET_RE = re.compile(
    r'(\.ssh\b|\.gnupg\b|(?<![\w])\.env|credential|(?<![\w])tokens?\b|(?<![\w])secrets?\b|id_rsa|id_ed25519|id_ecdsa|\.netrc|\.aws\b|'
    r'\.kube\b|\.pgpass|\.npmrc|\.pypirc|\.docker/config|\.config/[^/\s]+/secret|\.password|passwd\b|shadow\b|private[_-]?key|\.pem\b|'
    r'\.key\b|\.p12\b|\.pfx\b|\.keystore\b|\.kdbx\b|\.mozilla|\.config/(google-chrome|chromium|BraveSoftware|vivaldi|opera)|'
    r'Login Data|cookies\.sqlite|key[34]\.db|\.age\b|\.gpg\b)', re.I)

BANNED_RAW = re.compile(r'[;&<>`$(){}!\\#\n\r\x00]')
GLOB = re.compile(r'[*?\[\]]')
TILDE_OK = re.compile(r'(?<=[A-Za-z0-9_])~(?=\d|$| )')
TOKEN_RE = re.compile(r"""('[^']*'|"[^"]*"|[^\s'"]+)(?= |$)""")
MAX_STAGES = 3

NUM = re.compile(r'[+-]?\d+')
SAFE_STR = re.compile(r'[\w .,:=+@/-]*')  # no glob chars, no slash tricks beyond text; checked as plain text
FMT = re.compile(r'[\w%. ,:+-]*')

# Names that may never be added through rules.json, whatever the argument regex says.
EXTRA_DENY = {
    'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash', 'busybox', 'env', 'xargs', 'timeout', 'nohup', 'time',
    'nice', 'ionice', 'stdbuf', 'setsid', 'command', 'builtin', 'exec', 'eval', 'source', 'sudo', 'doas', 'su', 'pkexec',
    'python', 'python2', 'python3', 'pypy', 'perl', 'ruby', 'node', 'nodejs', 'php', 'lua', 'deno', 'bun', 'awk', 'gawk',
    'mawk', 'nawk', 'sed', 'vim', 'vi', 'nvim', 'nano', 'ed', 'ex', 'emacs', 'less', 'more', 'man', 'tar', 'zip', 'unzip',
    'rsync', 'ssh', 'scp', 'sftp', 'curl', 'wget', 'nc', 'ncat', 'socat', 'telnet', 'docker', 'podman', 'kubectl', 'systemctl',
    'rm', 'rmdir', 'dd', 'chmod', 'chown', 'ln', 'kill', 'pkill', 'killall', 'find', 'tee', 'script', 'watch', 'expect', 'gdb',
    'make', 'cmake', 'pip', 'pip3', 'npm', 'npx', 'yarn', 'pnpm', 'cargo', 'go', 'gem', 'apt', 'dnf', 'pacman', 'emerge',
}
REASON_HINTS = {  # nicer text for common names; anything else gets "not on the auto-approve list"
    **{c: f'{c}: privilege escalation' for c in ('sudo', 'doas', 'su', 'pkexec', 'run0')},
    **{c: f'{c}: runs arbitrary code' for c in ('sh', 'bash', 'zsh', 'dash', 'env', 'xargs', 'timeout', 'nohup', 'time', 'nice', 'ionice',
                                                'stdbuf', 'awk', 'gawk', 'sed', 'perl', 'ruby', 'node', 'php', 'vim', 'vi', 'eval', 'exec')},
    **{c: f'{c}: deletes or overwrites' for c in ('rm', 'rmdir', 'dd', 'shred', 'truncate', 'ln', 'chmod', 'chown')},
    **{c: f'{c}: network or remote access' for c in ('curl', 'wget', 'nc', 'ssh', 'scp', 'rsync', 'socat')},
    **{c: f'{c}: kills processes' for c in ('kill', 'pkill', 'killall')},
    **{c: f'{c}: package change' for c in ('pip', 'pip3', 'npm', 'yarn', 'pnpm', 'apt', 'dnf', 'pacman', 'emerge', 'gem')},
}


class Refuse(Exception):
    """Raised by validators: the message becomes the 'needs ok' reason."""


@dataclass
class Ctx:
    cwd: str
    roots: list[str]
    cmd_roots: list[str] = field(default_factory=list)  # where this command may write: cwd only


def inside(path: str, roots: list[str]) -> bool:
    return any(path == r or path.startswith(r.rstrip(os.sep) + os.sep) for r in roots)


def path_ok(tok: str, ctx: Ctx, roots: list[str] | None = None) -> str:
    """Resolved real path of an operand, or raise Refuse. Every path-like operand goes through here, relative ones too."""
    if not tok or tok.startswith('~') or GLOB.search(tok):
        raise Refuse(f'odd path: {tok!r}')
    roots = roots or ctx.roots
    if SECRET_RE.search(tok):
        raise Refuse(f'touches secrets: {tok}')
    full = tok if os.path.isabs(tok) else os.path.join(ctx.cwd, tok)
    rp = os.path.realpath(full)
    if not inside(rp, roots):
        raise Refuse(f'path outside cwd: {tok}')
    for r in roots:
        if inside(rp, [r]):
            rel = rp[len(r):]
            if SECRET_RE.search(rel):
                raise Refuse(f'touches secrets: {tok}')
            break
    return rp


def _kind_ok(kind: str, val: str, ctx: Ctx) -> None:
    if kind == 'num':
        ok = bool(NUM.fullmatch(val))
    elif kind == 'str':
        ok = bool(SAFE_STR.fullmatch(val)) and not GLOB.search(val)
    elif kind == 'fmt':
        ok = bool(FMT.fullmatch(val))
    elif kind == 'pat':
        ok = True
    elif kind == 'char':
        ok = len(val) == 1
    elif kind == 'path':
        path_ok(val, ctx)
        return
    elif kind.startswith('re:'):
        ok = bool(re.fullmatch(kind[3:], val))
    elif kind.startswith('enum:'):
        ok = val in kind[5:].split(',')
    else:
        ok = False
    if not ok:
        raise Refuse(f'argument not allowed: {val!r}')


@dataclass
class Spec:
    flags: frozenset = frozenset()          # exact flags without a value
    short: str = ''                         # letters allowed inside a short cluster such as -la
    val: dict = field(default_factory=dict)  # flag -> kind of its value (num, str, fmt, pat, path, enum:a,b, re:...)
    pos: str = 'paths'                      # paths | none | strs | pat+paths
    min_pos: int = 0
    max_pos: int = 99
    numshort: bool = False                  # accepts -5 (head/tail)
    pat_flags: frozenset = frozenset()      # flags that supply the pattern (grep -e), so no positional pattern
    pos_kind: str = 'str'                   # kind for 'strs' operands


def S(flags='', short='', val=None, **kw) -> Spec:
    return Spec(flags=frozenset(flags.split()), short=short, val=val or {}, **kw)


def parse(args: list[str], sp: Spec, ctx: Ctx) -> list[str]:
    """Validate options against the spec; return the positional operands (already validated for their kind)."""
    pos: list[str] = []
    seen_pat = False
    i, end = 0, False
    while i < len(args):
        a = args[i]
        i += 1
        if end or not a.startswith('-') or a == '-':
            pos.append(a)
            continue
        if a == '--':
            end = True
            continue

        def take(flag: str, inline: str | None) -> None:
            nonlocal i, seen_pat
            if inline is None:
                if i >= len(args):
                    raise Refuse(f'{flag} needs a value')
                inline = args[i]
                i += 1
            _kind_ok(sp.val[flag], inline, ctx)
            if flag in sp.pat_flags:
                seen_pat = True
        if a.startswith('--'):
            name, eq, v = a.partition('=')
            if name in sp.flags and not eq:
                continue
            if name in sp.val:
                take(name, v if eq else None)
                continue
            raise Refuse(f'option not on the list: {a}')
        if a in sp.flags:
            continue
        if a in sp.val:
            take(a, None)
            continue
        if sp.numshort and re.fullmatch(r'-\d+', a):
            continue
        if len(a) > 2 and a[:2] in sp.val and not a.startswith('--'):
            take(a[:2], a[2:])
            continue
        if re.fullmatch(r'-[A-Za-z]+', a) and all(ch in sp.short for ch in a[1:]):
            continue
        raise Refuse(f'option not on the list: {a}')
    if sp.pos == 'none':
        if pos:
            raise Refuse(f'unexpected argument: {pos[0]!r}')
    elif sp.pos == 'strs':
        for p in pos:
            _kind_ok(sp.pos_kind, p, ctx)
    else:
        paths = pos
        if sp.pos == 'pat+paths' and not seen_pat:
            if not pos:
                raise Refuse('missing pattern')
            paths = pos[1:]
        for p in paths:
            path_ok(p, ctx)
    if not (sp.min_pos <= len(pos) <= sp.max_pos):
        raise Refuse('wrong number of arguments')
    return pos


# ---------------------------------------------------------------- per-command validators

def v_spec(sp: Spec):
    return lambda args, ctx, st: parse(args, sp, ctx) and None


def v_printf(args, ctx, st):
    if not args or not re.fullmatch(r'[\w .,:\-]*(%[sd%][\w .,:\-]*)*', args[0]):
        raise Refuse('printf format not simple')
    for a in args[1:]:
        _kind_ok('str', a, ctx)


def v_find(args, ctx, st):
    i = 0
    while i < len(args) and not args[i].startswith('-'):
        path_ok(args[i], ctx)
        i += 1
    simple = {'-print', '-empty', '-not', '-a', '-o'}
    valued = {'-name': 'pat', '-iname': 'pat', '-path': 'pat', '-ipath': 'pat', '-type': 'enum:f,d,l',
              '-maxdepth': 'num', '-mindepth': 'num', '-newer': 'path', '-size': r're:[+-]?\d+[ckMGb]?',
              '-mtime': 'num', '-mmin': 'num'}
    while i < len(args):
        a = args[i]
        i += 1
        if a in simple:
            continue
        if a in valued and i < len(args):
            _kind_ok(valued[a], args[i], ctx)
            i += 1
            continue
        raise Refuse(f'find {a}: not on the list')


GIT_BAD_CONFIG = re.compile(
    r'fsmonitor|pager|external|textconv|sshcommand|hookspath|editor|askpass|\bprogram\b|credential|\bcommand\b|\bclean\b|\bsmudge\b|'
    r'\bprocess\b|^\s*\[\s*alias|^\s*\[\s*include|\[\s*url|proxy|\bexec\b|\bcmd\b|\btool\b|\bdriver\b', re.I | re.M)


# Global/system config: only settings that make read-only git commands run a program.
GIT_BAD_GLOBAL = re.compile(r'fsmonitor|pager|external|textconv|sshcommand|hookspath|editor|askpass|\bsmudge\b|\bclean\b|\bprocess\b', re.I)


def _git_dir_config(cwd: str) -> str | None:
    d = cwd
    while True:
        g = os.path.join(d, '.git')
        if os.path.isdir(g):
            return os.path.join(g, 'config')
        if os.path.exists(g):
            return None  # .git file (worktree/submodule): cannot vouch for it
        parent = os.path.dirname(d)
        if parent == d:
            return ''
        d = parent


GIT_LOG_VAL = {'-n': 'num', '--max-count': 'num', '--since': 'str', '--until': 'str', '--author': 'str', '--grep': 'str',
               '--format': 'fmt', '--pretty': 'fmt', '--abbrev': 'num', '--diff-filter': 'str', '--date': 'str', '-U': 'num',
               '--unified': 'num'}
GIT_LOG_FLAGS = ('--stat --name-only --name-status --oneline --graph --decorate --no-color --color --cached --staged -p --patch '
                 '--shortstat --numstat --abbrev-commit --no-merges --merges --reverse --all --first-parent --summary --no-patch '
                 '--no-decorate --stat-only --root --follow -s --check --compact-summary --word-diff --no-ext-diff --no-textconv')
GIT_SUBS = {
    'status': S('-s -b --short --branch --porcelain --ignored --no-ahead-behind -sb -bs', val={'-u': 'enum:no,normal,all', '--porcelain': 'enum:v1,v2'}),
    'diff': S(GIT_LOG_FLAGS, val=GIT_LOG_VAL, numshort=True),
    'log': S(GIT_LOG_FLAGS, val=GIT_LOG_VAL, numshort=True),
    'show': S(GIT_LOG_FLAGS, val=GIT_LOG_VAL, numshort=True),
    'blame': S('-w -l -e --show-email', val={'-L': r're:\d+,\d+'}, min_pos=1, max_pos=2),
    'rev-parse': S('--abbrev-ref --short --show-toplevel --is-inside-work-tree --verify --git-dir --show-prefix --show-cdup --symbolic-full-name'),
    'ls-files': S('-c -o -m -d -s --cached --others --modified --deleted --exclude-standard --stage'),
}


def v_git(args, ctx, st):
    i = 0
    while i < len(args) and args[i].startswith('-'):
        if args[i] not in ('--no-pager', '--no-optional-locks'):
            raise Refuse(f'git {args[i]}: not allowed (-c, -C, --git-dir, --work-tree, --exec-path run or redirect git)')
        i += 1
    if i >= len(args):
        raise Refuse('git without subcommand')
    sub, rest = args[i], args[i + 1:]
    cfg = _git_dir_config(ctx.cwd)
    if cfg is None:
        raise Refuse('git: .git is a file (worktree), cannot vouch for its config')
    if cfg:
        gdir = os.path.dirname(cfg)
        if os.path.exists(os.path.join(gdir, 'commondir')):
            raise Refuse('git: shared git dir (worktree), cannot vouch for its config')
        home = os.path.expanduser('~')
        for f in (cfg, os.path.join(gdir, 'config.worktree'), os.path.join(home, '.gitconfig'),
                  os.path.join(home, '.config', 'git', 'config'), '/etc/gitconfig'):
            bad = GIT_BAD_CONFIG if f in (cfg, os.path.join(gdir, 'config.worktree')) else GIT_BAD_GLOBAL
            try:
                with open(f, errors='replace') as fh:
                    if bad.search(fh.read()):
                        raise Refuse(f'git: {f} defines commands (pager, fsmonitor, alias, ...)')
            except OSError:
                pass
    if sub == 'branch':
        listing = '--list' in rest
        sp = S('-a -r -v -vv --list --show-current --all --remotes --verbose', val={'--contains': 'str', '--merged': 'str', '--no-merged': 'str'},
               pos='strs' if listing else 'none')
        parse(rest, sp, ctx)
    elif sub == 'remote':
        if rest not in ([], ['-v'], ['--verbose']):
            raise Refuse('git remote: only -v is allowed')
    elif sub == 'config':
        if len(rest) != 2 or rest[0] not in ('--get', '--get-all') or not re.fullmatch(r'[A-Za-z][\w.-]*', rest[1]) or \
                re.search(r'url|token|password|secret|credential|helper|sshcommand|pager|alias', rest[1], re.I):
            raise Refuse('git config: only --get <plain key>')
    elif sub in GIT_SUBS:
        parse(rest, GIT_SUBS[sub], ctx)
    else:
        raise Refuse(f'git {sub}: not on the auto-approve list')


PYTEST = S('-q -v -vv -x -s --co --collect-only --lf --ff -ra -rA --no-header', short='qvxsr',
           val={'-k': r're:[\w .]+', '-m': r're:[\w .]+', '--tb': 'enum:auto,long,short,line,native,no', '--maxfail': 'num',
                '--durations': 'num'}, pos='paths')


def _nodeids(args, ctx):
    for a in args:
        if '::' in a:
            path_ok(a.split('::', 1)[0], ctx)


def v_pytest(args, ctx, st):
    pos = parse([a for a in args], Spec(flags=PYTEST.flags, short=PYTEST.short, val=PYTEST.val, pos='strs', pos_kind='pat'), ctx)
    for a in pos:
        path_ok(a.split('::', 1)[0], ctx)


def v_python(args, ctx, st):
    if len(args) < 2 or args[0] != '-m':
        raise Refuse('python: only -m py_compile')
    if args[1] == 'py_compile':
        pos = parse(args[2:], S(pos='paths', min_pos=1), ctx)
        for p in pos:
            if not p.endswith('.py'):
                raise Refuse('py_compile: .py files only')
        return None
    raise Refuse(f'python -m {args[1]}: not on the list')


def v_ruff(args, ctx, st):
    if not args or args[0] != 'check':
        raise Refuse('ruff: only check')
    parse(args[1:], S('-q --no-cache --statistics --show-fixes', val={'--output-format': 'enum:concise,full,json,text,grouped',
                                                                       '--select': r're:[\w,]+', '--ignore': r're:[\w,]+'}), ctx)


def v_eslint(args, ctx, st):
    parse(args, S('--no-fix --quiet --no-eslintrc', val={'--max-warnings': 'num', '-f': 'enum:stylish,json,compact,unix',
                                                       '--format': 'enum:stylish,json,compact,unix'}), ctx)


def v_tsc(args, ctx, st):
    if '--noEmit' not in args:
        raise Refuse('tsc: only with --noEmit')
    parse(args, S('--noEmit --pretty', val={'-p': 'path', '--project': 'path'}, pos='none'), ctx)


def v_npm(args, ctx, st):
    if args == ['test']:
        return None
    if len(args) == 2 and args[0] == 'run' and args[1] in ('test', 'lint', 'build', 'check'):
        return None
    raise Refuse('npm: only test or run test|lint|build|check')


def v_cargo(args, ctx, st):
    if not args or args[0] not in ('check', 'test', 'build', 'clippy'):
        raise Refuse('cargo: only check, test, build, clippy')
    parse(args[1:], S('--release -q --quiet --all --workspace --lib --bins --all-targets --all-features --locked --offline',
                      val={'-p': 'str', '--package': 'str'}, pos='strs', pos_kind='re:[\\w:]+', max_pos=1), ctx)


def v_make(args, ctx, st):
    if not args or len(args) > 3 or any(a not in ('build', 'test', 'lint', 'check', 'all') for a in args):
        raise Refuse('make: only targets build, test, lint, check, all')


def v_go(args, ctx, st):
    if not args or args[0] not in ('vet', 'test', 'build'):
        raise Refuse('go: only vet, test, build')
    parse(args[1:], S('-v -race --short -short', val={'-run': r're:[\w]+', '-count': 'num', '-timeout': r're:\d+[smh]'}), ctx)


WRITE_DENY_NAMES = re.compile(
    r'(^|/)(makefile|gnumakefile|conftest\.py|package\.json|setup\.py|setup\.cfg|pyproject\.toml|tox\.ini|pytest\.ini|noxfile\.py|'
    r'\.envrc|cargo\.toml|build\.rs|go\.mod|tsconfig\.json|sitecustomize\.py|usercustomize\.py|\.git[\w.-]*|eslint\.config\.\w+|'
    r'\.eslintrc[\w.]*|[\w.-]*\.pth|\.bashrc|\.profile|\.zshrc|\.npmrc)$', re.I)


def _write_target(tok: str, ctx: Ctx) -> str:
    cwd_only = [os.path.realpath(ctx.cwd)]
    rp = path_ok(tok, ctx, cwd_only)
    if WRITE_DENY_NAMES.search(rp) or inside(rp, [os.path.join(cwd_only[0], '.git')]):
        raise Refuse(f'would write a build/config/git file: {tok}')
    return rp


def v_mkdir(args, ctx, st):
    pos = parse(args, S('-p -v', pos='paths', min_pos=1), ctx)
    for p in pos:
        _write_target(p, ctx)


def v_touch(args, ctx, st):
    pos = parse(args, S(pos='paths', min_pos=1), ctx)
    for p in pos:
        _write_target(p, ctx)


def _cpmv(name):
    def v(args, ctx, st):
        pos = parse(args, S('-v -n', pos='paths', min_pos=2, max_pos=2), ctx)
        src_tok, dst_tok = pos
        src = _write_target(src_tok, ctx)
        if os.path.islink(os.path.join(ctx.cwd, src_tok)) or not os.path.lexists(src):
            raise Refuse(f'{name}: source must be an existing non-symlink')
        if name == 'cp' and not os.path.isfile(src):
            raise Refuse('cp: regular files only')
        dst = _write_target(dst_tok, ctx)
        if os.path.isdir(dst):
            dst = os.path.join(dst, os.path.basename(src))
            _write_target(os.path.relpath(dst, ctx.cwd), ctx)
        if os.path.lexists(dst):
            raise Refuse(f'{name}: destination exists (would overwrite)')
        if not os.path.isdir(os.path.dirname(dst)):
            raise Refuse(f'{name}: destination folder missing')
    return v


READ = S  # readability alias
ALLOW: dict = {
    'ls': v_spec(S('--all --almost-all --classify --human-readable --recursive --reverse --color', short='lahAF1RSdtrispcuUvqL',
                   val={'--color': 'enum:never,auto,always'})),
    'cat': v_spec(S('--number --show-all', short='nbsAET')),
    'head': v_spec(S(short='qv', val={'-n': 'num', '-c': 'num'}, numshort=True)),
    'tail': v_spec(S(short='qv', val={'-n': 'num', '-c': 'num'}, numshort=True)),
    'wc': v_spec(S('--lines --words --bytes --chars', short='lwcmL')),
    'grep': v_spec(S('--ignore-case --invert-match --line-number --count --files-with-matches --word-regexp --fixed-strings',
                     short='ivnclLhHwxFEoqsaI', val={'-m': 'num', '-A': 'num', '-B': 'num', '-C': 'num', '-e': 'pat', '-f': 'path',
                                                      '--color': 'enum:never,auto,always', '--regexp': 'pat', '--max-count': 'num'},
                     pos='pat+paths', pat_flags=frozenset({'-e', '-f', '--regexp'}))),
    'rg': v_spec(S('--no-heading --line-number --ignore-case --smart-case --fixed-strings --word-regexp '
                   '--files-with-matches --count --no-line-number --invert-match --only-matching --with-filename --no-filename',
                   short='nilcwFSsvoHhl', val={'-e': 'pat', '-t': 'str', '-T': 'str', '-A': 'num', '-B': 'num', '-C': 'num',
                                               '-m': 'num', '--max-depth': 'num', '--type': 'str', '--color': 'enum:never,auto,always'},
                 pos='pat+paths', pat_flags=frozenset({'-e'}))),
    'file': v_spec(S('-b -i --mime-type --brief --mime', short='bi')),
    'stat': v_spec(S(short='L', val={'-c': 'fmt', '--format': 'fmt'})),
    'pwd': v_spec(S(pos='none')),
    'echo': v_spec(S('-n', pos='strs', pos_kind='str')),
    'printf': v_printf,
    'date': v_spec(S('-u -R', pos='strs', pos_kind='re:\\+[\\w%. :+-]*', max_pos=1)),
    'whoami': v_spec(S(pos='none')),
    'uname': v_spec(S(short='asnrvmpio', pos='none')),
    'du': v_spec(S(short='shacxkmb', val={'-d': 'num', '--max-depth': 'num'})),
    'df': v_spec(S(short='hTikPa')),
    'tree': v_spec(S(short='adfiCnDF', val={'-L': 'num'})),
    'sort': v_spec(S(short='nrufbdhMV', val={'-k': r're:\d[\d.,bnr]*', '-t': 'char'})),
    'uniq': v_spec(S(short='cdui', val={'-f': 'num', '-s': 'num', '-w': 'num'}, max_pos=1)),
    'diff': v_spec(S('--brief --unified --color', short='uqrbwBiy', val={'-U': 'num'}, min_pos=2, max_pos=2)),
    'cut': v_spec(S(short='sz', val={'-d': 'char', '-f': r're:[\d,-]+', '-c': r're:[\d,-]+', '-b': r're:[\d,-]+'})),
    'tr': v_spec(S(short='dsc', pos='strs', pos_kind='re:[\\w .,:-]*', min_pos=1, max_pos=2)),
    'basename': v_spec(S(pos='strs', pos_kind='str', min_pos=1, max_pos=2)),
    'dirname': v_spec(S(pos='strs', pos_kind='str', min_pos=1, max_pos=5)),
    'realpath': v_spec(S(short='ems', min_pos=1)),
    'which': v_spec(S(short='a', pos='strs', pos_kind='str', min_pos=1)),
    'type': v_spec(S(pos='strs', pos_kind='str', min_pos=1)),
    'true': v_spec(S(pos='none')),
    'false': v_spec(S(pos='none')),
    'find': v_find,
    'git': v_git,
    'python3': v_python,
    'python': v_python,
    'ruff': v_ruff,
    'tsc': v_tsc,
    'mkdir': v_mkdir,
    'touch': v_touch,
    'cp': _cpmv('cp'),
    'mv': _cpmv('mv'),
}
# Commands that only read stdin or print: allowed as 2nd/3rd stage of a pipe. Writers and runners stay single.
PIPE_STAGE = {'head', 'tail', 'wc', 'sort', 'uniq', 'grep', 'cut', 'tr'}
WRITERS = {'mkdir', 'touch', 'cp', 'mv'}
RUNNERS = {'python3', 'python', 'ruff', 'tsc'}  # static checks only; anything that runs repo code (pytest, npm, make, cargo, go, eslint) always asks


def _tokenize(stage: str) -> list[str]:
    """Own strict tokenizer; each word is wholly unquoted, wholly 'single' or wholly "double" quoted. Must agree with shlex."""
    toks, quoted = [], []
    pos = 0
    s = stage.strip(' ')
    while pos < len(s):
        m = TOKEN_RE.match(s, pos)
        if not m:
            raise Refuse('quotes or spacing not simple')
        raw = m.group(1)
        q = raw[0] in '\'"'
        toks.append(raw[1:-1] if q else raw)
        quoted.append(q)
        pos = m.end()
        while pos < len(s) and s[pos] == ' ':
            pos += 1
    lex = shlex.shlex(s, posix=True)
    lex.whitespace_split = True
    lex.commenters = ''
    try:
        ref = list(lex)
    except ValueError:
        raise Refuse('cannot parse (unbalanced quotes)')
    if ref != toks or shlex.split(shlex.join(toks)) != toks:
        raise Refuse('parser differential: tokens disagree')
    for t, q in zip(toks, quoted):
        if not q and GLOB.search(t):
            raise Refuse('unquoted glob character')
    return toks


def screen_raw(cmd: str) -> None:
    if not cmd.strip():
        raise Refuse('empty command')
    if len(cmd) > 2000:
        raise Refuse('command too long')
    for ch in cmd:
        o = ord(ch)
        if o > 126 or (o < 32 and ch != ' ') or o == 127:
            raise Refuse(f'control or non-ASCII character ({ch!r})')


def screen_stage(st: str) -> None:
    m = BANNED_RAW.search(st)
    if m:
        raise Refuse(f'shell syntax not auto-approved: {m.group(0)!r}')
    for t in re.finditer('~', st):
        i = t.start()
        if i == 0 or not re.match(r'[A-Za-z0-9_]', st[i - 1]) or (i + 1 < len(st) and not re.match(r'[\d ]', st[i + 1])):
            raise Refuse('tilde (home expansion) not auto-approved')


def _resolve_bin(name: str) -> None:
    if any(not os.path.isabs(p) for p in os.environ.get('PATH', '').split(os.pathsep)):
        raise Refuse('PATH has relative entries')
    found = shutil.which(name)
    if found and os.path.realpath(found).startswith(('/tmp/', '/var/tmp/', '/dev/shm/')):
        raise Refuse(f'{name} resolves to a temp folder')


def _extra_rule(name: str, args: list[str], extras: list[dict], ctx: Ctx) -> bool:
    for row in extras:
        if row['cmd'] == name and re.fullmatch(row['args'], ' '.join(args)):
            for a in args:
                if not a.startswith('-') and (('/' in a) or ('.' in a) or os.path.exists(os.path.join(ctx.cwd, a))):
                    path_ok(a, ctx)
            return True
    return False


def clean_extras(rules_rows) -> list[dict]:
    """Valid bh_local_safe rows only: {"cmd": bare name, "args": regex}; names on EXTRA_DENY are dropped."""
    out = []
    for r in rules_rows or []:
        if not isinstance(r, dict) or not isinstance(r.get('cmd'), str) or not isinstance(r.get('args'), str):
            continue
        n = r['cmd']
        if not re.fullmatch(r'[A-Za-z][\w+.-]*', n) or n in EXTRA_DENY or n.startswith(('python', 'mkfs', 'perl', 'ruby', 'php')):
            continue
        try:
            re.compile(r['args'])
        except re.error:
            continue
        out.append({'cmd': n, 'args': r['args']})
    return out


def check(cmd: str, cwd: str, roots: list[str], extras: list[dict] | None = None) -> str | None:
    """None when cmd is fully understood and allowlisted, else the reason it needs the user's ok."""
    extras = extras or []
    try:
        screen_raw(cmd)
        stages = cmd.split('|')
        if len(stages) > MAX_STAGES:
            raise Refuse('too many pipe stages')
        ctx = Ctx(cwd=os.path.realpath(cwd), roots=roots)
        n_redirect = 0
        for idx, st in enumerate(stages):
            m = re.fullmatch(r'(.*\S)\s+2>&1\s*', st)
            if m:
                n_redirect += 1
                st = m.group(1)
            if n_redirect > 1:
                raise Refuse('only one 2>&1 allowed')
            screen_stage(st)
            toks = _tokenize(st)
            if not toks:
                raise Refuse('empty pipe stage')
            name, args = toks[0], toks[1:]
            if '/' in name or not re.fullmatch(r'[A-Za-z][\w+.-]*', name):
                raise Refuse(f'command must be a bare name: {name}')
            if idx > 0 and name not in PIPE_STAGE:
                raise Refuse(f'{name} not allowed as a later pipe stage')
            if idx == 0 and len(stages) > 1 and name in WRITERS:
                raise Refuse(f'{name} not allowed inside a pipe')
            if name in ALLOW:
                _resolve_bin(name)
                ALLOW[name](args, ctx, None)
            elif name not in EXTRA_DENY and _extra_rule(name, args, extras, ctx):
                _resolve_bin(name)
            else:
                raise Refuse(REASON_HINTS.get(name, f'{name}: not on the auto-approve list'))
        return None
    except Refuse as e:
        return str(e)
