#!/usr/bin/env python3
"""Stdlib MCP stdio server wrapping bh-sync. No deps. Tools return short text only."""
import json, os, re, secrets, subprocess, sys, time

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

# ---- agent activity log + screenshot annotations (vault side) ----
VAULT = os.path.realpath(os.environ.get("BH_VAULT") or os.environ.get("SB_VAULT") or os.path.expanduser("~/.local/share/blackhole-memory/vault"))
ACTIVITY = os.environ.get("BH_ACTIVITY_LOG") or os.environ.get("SB_ACTIVITY_LOG") or os.path.expanduser("~/.local/state/bh-sync/agent-activity.jsonl")
SESSION = os.environ.get("CLAUDE_SESSION_ID") or f"pid{os.getpid()}"
_SECRET = re.compile(r"(?i)((token|key|secret|passw(or)?d|authorization|bearer)[=: ]+(?:bearer\s+|basic\s+)?)\S+|sk-\S+|(://[^/@\s]+:)[^@\s]+@")

def redact(t):
    return _SECRET.sub(lambda m: (m.group(1) or m.group(4) or "") + "[redacted]" + ("@" if m.group(4) else ""), t)

def vault_rel(p):
    """Vault-relative path of p if it exists-or-not inside the vault, else None."""
    try:
        full = os.path.realpath(p if os.path.isabs(p) else os.path.join(VAULT, p))
    except (OSError, ValueError, TypeError):
        return None
    if full != VAULT and full.startswith(VAULT + os.sep):
        return os.path.relpath(full, VAULT)
    return None

def log_activity(tool, args):
    """Append one JSON line. Never raises."""
    try:
        args = args if isinstance(args, dict) else {}
        paths = []
        for k in ("img", "note", "path"):
            v = args.get(k)
            if isinstance(v, str) and (r := vault_rel(v)) and r not in paths:
                paths.append(r)
        bits = [f"{k}={str(v)[:40]}" for k, v in args.items()
                if k not in ("task", "annotations") and isinstance(v, (str, int))][:3]
        summary = redact(f"{tool} " + " ".join(bits)).strip()[:80]
        line = json.dumps({"ts": int(time.time() * 1000), "agent": SESSION, "tool": tool,
                           "summary": summary, "paths": paths}, ensure_ascii=False)
        os.makedirs(os.path.dirname(ACTIVITY), mode=0o700, exist_ok=True)
        with open(ACTIVITY, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if os.path.getsize(ACTIVITY) > 200_000:
            with open(ACTIVITY, encoding="utf-8") as f:
                lines = f.readlines()
            if len(lines) > 2000:
                tmp = ACTIVITY + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.writelines(lines[-500:])
                os.replace(tmp, ACTIVITY)
    except Exception:
        pass

IMG_EXT = {".png", ".jpg", ".jpeg", ".webp"}
MAX_ITEMS = 100
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")

try:
    from PIL import Image, ImageDraw
except Exception:
    Image = None

def _sidecar(image):
    """(abs image path, rel image path, sidecar path) or raise ValueError."""
    if not isinstance(image, str) or not image:
        raise ValueError("img needed")
    rel = vault_rel(image)
    if not rel:
        raise ValueError("img outside vault")
    if os.path.splitext(rel)[1].lower() not in IMG_EXT:
        raise ValueError("img must be png/jpg/webp")
    full = os.path.join(VAULT, rel)
    if not os.path.isfile(full):
        raise ValueError("img not found")
    return full, rel, full + ".annotations.json"

def _load(side, rel):
    try:
        with open(side, encoding="utf-8") as f:
            d = json.load(f)
        if isinstance(d, dict) and isinstance(d.get("items"), list):
            d["image"] = rel
            return d
    except (OSError, ValueError):
        pass
    return {"image": rel, "items": []}

def _save(side, data):
    tmp = side + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, side)

def _pct(v):
    f = float(v)
    if f != f: raise ValueError
    return round(min(100.0, max(0.0, f)) / 100, 4)

_USAGE = {"b": "b x y w h [text]", "a": "a x y x2 y2 [text]", "p": "p x y [text]", "t": "t x y text"}
_NARGS = {"b": 4, "a": 4, "p": 2, "t": 2}
_TYPE = {"b": "box", "a": "arrow", "p": "pin", "t": "text"}

