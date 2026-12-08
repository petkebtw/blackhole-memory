#!/usr/bin/env python3
"""Run real blackhole-brain commands against a demo vault and write a terminal-styled HTML page (for the README screenshot).
usage: terminal.py <demo-vault> <out.html>"""
import html, json, os, subprocess, sys
vault, out = sys.argv[1], sys.argv[2]
root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
env = dict(os.environ, BRAIN_VAULT=vault, BRAIN_STATE=vault + "/.state")
brain = [sys.executable, f"{root}/plugin/scripts/brain.py"]
def run(args, stdin=None):
    return subprocess.run(args, env=env, input=stdin, capture_output=True, text=True, cwd=root).stdout.strip()
sid = run(brain + ["recall", "search", "redis cache"]).splitlines()[0].split()[1]
big = os.path.join(vault, "big.txt"); open(big, "w").write("x = compute_something(value)  # filler line\n" * 900)
guard = json.loads(run([sys.executable, f"{root}/plugin/hooks/guard-big-read.py"], json.dumps({"tool_name": "Read", "tool_input": {"file_path": big}})))
reason = guard["hookSpecificOutput"]["permissionDecisionReason"].replace(big, "big.txt")
blocks = [
 ("brain recall search \"redis cache\"", "\n".join(l for l in run(brain + ["recall", "search", "redis cache"]).splitlines() if not l.startswith("(recall.py"))),
 (f"brain recall get {sid}", run(brain + ["recall", "get", sid])[:700] + " ..."),
 ("brain recall items", "\n".join(run(brain + ["recall", "items"]).splitlines()[:4])),
 ("# agent tries to Read a 900-line file; the PreToolUse hook answers:", "DENIED: " + reason),
]
body = "".join(f'<div class=c><span class=p>$ </span>{html.escape(c)}</div><pre>{html.escape(o)}</pre>' for c, o in blocks)
open(out, "w").write(f"""<!doctype html><meta charset=utf-8><style>
body{{margin:0;background:#0e1013;color:#d7dae0;font:15px/1.5 ui-monospace,Menlo,Consolas,monospace;padding:28px 34px;width:1100px}}
.bar{{color:#6b7280;margin-bottom:18px}} .c{{color:#e6e8ec;margin-top:14px}} .p{{color:#4fb89b}}
pre{{margin:4px 0 0;white-space:pre-wrap;color:#9aa3b2;border-left:2px solid #232830;padding-left:12px}}
</style><div class=bar>blackhole-brain / demo vault (output of the real tools)</div>{body}""")
