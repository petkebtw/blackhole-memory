#!/usr/bin/env python3
"""bh-sync: turns Claude Code sessions into notes in the memory vault.

Each real session becomes one "Record: <title>" note, written by a local model when the GPU is free, else Haiku, in a folder per
project. Topic notes link sessions that share a topic, so the black hole map draws real connections.

Commands (python3 bh_sync.py <command> ...):
  summarize [--session ID | --transcript PATH | --latest DIR] [--force] [--reason TEXT]
  backfill [--jobs N] [--limit N] [--dry-run]   summarize every real session not yet summarized
  triage [--dry-run]                            move flagged and trivially short sessions to the trash
  rebuild-index                                 rewrite project and topic notes from the state file
  statusline-tap                                statusline wrapper: passes stdin through; at 85% (5h) / 92% (7d) saves all active sessions once per window
  save-live [--reason T] PATH...                summarize these transcripts in turn (started detached by the tap)
  hook-stop / hook-session-end                  Claude Code hooks (read hook JSON on stdin)
  idle-watch ID PATH SECONDS                    summarize if the session stays idle (prompt cache about to expire)
  dedupe [--dry-run]                            trash resumed/forked copies, keep the fuller session
  refile [--dry-run]                            move sessions to the project whose files they mostly changed
  place [--dry-run] [--misfiled]                place sessions by their nearest neighbours (General first; --misfiled checks all)
  similar [--at X]                              list session pairs that are near-duplicates by meaning (review, never auto-deleted)
  retag [--dry-run]                             drop topics that contradict the project (needs owned_topics in rules.json)
  reorganize [--dry-run]                        move sessions filed under General into the project they are about
  status                                        what is summarized, trashed, and the latest usage numbers
"""
from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
PROJECTS = HOME / '.claude' / 'projects'
VAULT = Path(os.environ.get('BH_VAULT', HOME / '.local' / 'share' / 'blackhole-memory' / 'vault'))
STATE_DIR = Path(os.environ.get('BH_STATE', HOME / '.local' / 'state' / 'bh-sync'))
TRASH = HOME / '.claude' / 'session-trash'
STATE_FILE = STATE_DIR / 'state.json'
LIVE_DIR = STATE_DIR / 'live'
LOG_FILE = STATE_DIR / 'bh-sync.log'
SCRIPT = Path(__file__).resolve()

TOPICS_DIR = 'Topics'
# Folders of transcripts that are not the user's own sessions (memory observers, scratch runs, plugin tooling).
SKIP_DIR = re.compile(r'claude-mem-observer|^-tmp-|caveman-compress', re.I)
# Usage thresholds (percent): crossing one saves every active session once per limit window, before the limit hits.
FIVE_HOUR_AT = float(os.environ.get('BH_FIVE_HOUR_AT', 85))
SEVEN_DAY_AT = float(os.environ.get('BH_SEVEN_DAY_AT', 92))
# A session counts as active for the limit save when its statusline last ticked within this many seconds.
LIVE_MAX_AGE = int(os.environ.get('BH_LIVE_MAX_AGE', 12 * 3600))
# Main-conversation prompt cache lives 1 hour on subscription plans; summarize a little before it expires.
IDLE_SECONDS = int(os.environ.get('BH_IDLE_SECONDS', 55 * 60))
# A session this small is a quick question, not work worth a note.
SHORT_MAX_PROMPTS = 1
SHORT_MAX_TOOLS = 3
CONDENSED_LIMIT = 45000
FLAG_TEXT = re.compile(r"safeguards flagged|usage polic|violat(e|es|ing) our|was blocked|content filtering", re.I)
NOISE_PROMPT = re.compile(r'^\s*<(command-|local-command|system-reminder|bash-|task-notification)', re.I)
CHILD_ENV = 'BH_SYNC_CHILD'
# Optional personal routing rules, kept out of the code. Create ~/.config/blackhole-memory/rules.json (or set BH_RULES):
#   {"aliases": {"my-app-v2": "My App"},                 folder name (lowercase) -> project
#    "general_rules": [["My App", "regex on title/topics"]],   sessions started in ~ go to the first rule that matches
#    "owned_topics": {"My App Roadmap": "My App"},       topic that only belongs to one project
#    "desktop_topics": [], "non_desktop_projects": []}
def _load_rules() -> dict:
    path = Path(os.environ.get('BH_RULES', HOME / '.config' / 'blackhole-memory' / 'rules.json'))
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


_RULES = _load_rules()
PROJECT_ALIASES = {k.lower(): v for k, v in _RULES.get('aliases', {}).items()}
GENERAL_RULES = [(t, p) for t, p in _RULES.get('general_rules', [])]
OWNED_TOPICS = dict(_RULES.get('owned_topics', {}))
DESKTOP_TOPICS = set(_RULES.get('desktop_topics', []))
NON_DESKTOP_PROJECTS = set(_RULES.get('non_desktop_projects', []))


def clean_topics(project: str, title: str, topics: list[str]) -> list[str]:
    """Drop topics that contradict the project, using the optional rules.json."""
    keep = []
    for t in topics:
        owner = OWNED_TOPICS.get(t)
        if owner and project != owner and owner.lower() not in title.lower():
            continue
        if t in DESKTOP_TOPICS and project in NON_DESKTOP_PROJECTS:
            continue
        keep.append(t)
    return keep or topics[:1]


def refine_project(project: str, title: str, topics: list[str]) -> str:
    """Sessions started in ~ carry no project. Pick one from what the session was about."""
    if project != 'General':
        return project
    text = f'{title} ' + ' '.join(topics)
    for target, pattern in GENERAL_RULES:
        if re.search(pattern, text, re.I):
            return target
    return project


# ---------- small helpers ----------

def log(message: str) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    with LOG_FILE.open('a') as f:
        f.write(f'{stamp} {message}\n')


def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except (OSError, ValueError):
        return {'sessions': {}}


@contextlib.contextmanager
def state_lock():
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with (STATE_DIR / 'state.lock').open('w') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def save_state(state: dict) -> None:
    tmp = STATE_FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps(state, indent=1, sort_keys=True))
    tmp.replace(STATE_FILE)


def update_session_state(sid: str, entry: dict | None) -> None:
    with state_lock():
        state = load_state()
        if entry is None:
            state['sessions'].pop(sid, None)
        else:
            state['sessions'][sid] = entry
        save_state(state)