def parse_mark(s):
    """-> ('find', text, color) or ('item', dict) ; raises ValueError(usage)."""
    if not isinstance(s, str) or not s.strip():
        raise ValueError("empty")
    s = s.strip()
    color = None
    m = re.search(r"\s(#[0-9a-fA-F]{6})$", s)
    if m:
        color, s = m.group(1), s[:m.start()].strip()
    if s.startswith("find:"):
        t = s[5:].strip()
        if not t: raise ValueError("find: needs text")
        return ("find", t[:80], color)
    parts = s.split(None, _NARGS.get(s[:1], 0) + 1) if s[:1] in _NARGS and s[1:2] in (" ", "") else None
    if not parts:
        raise ValueError("kind must be b|a|p|t|find:")
    k, n = parts[0], _NARGS[parts[0]]
    if len(parts) < n + 1:
        raise ValueError(_USAGE[k])
    try:
        nums = [_pct(x) for x in parts[1:n + 1]]
    except ValueError:
        raise ValueError(_USAGE[k])
    text = parts[n + 1].strip()[:200] if len(parts) > n + 1 else ""
    if k == "t" and not text:
        raise ValueError(_USAGE[k])
    it = {"type": _TYPE[k], "x": nums[0], "y": nums[1]}
    if k == "b": it["w"], it["h"] = nums[2], nums[3]
    if k == "a": it["x2"], it["y2"] = nums[2], nums[3]
    if text: it["text"] = text
    if color: it["color"] = color
    return ("item", it)

def _mkitem(it, agent, ts):
    return {"id": secrets.token_hex(3), "agent": agent, "ts": ts, **it}

def ocr_find(path, text):
    """Boxes (x,y,w,h fractions) of case-insens phrase matches via tesseract tsv."""
    try:
        r = subprocess.run(["tesseract", path, "-", "tsv"], capture_output=True, text=True, timeout=45)
    except Exception:
        raise ValueError("ocr unavailable")
    if r.returncode:
        raise ValueError("ocr failed")
    rows = []
    for ln in r.stdout.splitlines()[1:]:
        c = ln.split("\t")
        if len(c) < 12 or not c[11].strip():
            continue
        try:
            rows.append((tuple(c[1:5]), int(c[6]), int(c[7]), int(c[8]), int(c[9]), int(c[10]), c[11].strip()))
        except ValueError:
            pass
    W, H = _size(path)
    if not W: return []
    want = text.lower().split()
    out = []
    for a in range(len(rows)):
        seg = rows[a:a + len(want)]
        if len(seg) < len(want) or any(g[0] != seg[0][0] for g in seg):
            continue
        words = [g[6].lower() for g in seg]
        if len(want) == 1:
            ok = want[0] in words[0]
        else:
            ok = words[0].endswith(want[0]) and words[-1].startswith(want[-1]) and words[1:-1] == want[1:-1]
        if not ok: continue
        x0 = min(g[1] for g in seg); y0 = min(g[2] for g in seg)
        x1 = max(g[1] + g[3] for g in seg); y1 = max(g[2] + g[4] for g in seg)
        out.append((round(x0 / W, 4), round(y0 / H, 4), round((x1 - x0) / W, 4), round((y1 - y0) / H, 4)))
    return out[:20]

def _size(path):
    try:
        if Image:
            with Image.open(path) as im: return im.size
        o = subprocess.run(["magick", "identify", "-format", "%w %h", path], capture_output=True, text=True).stdout.split()
        return int(o[0]), int(o[1])
    except Exception:
        return 0, 0

def build_items(marks, ocr_path, agent):
    """-> (items, notes). Raises ValueError('bad mark N: ...')."""
    if marks is None: marks = []
    if not isinstance(marks, list): raise ValueError("marks must be array")
    ts = int(time.time() * 1000)
    items, nomatch = [], []
    for n, raw in enumerate(marks):
        try:
            p = parse_mark(raw)
        except ValueError as e:
            raise ValueError(f"bad mark {n}: {e}")
        if p[0] == "item":
            items.append(_mkitem(p[1], agent, ts))
        else:
            hits = ocr_find(ocr_path, p[1])
            if not hits: nomatch.append(p[1])
            for (x, y, w, h) in hits:
                it = {"type": "box", "x": x, "y": y, "w": w, "h": h, "text": p[1]}
                if p[2]: it["color"] = p[2]
                items.append(_mkitem(it, agent, ts))
    return items, nomatch

