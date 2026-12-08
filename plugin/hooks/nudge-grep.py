#!/usr/bin/env python3
"""PreToolUse(Grep): once per session, nudge toward recall.py where for symbol-like patterns."""
import json, sys, os, re
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if d.get("tool_name") != "Grep":
    sys.exit(0)
ti = d.get("tool_input", {})
if ti.get("output_mode", "files_with_matches") != "content":
    sys.exit(0)
if not re.fullmatch(r"[A-Za-z_][\w.]{3,}", ti.get("pattern", "")):
    sys.exit(0)
mark = f"/tmp/.grep-nudge-{d.get('session_id', 'x')}"
if os.path.exists(mark):
    sys.exit(0)
try:
    open(mark, "w").close()
except OSError:
    pass
print(json.dumps({"hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "additionalContext": "Symbol-like Grep. Cheaper: the blackhole MCP tool `where` (query = symbol) gives file:line. Typos fall back to closest match."
}}))
