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
if not target or "/.local/state/bh-sync/" in target:
    sys.exit(0)
state = os.environ.get("BH_STATE", os.path.expanduser("~/.local/state/bh-sync"))
def log_activity():
    """Read/Edit/Write inside the vault: one line for the Obsidian agent-activity watcher. Never raises."""
    try:
        if tool not in ("Read", "Edit", "Write") or not target:
            return
        vault = os.path.realpath(os.environ.get("BH_VAULT") or os.environ.get("SB_VAULT") or os.path.expanduser("~/.local/share/blackhole-memory/vault"))
        full = os.path.realpath(target)
        if not full.startswith(vault + os.sep):
            return
        rel = os.path.relpath(full, vault)
        if rel.startswith(".obsidian"):
            return
        log = os.environ.get("BH_ACTIVITY_LOG") or os.environ.get("SB_ACTIVITY_LOG") or os.path.expanduser("~/.local/state/bh-sync/agent-activity.jsonl")
        os.makedirs(os.path.dirname(log), mode=0o700, exist_ok=True)
        line = json.dumps({"ts": int(time.time() * 1000), "agent": d.get("session_id") or f"pid{os.getppid()}", "tool": tool,
                           "summary": f"{tool} {rel}"[:80], "paths": [rel]}, ensure_ascii=False)
        with open(log, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if os.path.getsize(log) > 200_000:
            with open(log, encoding="utf-8") as f:
                lines = f.readlines()
            if len(lines) > 2000:
                with open(log + ".tmp", "w", encoding="utf-8") as f:
                    f.writelines(lines[-500:])
                os.replace(log + ".tmp", log)
    except Exception:
        pass
log_activity()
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
