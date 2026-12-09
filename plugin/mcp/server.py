#!/usr/bin/env python3
"""Stdlib MCP stdio server wrapping bh-sync. No deps. Tools return short text only."""
import json, os, subprocess, sys

D = os.environ.get("BH_SYNC_DIR") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine")
MAXC = 6000

def run(script, args, timeout=60, cwd=None):
    try:
        r = subprocess.run([sys.executable, os.path.join(D, script), *args], capture_output=True,
                           text=True, timeout=timeout, cwd=cwd)
        out = (r.stdout or "") + ((("\n" + r.stderr) if r.returncode else ""))
    except subprocess.TimeoutExpired:
        out = f"timeout after {timeout}s"
    except Exception as e:
        out = f"error: {e}"
    out = out.strip() or "(no output)"
    return out[:MAXC] + ("\n...[truncated]" if len(out) > MAXC else "")

def S(**props):
    return {"type": "object", "properties": props, "additionalProperties": False,
            "required": [k for k, v in props.items() if v.pop("req", False)]}
def s(desc, req=False): return {"type": "string", "description": desc, "req": req}
def i(desc): return {"type": "integer", "description": desc}
def b(desc): return {"type": "boolean", "description": desc}

def opt(flag, v): return [flag, str(v)] if v not in (None, "", False) else []

TOOLS = {
 "recall_search": ("Search past-session digests. Returns cheap id index; then recall_get one id.",
    S(query=s("keywords", True), n=i("max hits, default 5"), project=s("project filter")),
    lambda a: run("recall.py", ["search", a["query"], *opt("-n", a.get("n")), *opt("--project", a.get("project"))])),
 "recall_get": ("Read one digest by id from recall_search.",
    S(id=s("digest id", True)), lambda a: run("recall.py", ["get", a["id"]])),
 "where": ("Find code: returns file:line symbol. Use BEFORE Read/Grep on code.",
    S(query=s("symbol or path words", True), n=i("max hits, default 12")),
    lambda a: run("recall.py", ["where", a["query"], *opt("-n", a.get("n"))])),
 "touched": ("Which sessions read or edited a path.",
    S(path=s("file path", True), n=i("max")), lambda a: run("recall.py", ["touched", a["path"], *opt("-n", a.get("n"))])),
 "why": ("History of an entity from the knowledge graph.",
    S(thing=s("entity name", True)), lambda a: run("recall.py", ["why", a["thing"]])),
 "related": ("Neighbours of an entity in the knowledge graph.",
    S(thing=s("entity name", True)), lambda a: run("recall.py", ["related", a["thing"]])),
 "open_items": ("List open items (unresolved TODOs from past sessions).",
    S(project=s("project filter")), lambda a: run("recall.py", ["items", *opt("--project", a.get("project"))])),
 "item_done": ("Mark open item done.", S(id=s("item id", True)), lambda a: run("recall.py", ["done", a["id"]])),
 "item_drop": ("Drop open item.", S(id=s("item id", True)), lambda a: run("recall.py", ["drop", a["id"]])),
 "item_reopen": ("Reopen open item.", S(id=s("item id", True)), lambda a: run("recall.py", ["reopen", a["id"]])),
 "sync": ("Sync vault: ingest new sessions, auto-close open items.", S(), lambda a: run("recall.py", ["sync"], 300)),
 "delegate": ("Offload bounded mechanical work to another agent CLI; returns only its final answer. "
              "local=Ollama model on this PC with notes/code/memory tools (it never forwards to other AIs when called this way); deepseek=free search/summaries/boilerplate; agy=research/long reading; codex=review. Never put secrets in task. "
              "deepseek and agy are refused unless BH_DELEGATE_TRUST=1 (they cannot be forced read-only); codex runs in a read-only sandbox. "
              "write=true is refused unless BH_ALLOW_WRITE=1 is set in the server environment.",
    S(agent=s("local|deepseek|agy|codex", True), task=s("bounded task", True), cwd=s("working dir, must be inside the project"),
      write=b("allow edits (default read-only)")),
    lambda a: delegate(a)),
}

AGENTS = {"deepseek", "agy", "codex", "local"}

def delegate(a):
    if a["agent"] not in AGENTS:
        return f"agent must be one of {sorted(AGENTS)}"
    root = os.path.realpath(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    cwd = os.path.realpath(a["cwd"]) if a.get("cwd") else root
    if cwd != root and not cwd.startswith(root + os.sep):
        return f"cwd must be inside {root}"
    flags = []
    if a.get("write"):
        if os.environ.get("BH_ALLOW_WRITE") != "1":
            return "write refused: set BH_ALLOW_WRITE=1 in the MCP server environment to allow edits"
        flags.append("--write")
    return run("delegate.py", [*flags, "--cwd", cwd, "--", a["agent"], a["task"]], 330)

def reply(id_, result=None, error=None):
    m = {"jsonrpc": "2.0", "id": id_}
    m.update({"error": error} if error else {"result": result})
    sys.stdout.write(json.dumps(m) + "\n"); sys.stdout.flush()

def handle(m):
    meth, id_ = m.get("method"), m.get("id")
    if meth == "initialize":
        reply(id_, {"protocolVersion": m.get("params", {}).get("protocolVersion", "2025-06-18"),
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "blackhole", "version": "0.1.0"}})
    elif meth == "tools/list":
        reply(id_, {"tools": [{"name": k, "description": d, "inputSchema": sch} for k, (d, sch, _) in TOOLS.items()]})
    elif meth == "tools/call":
        p = m.get("params", {}); t = TOOLS.get(p.get("name"))
        if not t: return reply(id_, error={"code": -32602, "message": "unknown tool"})
        try:
            text = t[2](p.get("arguments") or {}); err = False
        except KeyError as e:
            text, err = f"missing argument {e}", True
        reply(id_, {"content": [{"type": "text", "text": text}], "isError": err})
    elif meth == "ping":
        reply(id_, {})
    elif id_ is not None:
        reply(id_, error={"code": -32601, "message": f"no method {meth}"})

for line in sys.stdin:
    line = line.strip()
    if line:
        try: handle(json.loads(line))
        except json.JSONDecodeError: pass