def _add(side, rel, items, note=None):
    data = _load(side, rel)
    if len(data["items"]) + len(items) > MAX_ITEMS:
        raise ValueError(f"max {MAX_ITEMS} marks")
    data["items"].extend(items)
    if note: data["note"] = note
    _save(side, data)
    return len(data["items"])

def _tmp():
    import tempfile
    fd, p = tempfile.mkstemp(suffix=".png"); os.close(fd); return p

def _grab(of, box):
    out = _tmp()
    def go(cmd):
        r = subprocess.run(cmd, capture_output=True, timeout=20)
        return r.returncode == 0 and os.path.getsize(out) > 0
    geo = None
    if of == "region":
        m = re.fullmatch(r"\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*", box or "")
        if not m or int(m[3]) < 1 or int(m[4]) < 1:
            raise ValueError("box must be x,y,w,h px")
        x, y, w, h = map(int, m.groups()); geo = f"{w}x{h}+{x}+{y}"
    wid = None
    if of == "window":
        try:
            wid = subprocess.run(["xdotool", "getactivewindow"], capture_output=True, text=True, timeout=5).stdout.strip() or None
        except Exception:
            wid = None
    tries = []
    if geo: tries = [["maim", "-u", "-g", geo, out], ["import", "-window", "root", "-crop", geo.replace("x", "x", 1), out]]
    elif wid: tries = [["maim", "-u", "-i", wid, out], ["import", "-window", wid, out]]
    else: tries = [["maim", "-u", out], ["import", "-window", "root", out]]
    for c in tries:
        try:
            if go(c): return out
        except Exception:
            pass
    os.path.exists(out) and os.remove(out)
    raise ValueError("capture failed")

def _shrink(src, dst, mx):
    """Downscale src to jpeg dst (q72) with longest side <= mx. Returns (w,h)."""
    if Image:
        with Image.open(src) as im:
            im = im.convert("RGB")
            if max(im.size) > mx:
                k = mx / max(im.size)
                im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
            im.save(dst, "JPEG", quality=72, optimize=True)
            return im.size
    subprocess.run(["magick", src, "-resize", f"{mx}x{mx}>", "-quality", "72", dst], check=True, timeout=30)
    return _size(dst)

def _thumb(path):
    """MCP image block: <=480px, jpeg q55, faint 10x10 grid + 0..100 ticks."""
    if not Image: return None
    import base64, io
    with Image.open(path) as im:
        im = im.convert("RGB")
        k = 480 / max(im.size)
        if k < 1: im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    d = ImageDraw.Draw(im, "RGBA")
    W, H = im.size
    for n in range(0, 11):
        x, y = round(n * (W - 1) / 10), round(n * (H - 1) / 10)
        d.line([(x, 0), (x, H)], fill=(255, 0, 255, 70)); d.line([(0, y), (W, y)], fill=(255, 0, 255, 70))
        if n % 2 == 0 or True:
            d.text((min(x + 1, W - 14), 1), str(n * 10), fill=(255, 255, 0, 230))
            d.text((1, min(y + 1, H - 10)), str(n * 10), fill=(255, 255, 0, 230))
    buf = io.BytesIO(); im.save(buf, "JPEG", quality=55)
    return {"type": "image", "data": base64.b64encode(buf.getvalue()).decode(), "mimeType": "image/jpeg"}

def _append_note(note, embed):
    rel = vault_rel(note)
    if not rel or not rel.lower().endswith(".md"):
        raise ValueError("note must be a vault .md path")
    full = os.path.join(VAULT, rel)
    try:
        with open(full, encoding="utf-8") as f: txt = f.read()
    except FileNotFoundError:
        txt = ""
    if embed in txt: return rel
    lines = txt.split("\n")
    idx = next((n for n, l in enumerate(lines) if re.fullmatch(r"##\s+Screenshots\s*", l)), None)
    if idx is None:
        txt = txt.rstrip("\n") + ("\n\n" if txt.strip() else "") + "## Screenshots\n\n" + embed + "\n"
    else:
        end = next((n for n in range(idx + 1, len(lines)) if re.match(r"#{1,2}\s", lines[n])), len(lines))
        while end > idx + 1 and not lines[end - 1].strip(): end -= 1
        lines[end:end] = ([""] if end == idx + 1 else []) + [embed]
        txt = "\n".join(lines)
        if not txt.endswith("\n"): txt += "\n"
    os.makedirs(os.path.dirname(full), exist_ok=True)
    tmp = full + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: f.write(txt)
    os.replace(tmp, full)
    return rel

