#!/usr/bin/env python3
"""PostToolUse(Read|Edit|Write|NotebookEdit|Bash): log what each session touched. Local SQLite, no model call."""
import json, os, re, sqlite3, sys, time
os.umask(0o077)
_SECRET = re.compile(r"(?i)((token|key|secret|passw(or)?d|authorization|bearer)[=: ]+(?:bearer\s+|basic\s+)?)\S+|sk-\S+|(://[^/@\s]+:)[^@\s]+@")
def redact(t):
    return _SECRET.sub(lambda m: (m.group(1) or m.group(4) or "") + "[redacted]" + ("@" if m.group(4) else ""), t)
d = json.load(sys.stdin) if not sys.stdin.isatty() else {}
tool = d.get("tool_name", "")
ti = d.get("tool_input") or {}
if tool in ("Read", "Edit", "Write", "NotebookEdit"):
    target = ti.get("file_path") or ti.get("notebook_path") or ""
elif tool == "Bash":
    target = redact(ti.get("command") or "")[:160]
else:
    sys.exit(0)
if not target or "/.local/state/brain-sync/" in target:
    sys.exit(0)
state = os.environ.get("BRAIN_STATE", os.path.expanduser("~/.local/state/brain-sync"))
os.makedirs(state, mode=0o700, exist_ok=True)
try:
    db = sqlite3.connect(os.path.join(state, "events.db"), timeout=2)
    db.execute("CREATE TABLE IF NOT EXISTS events(t INTEGER, session TEXT, project TEXT, tool TEXT, target TEXT)")
    db.execute("CREATE INDEX IF NOT EXISTS ev_target ON events(target)")
    now = int(time.time())
    db.execute("INSERT INTO events VALUES(?,?,?,?,?)",
               (now, d.get("session_id", ""), os.path.basename(d.get("cwd") or ""), tool, target))
    if now % 100 == 0:
        db.execute("DELETE FROM events WHERE t < ?", (now - 90 * 86400,))
    db.commit()
except sqlite3.Error:
    pass