def safe_name(text: str, limit: int = 80) -> str:
    text = re.sub(r'[\\/:*?"<>|#^\[\]]+', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip(' .')
    return text[:limit].rstrip(' .') or 'Untitled'


def pretty_project(cwd: str) -> str:
    """Project = first folder under home (/home/me/my-app/api -> My App). Home itself is General."""
    try:
        rel = Path(cwd).resolve().relative_to(HOME)
    except (ValueError, OSError):
        rel = Path(cwd.strip('/'))
    parts = [p for p in rel.parts if p not in ('', '.')]
    if not parts:
        return 'General'
    if parts[0] in ('mnt', 'media') and len(parts) > 2:
        parts = parts[2:]
    name = parts[0].lstrip('.')
    alias = PROJECT_ALIASES.get(name.lower())
    if alias:
        return alias
    name = re.sub(r'[-_]+', ' ', name).strip()
    return safe_name(name[:1].upper() + name[1:], 40) if name else 'General'


def detach(args: list[str]) -> None:
    """Start this script in the background, fully detached from the hook or statusline that called it."""
    env = dict(os.environ, **{CHILD_ENV: '1'})
    with open(os.devnull, 'rb') as null_in, LOG_FILE.open('a') as out:
        subprocess.Popen([sys.executable, str(SCRIPT), *args], stdin=null_in, stdout=out, stderr=out,
                         start_new_session=True, env=env, cwd=str(HOME))


# ---------- transcript parsing ----------

def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return '\n'.join(block.get('text', '') for block in content
                         if isinstance(block, dict) and block.get('type') == 'text')
    return ''


def tool_brief(block: dict) -> str:
    name = block.get('name', '?')
    data = block.get('input') or {}
    for key in ('file_path', 'path', 'notebook_path', 'url', 'pattern', 'query', 'description', 'command', 'prompt', 'skill'):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            return f'{name}: {value.strip().splitlines()[0][:140]}'
    return name


# Paths a shell command mentions under the home folder: ~/app/x, $HOME/app, /home/me/app/x.
SHELL_PATH = re.compile(r'(?:~|\$HOME|' + re.escape(str(HOME)) + r')/[\w.-]+/[\w./-]*')


def parse(path: Path) -> dict:
    info = {'path': str(path), 'session': path.stem, 'cwd': '', 'title': '', 'start': None, 'end': None,
            'prompts': 0, 'tools': 0, 'assistant': 0, 'flags': [], 'entrypoints': set(), 'events': [],
            'files': set(), 'paths': [], 'limit_hits': 0}
    try:
        handle = path.open(errors='ignore')
    except OSError:
        return info
    with handle:
        for line in handle:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            kind = d.get('type')
            if kind == 'ai-title' and d.get('aiTitle'):
                info['title'] = d['aiTitle']
                continue
            if d.get('entrypoint'):
                info['entrypoints'].add(d['entrypoint'])
            if d.get('cwd') and not info['cwd']:
                info['cwd'] = d['cwd']
            stamp = d.get('timestamp')
            if stamp and kind in ('user', 'assistant'):
                info['start'] = info['start'] or stamp
                info['end'] = stamp
            if kind == 'system':
                content = str(d.get('content', ''))
                if d.get('subtype') == 'model_refusal_fallback' or FLAG_TEXT.search(content):
                    info['flags'].append(d.get('subtype') or 'system')
                continue
            if d.get('isSidechain'):
                continue
            message = d.get('message') or {}
            if kind == 'user':
                if d.get('isMeta') or d.get('toolUseResult') is not None:
                    continue
                content = message.get('content')
                if isinstance(content, list) and any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content):
                    continue
                text = text_of(content).strip()
                if not text or NOISE_PROMPT.match(text):
                    continue
                info['prompts'] += 1
                info['events'].append(('USER', text))
            elif kind == 'assistant':
                if message.get('stop_reason') == 'refusal':
                    info['flags'].append('refusal')
                text = text_of(message.get('content'))
                if d.get('isApiErrorMessage') or d.get('error'):
                    if FLAG_TEXT.search(text):
                        info['flags'].append('api-flagged')
                    if re.search(r"hit your (5-hour|weekly) limit", text):
                        info['limit_hits'] += 1
                    continue
                for block in message.get('content') or []:
                    if not isinstance(block, dict):
                        continue
                    if block.get('type') == 'tool_use':
                        info['tools'] += 1
                        info['events'].append(('TOOL', tool_brief(block)))
                        args_in = block.get('input') or {}
                        for key in ('file_path', 'path', 'notebook_path'):
                            if isinstance(args_in.get(key), str):
                                info['paths'].append(args_in[key])
                        if isinstance(args_in.get('command'), str):
                            info['paths'] += [re.sub(r'^(~|\$HOME)', str(HOME), m) for m in SHELL_PATH.findall(args_in['command'])]
                        fp = args_in.get('file_path')
                        if isinstance(fp, str) and block.get('name') in ('Edit', 'Write', 'NotebookEdit', 'MultiEdit'):
                            info['files'].add(fp)
                if text.strip():
                    info['assistant'] += 1
                    info['events'].append(('CLAUDE', text.strip()))
    return info


def junk_reason(info: dict) -> str | None:
    if info['flags']:
        return 'flagged'
    if info['prompts'] <= SHORT_MAX_PROMPTS and info['tools'] <= SHORT_MAX_TOOLS:
        return 'short'
    return None


def is_headless(info: dict) -> bool:
    return bool(info['entrypoints']) and all(e.startswith('sdk') for e in info['entrypoints'])


def condense(info: dict) -> str:
    lines = []
    tool_run: list[str] = []

    def flush_tools():
        if tool_run:
            lines.append('TOOLS: ' + ' | '.join(tool_run[:12]) + (f' | (+{len(tool_run) - 12} more)' if len(tool_run) > 12 else ''))
            tool_run.clear()

    for who, text in info['events']:
        if who == 'TOOL':
            tool_run.append(text)
            continue
        flush_tools()
        cap = 2000 if who == 'USER' else 900
        text = re.sub(r'\n{3,}', '\n\n', text)
        lines.append(f'{who}: {text[:cap]}' + (' […]' if len(text) > cap else ''))
    flush_tools()
    body = '\n'.join(lines)
    if len(body) > CONDENSED_LIMIT:
        head, tail = int(CONDENSED_LIMIT * .3), int(CONDENSED_LIMIT * .7)
        body = body[:head] + '\n\n[… middle of the session omitted …]\n\n' + body[-tail:]
    return body


# ---------- the Haiku summarizer ----------

PROMPT = """You summarize a Claude Code work session for the user's personal knowledge base (an Obsidian vault).
Write in plain, complete English sentences. Do not imitate the terse style of the transcript.
Be concrete: name the actual project, files, commands, tools and decisions. No filler, no praise.

Session facts:
- Working directory: {cwd}
- Project: {project}
- When: {when}
- Existing title: {title}

Return ONLY a JSON object, no code fences, with these keys:
{{
 "title": "5-9 word title of what was done",
 "summary": "3-5 sentences: the goal, what was achieved, and where it ended",
 "did": ["what was done, one item per concrete outcome (3-8 items)"],
 "how": ["how it was done: approach, tools, techniques, notable commands (2-6 items)"],
 "decisions": ["decisions made and why (0-5 items)"],
 "facts": ["key facts worth remembering later, one per item (0-10): exact hardware and product models, part numbers, software names and versions, hostnames, device or user names, IP addresses, URLs, prices, dates and settings that were chosen. Write each as a full phrase, such as 'Laptop: Dell Inspiron 15 3543' or 'Printer: Brother DCP-L3560CDW'. Never include passwords, keys, tokens or other secrets"],
 "problems": ["problems hit and how they were solved or left (0-5 items)"],
 "open": ["what is still open or next (0-4 items)"],
 "topics": ["2-4 broad, reusable topic names in Title Case. Reuse an existing topic when one fits: {known}"]
}}

Transcript (USER = the user, CLAUDE = the assistant, TOOLS = tool calls):
<transcript>
{body}
</transcript>"""