def shot(a):
    act = a.get("act") or "cap"
    try:
        if act not in ("cap", "mark", "list", "clear"):
            raise ValueError("act: cap|mark|list|clear")
        agent = SESSION[:40]
        if act == "cap":
            of = a.get("of") or "screen"
            if of not in ("screen", "window", "region"): raise ValueError("of: screen|window|region")
            try: mx = min(4096, max(64, int(a.get("max") or 1280)))
            except (TypeError, ValueError): raise ValueError("max must be int")
            note = a.get("note")
            if note and not vault_rel(note): raise ValueError("note outside vault")
            for n, mk in enumerate(a.get("marks") or []):
                try: parse_mark(mk)
                except ValueError as e: raise ValueError(f"bad mark {n}: {e}")
            src = _grab(of, a.get("box"))
            try:
                slug = re.sub(r"[^a-z0-9]+", "-", os.path.splitext(os.path.basename(note))[0].lower()).strip("-")[:30] if note else ""
                rel = f"Screenshots/{slug or of}-{time.strftime('%Y%m%d-%H%M%S')}.jpg"
                full = os.path.join(VAULT, rel)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                w, h = _shrink(src, full, mx)
                n, miss = 0, []
                if a.get("marks"):
                    items, miss = build_items(a["marks"], src, agent)
                    if items: n = _add(full + ".annotations.json", rel, items, vault_rel(note) if note else None)
                elif note:
                    pass
                if note: _append_note(note, f"![[{rel}]]")
            finally:
                os.path.exists(src) and os.remove(src)
            msg = f"{rel} {w}x{h} {n} marks" + (" nomatch" if miss else "")
            th = _thumb(full) if a.get("view") else None
            return (msg, th) if th else msg
        full, rel, side = _sidecar(a.get("img"))
        data = _load(side, rel)
        if act == "mark":
            items, miss = build_items(a.get("marks") or [], full, agent)
            if not items:
                return "no match" if miss else "error: marks needed"
            n = _add(side, rel, items)
            msg = f"added {len(items)}, total {n}" + (" nomatch" if miss else "")
            th = _thumb(full) if a.get("view") else None
            return (msg, th) if th else msg
        if act == "list":
            def ln(it):
                c = f"{it['id']} {it['type']} {round(it['x']*100)},{round(it['y']*100)} {it.get('text','')}"
                return c[:60]
            return "\n".join(ln(it) for it in data["items"][:30]) or "none"
        tid = a.get("id")
        before = len(data["items"])
        data["items"] = [x for x in data["items"] if tid and x.get("id") != tid] if tid else []
        _save(side, data)
        return f"cleared {before - len(data['items'])}"
    except ValueError as e:
        return f"error: {e}"
    except OSError as e:
        return f"error: {e.strerror or e}"
    except subprocess.SubprocessError:
        return "error: tool failed"

TOOLS["shot"] = ("Screenshot to vault + annotate. act cap|mark|list|clear. Marks use percent coords: 'b x y w h text', 'a x y x2 y2', 'p x y', 't x y text', 'find:word'.",
    {"type": "object", "additionalProperties": False, "properties": {
        "act": {"type": "string", "enum": ["cap", "mark", "list", "clear"]},
        "of": {"type": "string", "enum": ["screen", "window", "region"]},
        "box": {"type": "string", "description": "x,y,w,h px"},
        "note": {"type": "string", "description": "vault note to embed in"},
        "img": {"type": "string", "description": "vault image path"},
        "marks": {"type": "array", "items": {"type": "string"}},
        "view": {"type": "boolean", "description": "return thumbnail"},
        "max": {"type": "integer", "description": "max px side"},
        "id": {"type": "string", "description": "mark id (clear)"}}},
    shot)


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
        args = p.get("arguments") or {}
        try:
            text = t[2](args); err = False
        except KeyError as e:
            text, err = f"missing argument {e}", True
        img = None
        if isinstance(text, tuple): text, img = text
        err = err or text.startswith("error:")
        log_activity(p.get("name"), args)
        reply(id_, {"content": [{"type": "text", "text": text}] + ([img] if img else []), "isError": err})
    elif meth == "ping":
        reply(id_, {})
    elif id_ is not None:
        reply(id_, error={"code": -32601, "message": f"no method {meth}"})

for line in sys.stdin:
    line = line.strip()
    if line:
        try: handle(json.loads(line))
        except json.JSONDecodeError: pass
