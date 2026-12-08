#!/usr/bin/env python3
"""PreToolUse(Read|Grep|Glob|Bash): after 4 search/read calls in a streak, nudge toward delegate.py deepseek."""
import json, sys, os, time
THRESHOLD, GAP = 4, 180
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
tool = d.get("tool_name")
state = f"/tmp/.delegate-nudge-{d.get('session_id', 'x')}"
try:
    n, last = json.load(open(state))
except Exception:
    n, last = 0, 0
now = time.time()
if tool == "Bash":
    if "delegate.py" in d.get("tool_input", {}).get("command", ""):
        n = 0
    else:
        sys.exit(0)
elif tool in ("Read", "Grep", "Glob"):
    n = 1 if now - last > GAP else n + 1
else:
    sys.exit(0)
try:
    json.dump([n, now], open(state, "w"))
except OSError:
    pass
if n >= THRESHOLD and n % THRESHOLD == 0:
    msg = f"{n} read/search calls in a row. Rule: delegate repo-wide search or summarizing to deepseek: the blackhole MCP tool `delegate` (agent deepseek, task, optional cwd). Output returns only the answer."
    try:
        import time
        sd = os.environ.get("BH_STATE", os.path.expanduser("~/.local/state/bh-sync"))
        os.makedirs(sd, mode=0o700, exist_ok=True)
        with open(os.path.join(sd, "recall.log"), "a") as f:
            f.write(json.dumps({"t": int(time.time()), "ev": "nudge", "chars": len(msg)}) + "\n")
    except OSError:
        pass
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": msg}}))
