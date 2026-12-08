#!/usr/bin/env python3
"""PreToolUse(Read): block whole-file reads of files over LIMIT lines."""
import json, sys, os
LIMIT = 300
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if d.get("tool_name") != "Read":
    sys.exit(0)
ti = d.get("tool_input", {})
p = ti.get("file_path", "")
VAULT = os.path.realpath(os.environ.get("BRAIN_VAULT") or os.path.expanduser("~/.local/share/blackhole-brain/vault")) + os.sep
if os.path.realpath(p).startswith(VAULT) and os.path.basename(p).startswith("Record - "):
    import time
    rel = os.path.realpath(p)[len(VAULT):]
    try:
        sd = os.environ.get("BRAIN_STATE", os.path.expanduser("~/.local/state/brain-sync"))
        with open(os.path.join(sd, "recall.log"), "a") as f:
            f.write(json.dumps({"t": int(time.time()), "ev": "read", "session": d.get("session_id", ""), "note": rel}) + "\n")
    except OSError:
        pass
if ti.get("offset") or ti.get("limit") or ti.get("allow_large") or ti.get("pages"):
    sys.exit(0)
if p.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ipynb")):
    sys.exit(0)
try:
    if os.path.getsize(p) < 12000:
        sys.exit(0)
    with open(p, "rb") as f:
        n = sum(1 for _ in f)
except Exception:
    sys.exit(0)
if n > LIMIT:
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": (
            f"{p} has {n} lines. Do not read whole. Use: "
            "the brain MCP tool `where` with the symbol, then Read with offset/limit; "
            "or the brain MCP tool `delegate` (deepseek) to summarize."
        )}}))