def parse_reply(text: str) -> dict:
    text = re.sub(r'^```(?:json)?\s*|\s*```$', '', text.strip())
    match = re.search(r'\{.*\}', text, re.S)
    if not match:
        raise ValueError(f'no JSON in reply: {text[:300]}')
    raw = match.group(0)
    try:
        return json.loads(raw)
    except ValueError:
        return json.loads(re.sub(r',\s*([}\]])', r'\1', raw))  # trailing commas


def call_haiku(prompt: str) -> dict:
    try:
        return call_haiku_once(prompt)
    except ValueError:
        return call_haiku_once(prompt + '\n\nReturn ONLY valid JSON. Escape quotes inside strings.')


def call_haiku_once(prompt: str) -> dict:
    cmd = ['claude', '-p', '--model', 'haiku', '--tools', '', '--disallowedTools', 'mcp__*',
           '--no-session-persistence', '--output-format', 'json']
    env = dict(os.environ, **{CHILD_ENV: '1'})
    proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=600, env=env, cwd=str(STATE_DIR))
    if proc.returncode != 0:
        raise RuntimeError(f'claude exited {proc.returncode}: {(proc.stderr or proc.stdout)[-400:]}')
    outer = json.loads(proc.stdout)
    if outer.get('is_error'):
        raise RuntimeError(f"claude error: {str(outer.get('result'))[:400]}")
    data = parse_reply(str(outer.get('result', '')))
    data['_cost'] = outer.get('total_cost_usd')
    try:
        u = outer.get('usage') or {}
        with (STATE_DIR / 'recall.log').open('a') as f:
            f.write(json.dumps({'t': int(time.time()), 'ev': 'summary', 'cost': outer.get('total_cost_usd'),
                                'in': (u.get('input_tokens') or 0) + (u.get('cache_creation_input_tokens') or 0) + (u.get('cache_read_input_tokens') or 0),
                                'out': u.get('output_tokens') or 0}) + '\n')
    except (OSError, TypeError):
        pass
    return data


def call_local(prompt: str) -> dict:
    """Summarize with the local Ollama model (JSON mode). Raises on any problem so the caller can fall back."""
    import urllib.request
    sys.path.insert(0, str(SCRIPT.parent))
    import route
    body = json.dumps({'model': route.local_model(), 'messages': [{'role': 'user', 'content': prompt}], 'stream': False,
                       'format': 'json', 'think': False, 'keep_alive': '5m',
                       'options': {'num_ctx': 32768, 'temperature': 0.2}}).encode()
    req = urllib.request.Request(route.HOST + '/api/chat', body, {'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=300) as r:
        data = parse_reply(json.load(r).get('message', {}).get('content', ''))
    if not str(data.get('summary', '')).strip():
        raise ValueError('local reply has no summary')
    data['_cost'] = 'local'
    return data


def call_summarizer(prompt: str) -> dict:
    """Cheapest first: local model when route.py says the GPU has room and Ollama is up, else haiku.
    BH_SUMMARIZER=haiku turns local off. BH_SUMMARIZER_CMD (tests) = shell command, prompt on stdin, JSON reply on stdout."""
    mock = os.environ.get('BH_SUMMARIZER_CMD')
    if mock:
        proc = subprocess.run(mock, shell=True, input=prompt, capture_output=True, text=True, timeout=60)
        data = parse_reply(proc.stdout)
        data['_cost'] = 'mock'
        return data
    if os.environ.get('BH_SUMMARIZER', '') != 'haiku':
        try:
            sys.path.insert(0, str(SCRIPT.parent))
            import route
            if route.decide()['local_ok'] and route.local_up():
                return call_local(prompt)
        except Exception as error:
            log(f'local summarizer failed, using haiku: {error!r}'[:300])
    return call_haiku(prompt)


def as_list(value) -> list[str]:
    if isinstance(value, str):
        value = [value]
    return [str(v).strip() for v in (value or []) if str(v).strip()]


def iso_day(stamp: str | None) -> str:
    return (stamp or '')[:10] or dt.date.today().isoformat()


def epoch(stamp: str | None) -> float:
    try:
        return dt.datetime.fromisoformat(str(stamp).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return time.time()


def map_topics(raw: list[str]) -> list[str]:
    mapping = load_state().get('topic_map', {})
    out: list[str] = []
    for topic in raw:
        canon = mapping.get(topic.lower(), topic)
        if canon and canon not in out:
            out.append(canon)
    return out[:5]


def known_topics(limit: int = 45) -> list[str]:
    counts: dict[str, int] = {}
    for entry in load_state()['sessions'].values():
        for t in entry.get('topics', []):
            counts[t] = counts.get(t, 0) + 1
    return [t for t, _ in sorted(counts.items(), key=lambda kv: -kv[1])[:limit]]


def write_note(info: dict, data: dict, reason: str) -> Path:
    title = safe_name(str(data.get('title') or info['title'] or 'Untitled session'), 70)
    topics = map_topics([safe_name(t, 40) for t in as_list(data.get('topics'))])
    project = refine_project(pretty_project(info['cwd']), title, topics)
    topics = clean_topics(project, title, topics)
    folder = VAULT / project
    folder.mkdir(parents=True, exist_ok=True)
    started, ended = info['start'], info['end']
    note = folder / f'Record - {title}.md'
    # Keep one note per session even if the title changes between summaries.
    old = load_state()['sessions'].get(info['session'], {}).get('note')
    if old and Path(old) != note and Path(old).exists():
        Path(old).unlink()

    def section(heading: str, items: list[str]) -> str:
        return f'## {heading}\n' + '\n'.join(f'- {i}' for i in items) + '\n\n' if items else ''

    files = sorted(info['files'])
    shown_files = [f'`{f.replace(str(HOME), "~")}`' for f in files[:15]] + ([f'…and {len(files) - 15} more'] if len(files) > 15 else [])
    topic_links = ', '.join(f'[[{TOPICS_DIR}/{t}|{t}]]' for t in topics)
    front = {
        'title': f'Record: {title}', 'type': 'session', 'session': info['session'], 'project': project,
        'cwd': info['cwd'].replace(str(HOME), '~'), 'started': started, 'ended': ended,
        'prompts': info['prompts'], 'tool_calls': info['tools'], 'topics': topics,
        'summarized': dt.datetime.now().isoformat(timespec='seconds'), 'trigger': reason,
    }
    body = '---\n' + ''.join(f'{k}: {json.dumps(v, ensure_ascii=False)}\n' for k, v in front.items()) + '---\n'
    body += (f'Claude Code session `{info["session"][:8]}` in `{front["cwd"]}`, {iso_day(started)}'
             f'{" to " + iso_day(ended) if iso_day(ended) != iso_day(started) else ""}, '
             f'{info["prompts"]} messages from you, {info["tools"]} tool calls. Project: [[{project}/{project}|{project}]].'
             + (f' Topics: {topic_links}.' if topic_links else '') + '\n\n')
    body += f'## Summary\n{str(data.get("summary", "")).strip()}\n\n'
    body += section('What we did', as_list(data.get('did')))
    body += section('How', as_list(data.get('how')))
    body += section('Decisions', as_list(data.get('decisions')))
    body += section('Key facts', as_list(data.get('facts')))
    body += section('Problems', as_list(data.get('problems')))
    body += section('Open', as_list(data.get('open')))
    body += section('Files changed', shown_files)
    note.write_text(body)
    # The map's "pages updated" chart reads file times: date the note by when the session happened.
    stamp = epoch(ended)
    os.utime(note, (stamp, stamp))
    return note


def signature(path: Path) -> str:
    st = path.stat()
    return f'{st.st_size}:{int(st.st_mtime)}'


def find_transcript(session: str) -> Path | None:
    hits = [p for p in PROJECTS.glob(f'*/{session}.jsonl')]
    return hits[0] if hits else None


def latest_in(directory: str) -> Path | None:
    key = re.sub(r'[^A-Za-z0-9]', '-', str(Path(directory).resolve()))
    folder = PROJECTS / key
    files = sorted(folder.glob('*.jsonl'), key=lambda p: p.stat().st_mtime, reverse=True)
    return files[0] if files else None


@contextlib.contextmanager
def session_lock(session: str):
    lock_dir = STATE_DIR / 'locks'
    lock_dir.mkdir(parents=True, exist_ok=True)
    with (lock_dir / f'{session}.lock').open('w') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        yield True


def summarize_path(path: Path, reason: str = 'manual', force: bool = False, allow_junk: bool = False) -> str:
    info = parse(path)
    sid = info['session']
    if SKIP_DIR.search(path.parent.name) or is_headless(info):
        return f'skip {sid[:8]}: not an interactive session'
    junk = junk_reason(info)
    if junk and not allow_junk:
        return f'skip {sid[:8]}: {junk}'
    sig = signature(path)
    known = load_state()['sessions'].get(sid, {})
    if not force and known.get('sig') == sig and known.get('note') and Path(known['note']).exists():
        return f'up to date {sid[:8]}'
    with session_lock(sid) as got:
        if not got:
            return f'busy {sid[:8]}: already being summarized'
        project = pretty_project(info['cwd'])
        when = f'{iso_day(info["start"])} to {iso_day(info["end"])}'
        prompt = PROMPT.format(cwd=info['cwd'], project=project, when=when, title=info['title'] or '(none)',
                               known=', '.join(known_topics()) or '(none yet)', body=condense(info))
        data = call_summarizer(prompt)
        note = write_note(info, data, reason)
        update_session_state(sid, {
            'sig': sig, 'note': str(note), 'project': project, 'title': note.stem.removeprefix('Record - '),
            'raw_topics': [safe_name(t, 40) for t in as_list(data.get('topics'))][:5],
            'topics': map_topics([safe_name(t, 40) for t in as_list(data.get('topics'))]), 'ended': info['end'],
            'transcript': str(path), 'summarized': time.time(), 'trigger': reason,
        })
        log(f'summarized {sid[:8]} ({reason}) -> {note.relative_to(VAULT)} cost={data.get("_cost")}')
        return f'wrote {note.relative_to(VAULT)}'


CANON_PROMPT = """Below are topic tags from {n} notes about one person's computer work sessions.
Merge them into 20-35 broad canonical topics (Title Case, 1-3 words) so related sessions share a topic.
Every input tag must map to exactly one canonical topic. Return ONLY JSON: {{"input tag": "Canonical Topic", ...}}

Tags (with counts):
{tags}"""


def retopic_note(path: Path, topics: list[str]) -> None:
    text = path.read_text()
    text = re.sub(r'^topics: .*$', 'topics: ' + json.dumps(topics, ensure_ascii=False), text, count=1, flags=re.M)
    links = ', '.join(f'[[{TOPICS_DIR}/{t}|{t}]]' for t in topics)
    text = re.sub(r' Topics: \[\[.*?\]\]\.(?=\n)', '', text, count=1)
    if links:
        text = re.sub(r'(Project: \[\[[^\n]*?\]\]\.)', lambda m: m.group(1) + f' Topics: {links}.', text, count=1)
    stat = path.stat()
    path.write_text(text)
    os.utime(path, (stat.st_atime, stat.st_mtime))


def canon_topics() -> None:
    state = load_state()
    counts: dict[str, int] = {}
    for entry in state['sessions'].values():
        for t in entry.get('raw_topics') or entry.get('topics', []):
            counts[t] = counts.get(t, 0) + 1
    tags = '\n'.join(f'{t} ({c})' for t, c in sorted(counts.items(), key=lambda kv: -kv[1]))
    mapping = call_haiku(CANON_PROMPT.format(n=len(state['sessions']), tags=tags))
    mapping.pop('_cost', None)
    lower = {str(k).lower(): safe_name(str(v), 40) for k, v in mapping.items() if v}
    with state_lock():
        state = load_state()
        state['topic_map'] = lower
        for entry in state['sessions'].values():
            raw = entry.get('raw_topics') or entry.get('topics', [])
            entry['raw_topics'] = raw
            entry['topics'] = list(dict.fromkeys(lower.get(t.lower(), t) for t in raw))[:5]
        save_state(state)
    for entry in load_state()['sessions'].values():
        if entry.get('note') and Path(entry['note']).exists():
            retopic_note(Path(entry['note']), entry['topics'])
    log(f'canonical topics: {len(counts)} tags -> {len(set(lower.values()))} topics')
    print(f'{len(counts)} tags -> {len(set(lower.values()))} topics')


# ---------- project and topic index notes ----------

def rebuild_index() -> None:
    sessions = load_state()['sessions']
    write_related({sid: e for sid, e in sessions.items() if e.get('note')})
    by_project: dict[str, list] = {}
    by_topic: dict[str, list] = {}
    for sid, entry in sessions.items():
        if not entry.get('note') or not Path(entry['note']).exists():
            continue
        by_project.setdefault(entry['project'], []).append(entry)
        for topic in entry.get('topics', []):
            by_topic.setdefault(topic, []).append(entry)

    def link(entry: dict) -> str:
        rel = Path(entry['note']).relative_to(VAULT).with_suffix('')
        return f'- [[{rel.as_posix()}|{entry["title"]}]] · {iso_day(entry.get("ended"))}'

    order = lambda items: sorted(items, key=lambda e: e.get('ended') or '', reverse=True)
    for project, entries in by_project.items():
        topics = sorted({t for e in entries for t in e.get('topics', [])})
        text = (f'---\ntitle: {json.dumps(project)}\ntype: project\n---\n'
                f'{len(entries)} summarized Claude Code sessions.'
                + (' Topics: ' + ', '.join(f'[[{TOPICS_DIR}/{t}|{t}]]' for t in topics) + '.' if topics else '')
                + '\n\n## Sessions\n' + '\n'.join(link(e) for e in order(entries)) + '\n')
        path = VAULT / project / f'{project}.md'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    topic_dir = VAULT / TOPICS_DIR
    topic_dir.mkdir(parents=True, exist_ok=True)
    for old in topic_dir.glob('*.md'):
        if old.stem not in by_topic:
            old.unlink()
    for topic, entries in by_topic.items():
        projects = sorted({e['project'] for e in entries})
        text = (f'---\ntitle: {json.dumps(topic)}\ntype: topic\n---\n'
                f'Sessions about {topic}, in ' + ', '.join(f'[[{p}/{p}|{p}]]' for p in projects) + '.\n\n'
                '## Sessions\n' + '\n'.join(link(e) for e in order(entries)) + '\n')
        (topic_dir / f'{topic}.md').write_text(text)
    # Project folders whose sessions are all gone.
    for folder in VAULT.iterdir():
        hub = folder / f'{folder.name}.md'
        if folder.is_dir() and hub.exists() and folder.name not in by_project and not any(
                p for p in folder.glob('*.md') if p != hub):
            hub.unlink()
            with contextlib.suppress(OSError):
                folder.rmdir()


def project_from_files(files) -> tuple[str, float, int]:
    """Vote on a project from the files a session touched. Config under dot-folders and loose files in ~ are ignored."""
    votes: dict[str, int] = {}
    for f in files:
        try:
            rel = Path(f).resolve().relative_to(HOME)
        except (ValueError, OSError):
            continue
        if len(rel.parts) < 2 or rel.parts[0].startswith('.'):
            continue
        name = pretty_project(str(HOME / rel.parts[0]))
        votes[name] = votes.get(name, 0) + 1
    total = sum(votes.values())
    if not total:
        return 'General', 0.0, 0
    best = max(votes, key=votes.get)
    return best, votes[best] / total, total


def refile_by_files(dry_run: bool) -> list[tuple[str, str, str, float]]:
    """Move sessions to the project whose files they mostly changed (needs 3+ files and a 70% share)."""
    moved = []
    with state_lock():
        state = load_state()
        known = {e['project'] for e in state['sessions'].values()}
        for entry in state['sessions'].values():
            note, transcript = Path(entry.get('note', '')), Path(entry.get('transcript', ''))
            if not note.exists() or not transcript.exists():
                continue
            info = parse(transcript)
            target, share, count = project_from_files(list(info['files']) + info['paths'])
            if target == entry['project'] or count < 3 or share < (0.7 if target in known else 0.9):
                continue
            moved.append((entry['title'], entry['project'], target, share))
            if dry_run:
                continue
            old = entry['project']
            dest = VAULT / target / note.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            text = note.read_text().replace(f'project: {json.dumps(old)}', f'project: {json.dumps(target)}', 1)
            text = text.replace(f'[[{old}/{old}|{old}]]', f'[[{target}/{target}|{target}]]', 1)
            stat = note.stat()
            dest.write_text(text)
            os.utime(dest, (stat.st_atime, stat.st_mtime))
            note.unlink()
            entry['note'], entry['project'] = str(dest), target
        if not dry_run:
            save_state(state)
    if not dry_run:
        rebuild_index()
    return moved


def place_by_meaning(dry_run: bool, misfiled: bool, k: int = 5) -> list[tuple[str, str, str, float]]:
    """Place each session by its nearest neighbours: the project most of its k closest notes belong to.
    General sessions always move when a project wins. Other sessions move only with --misfiled and a clear margin."""
    moved = []
    with state_lock():
        state = load_state()
        entries = {sid: e for sid, e in state['sessions'].items() if e.get('note') and Path(e['note']).exists()}
        vectors = note_embeddings(entries)
        if vectors is None:
            sys.exit('no embeddings: venv missing')
        for sid, entry in entries.items():
            sims = sorted(((sum(x * y for x, y in zip(vectors[sid], vectors[o])), o) for o in vectors
                           if o != sid and entries[o]['project'] != 'General'), reverse=True)[:k]
            weight: dict[str, float] = {}
            for score, other in sims:
                weight[entries[other]['project']] = weight.get(entries[other]['project'], 0) + score
            total = sum(weight.values())
            target = max(weight, key=weight.get)
            share = weight[target] / total
            old = entry['project']
            if target == old:
                continue
            # Needs 4 of 5 neighbours. Small projects lose to big ones, so --misfiled is advisory: check the list before trusting it.
            needed = 0.8
            if (old != 'General' and not misfiled) or share < needed or weight.get(old, 0) / total > 0.2 and old != 'General':
                continue
            moved.append((entry['title'], old, target, share))
            if dry_run:
                continue
            note = Path(entry['note'])
            dest = VAULT / target / note.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            text = note.read_text().replace(f'project: {json.dumps(old)}', f'project: {json.dumps(target)}', 1)
            text = text.replace(f'[[{old}/{old}|{old}]]', f'[[{target}/{target}|{target}]]', 1)
            stat = note.stat()
            dest.write_text(text)
            os.utime(dest, (stat.st_atime, stat.st_mtime))
            note.unlink()
            entry['note'], entry['project'] = str(dest), target
        if not dry_run:
            save_state(state)
    if not dry_run:
        rebuild_index()
    return moved


def retag(dry_run: bool) -> list[tuple[str, list[str]]]:
    """Strip contradictory topics from every note (see clean_topics), then rebuild the hubs."""
    changed = []
    with state_lock():
        state = load_state()
        for entry in state['sessions'].values():
            note = Path(entry.get('note', ''))
            if not note.exists():
                continue
            old = entry.get('topics', [])
            new = clean_topics(entry['project'], entry.get('title', ''), old)
            if new == old:
                continue
            changed.append((f'{entry["project"]}: {entry["title"]}', [t for t in old if t not in new]))
            if dry_run:
                continue
            text = note.read_text()
            text = re.sub(r'^topics: .*$', 'topics: ' + json.dumps(new, ensure_ascii=False), text, count=1, flags=re.M)
            links = ', '.join(f'[[{TOPICS_DIR}/{t}|{t}]]' for t in new)
            text = re.sub(r' Topics: .*?\.\n', f' Topics: {links}.\n', text, count=1)
            stat = note.stat()
            note.write_text(text)
            os.utime(note, (stat.st_atime, stat.st_mtime))
            entry['topics'] = new
        if not dry_run:
            save_state(state)
    if not dry_run:
        rebuild_index()
    return changed


def reorganize(dry_run: bool) -> list[tuple[str, str, str]]:
    """Move General sessions into the project they belong to. Rewrites the note, its state and the hubs."""
    moved = []
    with state_lock():
        state = load_state()
        for sid, entry in state['sessions'].items():
            note = Path(entry.get('note', ''))
            if entry.get('project') != 'General' or not note.exists():
                continue
            target = refine_project('General', entry.get('title', ''), entry.get('topics', []))
            if target == 'General':
                continue
            moved.append((entry['title'], 'General', target))
            if dry_run:
                continue
            dest = VAULT / target / note.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            text = note.read_text().replace('project: "General"', f'project: {json.dumps(target)}', 1)
            text = text.replace('[[General/General|General]]', f'[[{target}/{target}|{target}]]', 1)
            stat = note.stat()
            dest.write_text(text)
            os.utime(dest, (stat.st_atime, stat.st_mtime))
            note.unlink()
            entry['note'], entry['project'] = str(dest), target
        if not dry_run:
            save_state(state)
    if not dry_run:
        rebuild_index()
    return moved


# ---------- triage: flagged and trivial sessions go to the trash ----------

def all_transcripts():
    for folder in sorted(PROJECTS.iterdir()):
        if folder.is_dir() and not SKIP_DIR.search(folder.name):
            yield from sorted(folder.glob('*.jsonl'))


def trash_session(path: Path, reason: str) -> Path:
    dest = TRASH / path.parent.name
    dest.mkdir(parents=True, exist_ok=True)
    shutil.move(str(path), dest / path.name)
    sidecar = path.with_suffix('')  # <session>/ folder with subagent transcripts and tool results
    if sidecar.is_dir():
        shutil.move(str(sidecar), dest / sidecar.name)
    with (TRASH / 'trash-log.tsv').open('a') as f:
        f.write(f'{dt.datetime.now().isoformat(timespec="seconds")}\t{reason}\t{path}\n')
    sid = path.stem
    entry = load_state()['sessions'].get(sid)
    if entry and entry.get('note') and Path(entry['note']).exists():
        Path(entry['note']).unlink()
    update_session_state(sid, None)
    return dest


def triage(dry_run: bool, only: Path | None = None) -> list[tuple[str, Path]]:
    moved = []
    now = time.time()
    for path in ([only] if only else all_transcripts()):
        # Never touch a session that is still being written.
        if now - path.stat().st_mtime < 15 * 60 and only is None:
            continue
        info = parse(path)
        if is_headless(info):
            continue
        reason = junk_reason(info)
        if not reason:
            continue
        moved.append((reason, path))
        if not dry_run:
            trash_session(path, reason)
    if moved and not dry_run:
        log(f'triage moved {len(moved)} sessions to {TRASH}')
        rebuild_index()
    return moved


# ---------- duplicates ----------
# Resumed and forked sessions copy the earlier conversation into a new transcript. When nearly all of one
# session's prompts appear in another, the smaller one is a copy: its note goes, and its transcript is trashed.
DUP_OVERLAP = 0.8
SIMILAR_AT = 0.3
# Embedding similarity (cosine, bge-small). Related links need a real topical match, duplicates need near-identical work.
EMBED_RELATED_AT = float(os.environ.get('BH_EMBED_RELATED_AT', 0.88))
EMBED_DUPLICATE_AT = float(os.environ.get('BH_EMBED_DUPLICATE_AT', 0.93))
VENV_PYTHON = STATE_DIR / 'venv' / 'bin' / 'python'
EMBED_CACHE = STATE_DIR / 'embeddings.json'


def prompt_prints(path: Path) -> list[str]:
    cache_file = STATE_DIR / 'prompt-prints.json'
    try:
        cache = json.loads(cache_file.read_text())
    except (OSError, ValueError):
        cache = {}
    sig = signature(path)
    hit = cache.get(str(path))
    if hit and hit.get('sig') == sig:
        return hit['prints']
    prints = [re.sub(r'\s+', ' ', text)[:300] for who, text in parse(path)['events'] if who == 'USER']
    cache[str(path)] = {'sig': sig, 'prints': prints}
    cache_file.write_text(json.dumps(cache))
    return prints


def find_duplicates() -> list[tuple[Path, Path, float]]:
    """(copy, kept, overlap) for every transcript that is a copy of a fuller one."""
    prints = {}
    for path in all_transcripts():
        p = set(prompt_prints(path))
        if len(p) >= 2:
            prints[path] = p
    paths = sorted(prints, key=lambda q: (len(prints[q]), q.stat().st_mtime), reverse=True)
    dups, gone = [], set()
    for i, keep in enumerate(paths):
        if keep in gone:
            continue
        for other in paths[i + 1:]:
            if other in gone:
                continue
            overlap = len(prints[keep] & prints[other]) / len(prints[other])
            if overlap >= DUP_OVERLAP:
                dups.append((other, keep, overlap))
                gone.add(other)
    return dups


def dedupe(dry_run: bool) -> list[tuple[Path, Path, float]]:
    now = time.time()
    dups = [d for d in find_duplicates() if now - d[0].stat().st_mtime > 15 * 60]
    for copy, keep, overlap in dups:
        if dry_run:
            continue
        trash_session(copy, f'duplicate of {keep.stem} ({overlap:.0%})')
        with state_lock():
            state = load_state()
            state.setdefault('duplicates', {})[copy.stem] = keep.stem
            save_state(state)
        log(f'duplicate {copy.stem[:8]} -> kept {keep.stem[:8]} ({overlap:.0%})')
    if dups and not dry_run:
        rebuild_index()
    return dups


WORD = re.compile(r'[a-z][a-z0-9+#.-]{2,}')
STOP = set('the and for with from that this was were into then than also when what which have has had not but '
           'are you your our out all any can its via one two set used use using added made make fixed new now'.split())


def note_vectors(entries: dict) -> dict:
    import math
    docs = {}
    for sid, entry in entries.items():
        path = Path(entry.get('note', ''))
        if not path.exists():
            continue
        text = path.read_text().split('## Files changed')[0].split('## Related sessions')[0].lower()
        text = text.split('---', 2)[-1]
        words = [w for w in WORD.findall(text) if w not in STOP]
        docs[sid] = {w: words.count(w) for w in set(words)}
    df: dict[str, int] = {}
    for counts in docs.values():
        for w in counts:
            df[w] = df.get(w, 0) + 1
    n = max(1, len(docs))
    vectors = {}
    for sid, counts in docs.items():
        v = {w: (1 + math.log(c)) * math.log(n / df[w]) for w, c in counts.items() if df[w] > 1}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1
        vectors[sid] = {w: x / norm for w, x in v.items()}
    return vectors


def note_text(path: Path) -> str:
    """What a note is about: title and summary sections, without files, links and the related list."""
    text = path.read_text().split('## Files changed')[0].split('## Related sessions')[0]
    text = text.split('---', 2)[-1]
    text = re.sub(r'\[\[[^\]|]*\|([^\]]*)\]\]', r'\1', text)
    return text.strip()[:2000]


def note_embeddings(entries: dict) -> dict[str, list[float]] | None:
    """Embedding per session, cached by text hash. None when the venv is not installed (word vectors take over)."""
    import hashlib
    if not VENV_PYTHON.exists():
        return None
    try:
        cache = json.loads(EMBED_CACHE.read_text())
    except (OSError, ValueError):
        cache = {}
    texts = {}
    for sid, entry in entries.items():
        path = Path(entry.get('note', ''))
        if path.exists():
            text = note_text(path)
            texts[sid] = (hashlib.sha1(text.encode()).hexdigest(), text)
    missing = {h: t for h, t in texts.values() if h not in cache}
    if missing:
        proc = subprocess.run([str(VENV_PYTHON), str(SCRIPT.parent / 'embed.py')], input=json.dumps(list(missing.values())),
                              capture_output=True, text=True, timeout=1800, env={**os.environ, 'BH_EMBED_CACHE': str(STATE_DIR / 'models')})
        if proc.returncode != 0:
            log(f'embed failed: {proc.stderr[-300:]}')
            return None
        cache.update(zip(missing, json.loads(proc.stdout)))
        keep = {h for h, _ in texts.values()}
        EMBED_CACHE.write_text(json.dumps({h: v for h, v in cache.items() if h in keep}))
    return {sid: cache[h] for sid, (h, _) in texts.items()}


def cosine_pairs(vectors: dict[str, list[float]], at: float):
    ids = list(vectors)
    for i, a in enumerate(ids):
        va = vectors[a]
        for b in ids[i + 1:]:
            score = sum(x * y for x, y in zip(va, vectors[b]))
            if score >= at:
                yield a, b, score


def similar_sessions(entries: dict, top: int = 3) -> dict[str, list[tuple[str, float]]]:
    embeddings = note_embeddings(entries)
    if embeddings is not None:
        related = {sid: [] for sid in embeddings}
        for a, b, score in cosine_pairs(embeddings, EMBED_RELATED_AT):
            related[a].append((b, score))
            related[b].append((a, score))
        return {sid: sorted(r, key=lambda t: -t[1])[:top] for sid, r in related.items() if r}
    vectors = note_vectors(entries)
    ids = list(vectors)
    related: dict[str, list[tuple[str, float]]] = {sid: [] for sid in ids}
    for i, a in enumerate(ids):
        va = vectors[a]
        for b in ids[i + 1:]:
            vb = vectors[b]
            small, big = (va, vb) if len(va) < len(vb) else (vb, va)
            score = sum(x * big.get(w, 0) for w, x in small.items())
            if score >= SIMILAR_AT:
                related[a].append((b, score))
                related[b].append((a, score))
    return {sid: sorted(r, key=lambda t: -t[1])[:top] for sid, r in related.items() if r}


def write_related(entries: dict) -> None:
    related = similar_sessions(entries)
    for sid, entry in entries.items():
        path = Path(entry.get('note', ''))
        if not path.exists():
            continue
        text = path.read_text()
        base = text.split('\n## Related sessions\n')[0].rstrip('\n') + '\n'
        links = related.get(sid, [])
        if links:
            base += '\n## Related sessions\n' + '\n'.join(
                f'- [[{Path(entries[o]["note"]).relative_to(VAULT).with_suffix("").as_posix()}|{entries[o]["title"]}]] · {score:.0%} similar'
                for o, score in links) + '\n'
        if base != text:
            stat = path.stat()
            path.write_text(base)
            os.utime(path, (stat.st_atime, stat.st_mtime))


# ---------- automatic triggers ----------

def live_file(session: str) -> Path:
    LIVE_DIR.mkdir(parents=True, exist_ok=True)
    return LIVE_DIR / f'{session}.json'


def live_candidates() -> list[str]:
    """Transcripts of sessions whose statusline ticked recently and that changed since their last summary."""
    sessions = load_state()['sessions']
    out, now = [], time.time()
    for f in LIVE_DIR.glob('*.json'):
        try:
            seen = json.loads(f.read_text())
            path = Path(seen['transcript'])
            if now - seen.get('at', 0) > LIVE_MAX_AGE or not path.exists():
                continue
            known = sessions.get(f.stem, {})
            if known.get('sig') == signature(path) and known.get('note'):
                continue
            out.append(str(path))
        except (OSError, ValueError, KeyError):
            continue
    return out


def claim_limit_windows(limits: dict) -> list[tuple[str, float]]:
    """Windows at or over their threshold that nobody has saved for yet (keyed by reset time). Marks them claimed."""
    hot = []
    for window, threshold in (('five_hour', FIVE_HOUR_AT), ('seven_day', SEVEN_DAY_AT)):
        w = limits.get(window) or {}
        used = w.get('used_percentage')
        if used is not None and used >= threshold:
            hot.append((f'{window}:{w.get("resets_at")}', window, used))
    if not hot:
        return []
    claimed = []
    with state_lock():
        path = STATE_DIR / 'limit-saves.json'
        try:
            done = json.loads(path.read_text())
        except (OSError, ValueError):
            done = {}
        now = time.time()
        done = {k: t for k, t in done.items() if now - t < 8 * 86400}
        for key, window, used in hot:
            if key not in done:
                done[key] = now
                claimed.append((window, used))
        path.write_text(json.dumps(done))
    return claimed


def statusline_tap() -> None:
    raw = sys.stdin.read()
    sys.stdout.write(raw)
    sys.stdout.flush()
    if os.environ.get(CHILD_ENV):
        return
    try:
        data = json.loads(raw)
        session = data.get('session_id')
        transcript = data.get('transcript_path')
        if not session or not transcript:
            return
        limits = data.get('rate_limits') or {}
        live = live_file(session)
        try:
            seen = json.loads(live.read_text())
        except (OSError, ValueError):
            seen = {}
        seen.pop('fired', None)
        seen.update({'transcript': transcript, 'at': time.time(), 'rate_limits': limits})
        live.write_text(json.dumps(seen))
        (STATE_DIR / 'usage.json').write_text(json.dumps({'at': time.time(), 'session': session, 'rate_limits': limits}))
        claimed = claim_limit_windows(limits)
        if claimed:
            window, used = max(claimed, key=lambda c: c[1])
            todo = live_candidates()
            log(f'usage {used:.0f}% -> saving {len(todo)} sessions ({window})')
            if todo:
                detach(['save-live', '--reason', f'{window.replace("_", "-")} limit {used:.0f}%', *todo])
    except Exception as error:  # the statusline must never break
        log(f'statusline-tap error: {error!r}')


def cmd_save_live(args) -> None:
    """Summarize the given transcripts one after another. summarize_path skips any session that has not changed."""
    done = 0
    for item in args.transcripts:
        try:
            print(summarize_path(Path(item), reason=args.reason))
            done += 1
        except Exception as error:
            log(f'save-live failed {Path(item).stem[:8]}: {error}')
    if done:
        rebuild_index()


def read_hook() -> dict:
    try:
        return json.loads(sys.stdin.read() or '{}')
    except ValueError:
        return {}


def hook_stop() -> None:
    if os.environ.get(CHILD_ENV):
        return
    data = read_hook()
    session, transcript = data.get('session_id'), data.get('transcript_path')
    if not session or not transcript:
        return
    pid_file = STATE_DIR / 'locks' / f'{session}.idle.pid'
    pid_file.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError, ValueError):
        os.kill(int(pid_file.read_text()), signal.SIGTERM)
    detach(['idle-watch', session, transcript, str(IDLE_SECONDS)])


def idle_watch(session: str, transcript: str, seconds: int) -> None:
    pid_file = STATE_DIR / 'locks' / f'{session}.idle.pid'
    pid_file.write_text(str(os.getpid()))
    path = Path(transcript)
    start_sig = signature(path) if path.exists() else ''
    time.sleep(seconds)
    if not path.exists() or signature(path) != start_sig:
        return  # the session moved on; a newer watcher owns it
    print(summarize_path(path, reason='idle: prompt cache expiring'))
    rebuild_index()


def hook_session_end() -> None:
    if os.environ.get(CHILD_ENV):
        return
    data = read_hook()
    transcript = data.get('transcript_path')
    if transcript:
        detach(['finish', transcript])
    try:  # nightly curator + tracker sync, in the background, at most once per 20 h
        import subprocess
        subprocess.Popen([sys.executable, str(Path(__file__).with_name('curate.py')), 'nightly'], stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception:
        pass


def finish(transcript: str) -> None:
    """Session ended: trash it if it was flagged or trivial, otherwise make sure it is summarized."""
    time.sleep(5)
    path = Path(transcript)
    if not path.exists() or SKIP_DIR.search(path.parent.name):
        return
    info = parse(path)
    if is_headless(info):
        return
    reason = junk_reason(info)
    if reason:
        trash_session(path, reason)
        log(f'session end: trashed {path.stem[:8]} ({reason})')
        rebuild_index()
        return
    print(summarize_path(path, reason='session end'))
    dedupe(dry_run=False)
    rebuild_index()


# ---------- commands ----------

def cmd_summarize(args) -> None:
    if args.transcript:
        path = Path(args.transcript)
    elif args.session and not args.session.startswith('$'):
        path = find_transcript(args.session) or latest_in(args.latest or os.getcwd())
    else:
        path = latest_in(args.latest or os.getcwd())
    if not path or not path.exists():
        sys.exit('No transcript found.')
    print(summarize_path(path, reason=args.reason, force=args.force, allow_junk=args.force))
    rebuild_index()


def cmd_backfill(args) -> None:
    todo = []
    sessions = load_state()['sessions']
    for path in all_transcripts():
        info = parse(path)
        if is_headless(info) or junk_reason(info):
            continue
        known = sessions.get(path.stem, {})
        if known.get('sig') == signature(path) and known.get('note') and Path(known['note']).exists():
            continue
        todo.append(path)
    todo = todo[: args.limit] if args.limit else todo
    print(f'{len(todo)} sessions to summarize')
    if args.dry_run:
        for p in todo:
            print(' ', p.parent.name, p.stem[:8])
        return
    dups = {copy for copy, _, _ in find_duplicates()}
    todo = [p for p in todo if p not in dups]
    done = 0
    with concurrent.futures.ThreadPoolExecutor(args.jobs) as pool:
        futures = {pool.submit(summarize_path, p, 'backfill'): p for p in todo}
        for future in concurrent.futures.as_completed(futures):
            done += 1
            try:
                print(f'[{done}/{len(todo)}]', future.result(), flush=True)
            except Exception as error:
                print(f'[{done}/{len(todo)}] FAILED {futures[future].stem[:8]}: {error}', flush=True)
                log(f'backfill failed {futures[future].stem[:8]}: {error}')
    rebuild_index()


def cmd_status() -> None:
    sessions = load_state()['sessions']
    print(f'vault: {VAULT}')
    print(f'summarized sessions: {len(sessions)}')
    trash_count = len(list(TRASH.glob('*/*.jsonl'))) if TRASH.exists() else 0
    print(f'trashed sessions: {trash_count} in {TRASH}')
    with contextlib.suppress(OSError, ValueError):
        usage = json.loads((STATE_DIR / 'usage.json').read_text())
        for window, w in (usage.get('rate_limits') or {}).items():
            resets = dt.datetime.fromtimestamp(w.get('resets_at', 0)).strftime('%a %H:%M')
            print(f'{window}: {w.get("used_percentage")}% used, resets {resets}')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('summarize')
    s.add_argument('--session')
    s.add_argument('--transcript')
    s.add_argument('--latest', metavar='DIR')
    s.add_argument('--force', action='store_true')
    s.add_argument('--reason', default='manual')
    b = sub.add_parser('backfill')
    b.add_argument('--jobs', type=int, default=3)
    b.add_argument('--limit', type=int)
    b.add_argument('--dry-run', action='store_true')
    t = sub.add_parser('triage')
    t.add_argument('--dry-run', action='store_true')
    sub.add_parser('rebuild-index')
    sub.add_parser('canon-topics')
    sm = sub.add_parser('similar')
    sm.add_argument('--at', type=float, default=EMBED_DUPLICATE_AT)
    pl = sub.add_parser('place')
    pl.add_argument('--dry-run', action='store_true')
    pl.add_argument('--misfiled', action='store_true', help='also move sessions filed in a project their neighbours disagree with')
    rt = sub.add_parser('retag')
    rt.add_argument('--dry-run', action='store_true')
    rf = sub.add_parser('refile')
    rf.add_argument('--dry-run', action='store_true')
    ro = sub.add_parser('reorganize')
    ro.add_argument('--dry-run', action='store_true')
    dd = sub.add_parser('dedupe')
    dd.add_argument('--dry-run', action='store_true')
    sub.add_parser('statusline-tap')
    sl = sub.add_parser('save-live')
    sl.add_argument('--reason', default='limit save')
    sl.add_argument('transcripts', nargs='*')
    sub.add_parser('hook-stop')
    sub.add_parser('hook-session-end')
    w = sub.add_parser('idle-watch')
    w.add_argument('session')
    w.add_argument('transcript')
    w.add_argument('seconds', type=int)
    f = sub.add_parser('finish')
    f.add_argument('transcript')
    sub.add_parser('status')
    args = parser.parse_args()
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    if args.command == 'summarize':
        cmd_summarize(args)
    elif args.command == 'backfill':
        cmd_backfill(args)
    elif args.command == 'triage':
        moved = triage(args.dry_run)
        verb = 'would move' if args.dry_run else 'moved'
        for reason, path in moved:
            print(f'{reason:8} {path.parent.name}/{path.stem[:8]}')
        print(f'{verb} {len(moved)} sessions to {TRASH}')
    elif args.command == 'rebuild-index':
        rebuild_index()
    elif args.command == 'dedupe':
        found = dedupe(args.dry_run)
        for copy, keep, overlap in found:
            print(f'{overlap:4.0%}  {copy.parent.name}/{copy.stem[:8]}  copy of  {keep.stem[:8]}')
        print(f'{"would trash" if args.dry_run else "trashed"} {len(found)} duplicate sessions')
    elif args.command == 'similar':
        entries = {k: e for k, e in load_state()['sessions'].items() if e.get('note')}
        vectors = note_embeddings(entries)
        if vectors is None:
            sys.exit('no embeddings: create the venv first (python3 -m venv STATE/venv && STATE/venv/bin/pip install fastembed)')
        for a, b, score in sorted(cosine_pairs(vectors, args.at), key=lambda t: -t[2]):
            print(f'{score:.3f}  {entries[a]["project"]}: {entries[a]["title"][:48]}  |  {entries[b]["project"]}: {entries[b]["title"][:48]}')
    elif args.command == 'place':
        for title, old, new, share in place_by_meaning(args.dry_run, args.misfiled):
            print(f'{old} -> {new} ({share:.0%}) {title}')
    elif args.command == 'refile':
        for title, old, new, share in refile_by_files(args.dry_run):
            print(f'{old} -> {new} ({share:.0%}) {title}')
    elif args.command == 'retag':
        for what, dropped in retag(args.dry_run):
            print(f'-{", ".join(dropped):40} {what}')
    elif args.command == 'reorganize':
        for title, old, new in reorganize(args.dry_run):
            print(f'{old} -> {new:12} {title}')
    elif args.command == 'canon-topics':
        canon_topics()
        rebuild_index()
    elif args.command == 'statusline-tap':
        statusline_tap()
    elif args.command == 'save-live':
        cmd_save_live(args)
    elif args.command == 'hook-stop':
        hook_stop()
    elif args.command == 'hook-session-end':
        hook_session_end()
    elif args.command == 'idle-watch':
        idle_watch(args.session, args.transcript, args.seconds)
    elif args.command == 'finish':
        finish(args.transcript)
    elif args.command == 'status':
        cmd_status()


if __name__ == '__main__':
    main()
