#!/usr/bin/env python3
"""viewer: local web UI over the bh-sync vault. Stdlib only.

  python3 viewer.py [--port 37778]     then open http://127.0.0.1:37778

Views: Notes (search + rendered note), Open items (board with done/drop/reopen), Graph (entities, click for history),
Chat (talk to the local Ollama agent from local_agent.py; its file writes stay in BH_CHAT_CWD; BH_CHAT_READONLY=1 turns chat writes off, default <vault>/../workspace).
Binds to 127.0.0.1 only and rejects other Host headers (DNS rebinding). Writes (POST /api/item) also need the
X-BH header, which a cross-site page cannot send without a CORS preflight this server never answers.
"""
from __future__ import annotations

import argparse
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import os
import threading
from pathlib import Path

import recall
import store

CHATS: dict[str, list] = {}
MAPSTATE: dict = {}
UI_WAIT: dict = {}  # request id -> [Event, result]; the Obsidian panel answers through /api/uiresult
CHAT_LOCK = threading.Lock()
CHAT_CWD = Path(os.environ.get('BH_CHAT_CWD') or recall.bs.VAULT.parent / 'workspace')

PAGE = r"""<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Memory</title>
<style>
:root{color-scheme:dark;--bg:#0f1113;--s1:#16191c;--s2:#1d2125;--s3:#262b30;--fg:#e8eaed;--dim:#9aa1ab;--acc:#4fb99f;--warn:#d9a441}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 system-ui,sans-serif;display:grid;grid-template-columns:240px 1fr;height:100vh;font-variant-numeric:tabular-nums}
button{font:inherit;color:inherit;background:var(--s3);border:0;border-radius:6px;padding:5px 11px;cursor:pointer}
button:hover{background:#30363c}button:focus-visible,input:focus-visible,.row:focus-visible{outline:2px solid var(--acc);outline-offset:1px}
button.go{background:var(--acc);color:#07110e;font-weight:600}button.go:hover{background:#63cdb2}
aside{background:var(--s1);padding:20px 12px;overflow:auto;display:flex;flex-direction:column;gap:4px}
.brand{font-size:17px;font-weight:700;padding:0 10px 14px}
.nav,.proj{display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border-radius:6px;color:var(--dim);cursor:pointer}
.nav:hover,.proj:hover{background:var(--s2);color:var(--fg)}.nav.on,.proj.on{background:var(--s3);color:var(--fg)}
.cap{font-size:12px;color:var(--dim);padding:16px 10px 6px}
.badge{font-size:12px;color:var(--bg);background:var(--acc);border-radius:9px;padding:0 7px;font-weight:600}
main{min-width:0;display:flex;flex-direction:column;height:100vh}
.view{display:none;flex:1;min-height:0}.view.on{display:flex}
#v-notes{display:none}#v-notes.on{display:grid;grid-template-columns:minmax(300px,400px) 1fr}
.col{overflow:auto;padding:20px;min-width:0}.col+.col{background:var(--s1)}
input{width:100%;padding:10px 12px;background:var(--s2);border:0;border-radius:8px;color:var(--fg);font:inherit;margin-bottom:14px}
input::placeholder{color:var(--dim)}
.row{padding:11px 13px;background:var(--s1);border-radius:8px;margin-bottom:6px;cursor:pointer}
.row:hover{background:var(--s2)}.row.on{background:var(--s3)}
.t{font-weight:600}.meta{color:var(--dim);font-size:12.5px}.lead{color:var(--dim);margin-top:3px}
.doc{max-width:74ch}.doc h1{font-size:22px;line-height:1.25;margin:0 0 14px}.doc h2{font-size:15px;margin:22px 0 6px;color:var(--acc)}
.doc p,.doc li{margin:0 0 8px}.doc ul{padding-left:20px;margin:0 0 8px}.doc code{background:var(--s3);padding:1px 5px;border-radius:4px;font-size:13px}
.empty{color:var(--dim);padding:40px 0}
#v-board{gap:16px;padding:20px;overflow-x:auto}
.lane{flex:1 1 0;min-width:300px;display:flex;flex-direction:column;min-height:0}
.lane h2{font-size:14px;margin:0 0 10px;display:flex;gap:8px;align-items:baseline}.lane h2 span{color:var(--dim);font-weight:400}
.lane .scroll{overflow:auto;flex:1;padding-right:4px}
.card{background:var(--s1);border-radius:8px;padding:12px 13px;margin-bottom:8px}
.card .act{display:flex;gap:6px;margin-top:9px}.pill{color:var(--warn)}
#v-graph{position:relative;overflow:hidden}
#cv{flex:1;min-width:0;width:0;height:100%;display:block;cursor:pointer}
#gside{width:340px;background:var(--s1);padding:20px;overflow:auto}
#tip{position:fixed;pointer-events:none;background:var(--s3);padding:3px 8px;border-radius:5px;font-size:12.5px;display:none}
#v-chat{flex-direction:column}
#msgs{flex:1;overflow:auto;padding:20px 20px 8px;min-height:0}
.msg{max-width:78ch;margin:0 auto 18px}.msg.me{background:var(--s2);border-radius:10px;padding:10px 14px}
.msg p{margin:0 0 8px}.msg pre{background:var(--s1);border-radius:8px;padding:12px 14px;overflow:auto;margin:0 0 10px;font-size:13px;line-height:1.5}
.msg pre code{background:none;padding:0}.msg code{background:var(--s3);padding:1px 5px;border-radius:4px;font-size:13px}
.msg ul{padding-left:20px;margin:0 0 8px}.msg h1,.msg h2,.msg h3{font-size:15px;margin:14px 0 6px}
.tool{max-width:87ch;margin:-8px auto 12px;color:var(--dim);font-size:12.5px}
#composer{display:flex;gap:10px;padding:12px 20px 18px;max-width:calc(78ch + 40px);width:100%;margin:0 auto}
#composer textarea{flex:1;resize:none;background:var(--s2);color:var(--fg);border:0;border-radius:8px;padding:10px 12px;font:inherit;max-height:30vh}
#composer textarea:focus-visible{outline:2px solid var(--acc);outline-offset:1px}
#chatbar{display:flex;justify-content:space-between;align-items:center;padding:10px 20px;color:var(--dim);font-size:12.5px}
body.embed{grid-template-columns:1fr}body.embed aside{display:none}body.embed #chatbar{padding-top:12px}
@media(max-width:860px){body{grid-template-columns:1fr;height:auto}aside{flex-direction:row;flex-wrap:wrap}main{height:auto}#v-notes.on{display:block}#gside{display:none}}
@media(prefers-reduced-motion:no-preference){.row,button,.nav,.proj{transition:background .12s}}
</style>
<aside>
  <div class=brand>Memory</div>
  <div class="nav on" data-v=notes>Notes</div>
  <div class=nav data-v=board>Open items <span class=badge id=openN hidden></span></div>
  <div class=nav data-v=graph>Graph</div>
  <div class=nav data-v=chat>Chat</div>
  <div class=cap>Projects</div><div id=projs></div>
</aside>
<main>
  <section class="view on" id=v-notes>
    <div class=col><input id=q placeholder="Search notes  ( / )" autocomplete=off><div id=list></div></div>
    <div class=col><div class=doc id=detail><div class=empty>Pick a note.</div></div></div>
  </section>
  <section class=view id=v-board></section>
  <section class=view id=v-chat>
    <div id=chatbar><span id=cstat>Local model. Notes save to the vault, code goes to the workspace folder.</span><button id=cnew>New chat</button></div>
    <div id=msgs><div class=empty id=cempty>Ask it to write a note, code something, search past sessions, or hand a job to another AI.</div></div>
    <form id=composer><textarea id=cin rows=2 placeholder="Message  (Enter sends, Shift+Enter for a new line)" aria-label=Message></textarea><button class=go id=csend type=submit>Send</button></form>
  </section>
  <section class=view id=v-graph><canvas id=cv></canvas><div id=gside><div class=empty>Click an entity to see its history.</div></div></section>
</main>
<div id=tip></div>
<script>
let project='',sel='',lastKey='',cur='notes';
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const api=async p=>(await fetch(p)).json();
const post=async(p,b)=>(await fetch(p,{method:'POST',headers:{'X-BH':'1','Content-Type':'application/json'},body:JSON.stringify(b)})).json();

function view(v){cur=v;
  document.querySelectorAll('.view').forEach(x=>x.classList.toggle('on',x.id==='v-'+v));
  document.querySelectorAll('.nav').forEach(x=>x.classList.toggle('on',x.dataset.v===v));
  if(v==='board')loadBoard();if(v==='graph')loadGraph();if(v==='notes')refresh(true);if(v==='chat')$('cin').focus()}
document.querySelectorAll('.nav').forEach(n=>n.onclick=()=>view(n.dataset.v));

async function loadProjects(){
  const rows=await api('/api/projects'),box=$('projs');box.replaceChildren();
  const mk=(name,n,val)=>{const d=el('div','proj'+(project===val?' on':''));d.append(el('span',null,name),el('span',null,n));
    d.onclick=()=>{project=val;view('notes');loadProjects()};box.append(d)};
  mk('All','',''); for(const r of rows)mk(r.project,r.n,r.project)}

// minimal markdown: headings, lists, inline code, bold. Text only, never innerHTML.
function inline(parent,s){
  for(const part of s.split(/(`[^`]+`|\*\*[^*]+\*\*|\[\[[^\]]+\]\])/)){
    if(!part)continue;
    if(part[0]==='`')parent.append(el('code',null,part.slice(1,-1)));
    else if(part.startsWith('**'))parent.append(el('b',null,part.slice(2,-2)));
    else if(part.startsWith('[['))parent.append(el('span','meta',part.slice(2,-2).split('|').pop()));
    else parent.append(part)}}
function render(md){
  const box=$('detail');box.replaceChildren();
  md=md.replace(/^---\n[\s\S]*?\n---\n/,'');let ul=null;
  for(const line of md.split('\n')){
    let m;
    if(m=line.match(/^(#{1,3})\s+(.*)/)){ul=null;const h=el(m[1].length===1?'h1':'h2');inline(h,m[2]);box.append(h)}
    else if(m=line.match(/^\s*[-*]\s+(.*)/)){if(!ul){ul=el('ul');box.append(ul)}const li=el('li');inline(li,m[1]);ul.append(li)}
    else if(line.trim()){ul=null;const p=el('p');inline(p,line);box.append(p)}
    else ul=null}}
async function openNote(id){sel=id;render((await api('/api/note?id='+id)).text);refresh(true)}

async function refresh(force){
  if(cur!=='notes')return;
  const q=$('q').value.trim();
  const rows=await api('/api/notes?n=60&project='+encodeURIComponent(project)+'&q='+encodeURIComponent(q));
  const key=rows.map(r=>r.id).join(',')+sel;if(!force&&key===lastKey)return;lastKey=key;
  const box=$('list');box.replaceChildren();
  if(!rows.length)box.append(el('div','empty','Nothing found.'));
  for(const r of rows){const d=el('div','row'+(r.id===sel?' on':''));d.tabIndex=0;
    d.append(el('div','t',r.title),el('div','meta',r.day+' · '+r.project),el('div','lead',r.lead));
    d.onclick=()=>openNote(r.id);d.onkeydown=e=>{if(e.key==='Enter')openNote(r.id)};box.append(d)}}
let timer;$('q').oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>refresh(true),180)};
addEventListener('keydown',e=>{if(e.key==='/'&&document.activeElement!==$('q')&&cur==='notes'){e.preventDefault();$('q').focus()}});

async function loadBoard(){
  const b=await api('/api/board'),root=$('v-board');root.replaceChildren();
  $('openN').hidden=false;$('openN').textContent=b.open.length;
  const lane=(key,title,items,acts)=>{
    const l=el('div','lane'),h=el('h2',null,title);h.append(el('span',null,items.length));l.append(h);
    const sc=el('div','scroll');
    if(!items.length)sc.append(el('div','empty','Nothing here.'));
    for(const i of items.slice(0,80)){
      const c=el('div','card');c.append(el('div',null,i.text));
      const m=el('div','meta',i.project+' · '+(i.first_day||'')+(i.seen_in>1?' · seen '+i.seen_in+'x':''));
      c.append(m);
      const a=el('div','act');
      for(const [label,status,cls] of acts){const bt=el('button',cls,label);bt.onclick=async()=>{await post('/api/item',{id:i.id,status});loadBoard()};a.append(bt)}
      c.append(a);sc.append(c)}
    l.append(sc);root.append(l)};
  lane('open','Open',b.open,[['Done','done','go'],['Drop','dropped','']]);
  lane('stale','Stale',b.stale,[['Reopen','open',''],['Drop','dropped','']]);
  lane('done','Done',b.done,[['Reopen','open','']])}

let G=null,hover=null;
async function loadGraph(){
  const cv=$('cv'),dpr=devicePixelRatio||1,r=cv.getBoundingClientRect();cv.width=r.width*dpr;cv.height=r.height*dpr;
  const W=r.width,H=r.height,g=await api('/api/graph?n=90');
  const N=g.nodes.map((n,i)=>({...n,x:W/2+Math.cos(i*2.4)*Math.min(W,H)*.35*(i/g.nodes.length+.2),y:H/2+Math.sin(i*2.4)*Math.min(W,H)*.35*(i/g.nodes.length+.2),vx:0,vy:0})),ix={};
  N.forEach(n=>ix[n.id]=n);const E=g.edges.map(e=>[ix[e.a],ix[e.b],e.w]).filter(e=>e[0]&&e[1]);
  for(let t=0;t<300;t++){
    for(const a of N)for(const b of N){if(a===b)continue;const dx=a.x-b.x,dy=a.y-b.y,d=dx*dx+dy*dy+30;a.vx+=dx/d*45;a.vy+=dy/d*45}
    for(const [a,b,w] of E){const k=.0025*Math.min(w,6),dx=b.x-a.x,dy=b.y-a.y;a.vx+=dx*k;a.vy+=dy*k;b.vx-=dx*k;b.vy-=dy*k}
    for(const n of N){n.vx+=(W/2-n.x)*.006;n.vy+=(H/2-n.y)*.006;n.x+=n.vx*.5;n.y+=n.vy*.5;n.vx*=.6;n.vy*=.6;
      n.x=Math.max(40,Math.min(W-150,n.x));n.y=Math.max(30,Math.min(H-30,n.y))}}
  G={N,E,W,H,dpr};drawGraph()}
const COL={project:'#4fb99f',file:'#d9a441',tech:'#7fa7d9',topic:'#b49ad9',host:'#d98c7f'};
function drawGraph(){
  const {N,E,W,H,dpr}=G,cv=$('cv'),c=cv.getContext('2d');c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,W,H);
  c.lineWidth=1;
  for(const [a,b,w] of E){const hot=hover&&(a===hover||b===hover);c.strokeStyle=hot?'#4fb99f':'#262b30';c.globalAlpha=hot?.9:Math.min(.8,.25+w*.08);
    c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke()}
  c.globalAlpha=1;c.font='12px system-ui';
  const placed=[],order=[...N].sort((a,b)=>(b===hover)-(a===hover)||b.count-a.count);
  for(const n of N){const r=3+Math.min(n.count,40)/3.2;c.fillStyle=COL[n.type]||'#9aa1ab';c.beginPath();c.arc(n.x,n.y,r,0,7);c.fill()}
  for(const n of order){const r=3+Math.min(n.count,40)/3.2,w=c.measureText(n.label).width,x=n.x+r+4,y=n.y-6;
    const hit=placed.some(p=>x<p[0]+p[2]&&x+w>p[0]&&y<p[1]+p[3]&&y+14>p[1]);
    if(n===hover||(!hit&&n.count>=3)){c.fillStyle='#e8eaed';c.fillText(n.label,x,n.y+4);placed.push([x,y,w,14])}}}
function pick(e){if(!G)return null;const r=$('cv').getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;let best=null,bd=18*18;
  for(const n of G.N){const d=(n.x-x)**2+(n.y-y)**2;if(d<bd){bd=d;best=n}}return best}
$('cv').onmousemove=e=>{const n=pick(e);if(n!==hover){hover=n;drawGraph()}const t=$('tip');
  if(n){t.style.display='block';t.style.left=e.clientX+12+'px';t.style.top=e.clientY+12+'px';t.textContent=n.label+'  ·  '+n.type+'  ·  '+n.count}else t.style.display='none'};
$('cv').onclick=async e=>{const n=pick(e);if(!n)return;const box=$('gside');box.replaceChildren(el('h1',null,n.label),el('div','meta',n.type+' · in '+n.count+' notes'));
  box.firstChild.style.cssText='font-size:18px;margin:0 0 4px';
  const rows=await api('/api/entity?id='+encodeURIComponent(n.id));
  for(const r of rows){const d=el('div','row');d.style.marginTop='8px';d.append(el('div','t',r.title),el('div','meta',r.day+' · '+r.project));
    d.onclick=()=>{project='';view('notes');openNote(r.id)};box.append(d)}};
addEventListener('resize',()=>{if(cur==='graph')loadGraph()});

// chat: streams NDJSON from /api/chat; reply is re-rendered as text nodes only (no innerHTML)
let sid=Math.random().toString(36).slice(2),busy=false;
function mdTo(box,text){box.replaceChildren();let ul=null,code=null;
  for(const line of text.split('\n')){
    if(line.startsWith('```')){if(code){code=null}else{const pre=el('pre'),c=el('code','');pre.append(c);box.append(pre);code=c;ul=null}continue}
    if(code){code.textContent+=(code.textContent?'\n':'')+line;continue}
    let m;
    if(m=line.match(/^(#{1,3})\s+(.*)/)){ul=null;const h=el('h2');inline(h,m[2]);box.append(h)}
    else if(m=line.match(/^\s*[-*]\s+(.*)/)){if(!ul){ul=el('ul');box.append(ul)}const li=el('li');inline(li,m[1]);ul.append(li)}
    else if(line.trim()){ul=null;const p=el('p');inline(p,line);box.append(p)}else ul=null}}
async function send(text){
  if(busy||!text.trim())return;busy=true;$('csend').disabled=true;$('cempty')&&$('cempty').remove();
  const box=$('msgs'),stick=()=>{box.scrollTop=box.scrollHeight};
  box.append(el('div','msg me',text));let ai=null,raw='';stick();
  try{
    const r=await fetch('/api/chat',{method:'POST',headers:{'X-BH':'1','Content-Type':'application/json'},body:JSON.stringify({sid,text})});
    const rd=r.body.getReader(),dec=new TextDecoder();let buf='';
    for(;;){const {done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});
      let i;while((i=buf.indexOf('\n'))>=0){const ev=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);
        if(ev.t==='status')$('cstat').textContent=ev.v?'Starting the model, first reply can take a minute.':'Local model. Notes save to the vault, code goes to the workspace folder.';
        else if(ev.t==='tok'){if(!ai){ai=el('div','msg');box.append(ai)}raw+=ev.v;mdTo(ai,raw)}
        else if(ev.t==='tool'){box.append(el('div','tool','used '+ev.v));ai=null;raw=''}
        else if(ev.t==='err')box.append(el('div','tool','error: '+ev.v));
        stick()}}
  }catch(e){box.append(el('div','tool','error: '+e.message))}
  busy=false;$('csend').disabled=false;$('cin').focus();stick()}
$('composer').onsubmit=e=>{e.preventDefault();const t=$('cin').value;$('cin').value='';send(t)};
$('cin').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('composer').requestSubmit()}};
$('cnew').onclick=async()=>{await post('/api/chat/reset',{sid});sid=Math.random().toString(36).slice(2);
  $('msgs').replaceChildren(el('div','empty','New chat.'));$('cin').focus()};

loadProjects();refresh(true);api('/api/board').then(b=>{$('openN').hidden=false;$('openN').textContent=b.open.length});
if(['board','graph','chat'].includes(location.hash.slice(1)))view(location.hash.slice(1));
if(location.search.includes('embed=1')){document.body.classList.add('embed');view('chat')}
setInterval(()=>{refresh(false);loadProjects()},6000);
</script>"""


def lead(row) -> str:
    import re
    first = re.split(r'(?<=[.!?])\s', row['summary'], maxsplit=1)[0]
    return first if len(first) <= 140 else first[:140].rsplit(' ', 1)[0] + '…'


def brief(row) -> dict:
    return {'id': row['id'], 'day': row['day'], 'project': row['project'], 'title': row['title'], 'lead': lead(row)}


def entity_notes(eid: str) -> list[dict]:
    """Notes that mention a graph entity, newest first, as store rows (graph note ids are session ids, store ids are rel hashes)."""
    path = recall.bs.STATE_DIR / 'graph.json'
    if not path.exists():
        return []
    g = json.loads(path.read_text())
    out = []
    db = store.connect()
    for nid in g.get('notes', {}).get(eid, []):
        meta = g.get('meta', {}).get(nid)
        if not meta:
            continue
        row = db.execute('select id, day, project, title from notes where rel = ?', (meta['rel'],)).fetchone()
        if row:
            out.append({'id': row['id'], 'day': row['day'], 'project': row['project'], 'title': row['title']})
    return sorted(out, key=lambda r: r['day'], reverse=True)[:40]


def overview(db) -> dict:
    """Numbers and lists for the Obsidian panel header."""
    import datetime as dt
    import tracker
    week = (dt.date.today() - dt.timedelta(days=7)).isoformat()
    rows = db.execute('select project, day from notes').fetchall()
    per: dict[str, int] = {}
    for r in rows:
        if r['day'] >= week:
            per[r['project']] = per.get(r['project'], 0) + 1
    counts = tracker.counts(tracker.load())
    recent = [{'rel': r['rel'], 'day': r['day'], 'project': r['project'], 'title': r['title']} for r in store.recent(6, None, db=db)]
    return {'notes': len(rows), 'week': sum(per.values()), 'open': counts.get('open', 0), 'stale': counts.get('stale', 0),
            'projects': [{'project': p, 'n': n} for p, n in sorted(per.items(), key=lambda x: -x[1])[:6]], 'recent': recent}


def related(rel: str) -> dict:
    """For one vault note: its graph entities and the most similar other notes."""
    import semantic
    row = store.connect().execute('select * from notes where rel = ?', (rel,)).fetchone()
    if not row:
        return {'entities': [], 'notes': []}
    gp = recall.bs.STATE_DIR / 'graph.json'
    ents: list[dict] = []
    if gp.exists():
        g = json.loads(gp.read_text())
        ids = {nid for nid, m in g.get('meta', {}).items() if m.get('rel') == rel}
        labels = {n['id']: n for n in g.get('nodes', [])}
        for eid, nids in g.get('notes', {}).items():
            if ids & set(nids) and eid in labels:
                ents.append({'id': eid, 'label': labels[eid]['label'], 'type': labels[eid]['type'], 'count': labels[eid]['count']})
        ents = sorted(ents, key=lambda e: -e['count'])[:12]
    query = f"{row['title']}. {row['summary'][:300]}"
    notes = [{'rel': h['rel'], 'day': h.get('day', ''), 'project': h.get('project', ''), 'title': h.get('title', ''), 'why': h.get('why', '')}
             for h in semantic.hybrid(query, 7) if h['rel'] != rel][:6]
    return {'entities': ents, 'notes': notes}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *a) -> None:
        try:  # one line per request, so a client that "shows nothing" can be told from one that never connected
            import time
            with open(recall.bs.STATE_DIR / 'viewer.log', 'a') as f:
                f.write(f"{time.strftime('%H:%M:%S')} {fmt % a} ua={self.headers.get('User-Agent', '')[:40]}\n")
        except Exception:
            pass

    def send(self, body: bytes, ctype: str, code: int = 200) -> None:
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'")
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, code: int = 200) -> None:
        self.send(json.dumps(data).encode(), 'application/json', code)

    def host_ok(self) -> bool:
        return self.headers.get('Host', '').split(':')[0] in ('127.0.0.1', 'localhost')

    def chat(self) -> None:
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 20000)))
            sid, text = str(body['sid'])[:40], str(body['text']).strip()[:8000]
        except (ValueError, KeyError, TypeError):
            return self.json({'ok': False}, 400)
        if not text:
            return self.json({'ok': False}, 400)
        import local_agent as la
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()

        def emit(t: str, v: str = '') -> None:
            self.wfile.write((json.dumps({'t': t, 'v': v}) + '\n').encode())
            self.wfile.flush()

        def ui_call(ev: dict, timeout: float = 12) -> str | None:
            # Ask the Obsidian panel to do something and wait for what it says back.
            import uuid
            rid = uuid.uuid4().hex[:10]
            slot = [threading.Event(), None]
            UI_WAIT[rid] = slot
            emit('ui', json.dumps({**ev, 'id': rid}))
            slot[0].wait(float(ev.get('wait') or timeout))
            UI_WAIT.pop(rid, None)
            return slot[1]
        try:
            with CHAT_LOCK:  # one model, one conversation at a time
                emit('status', 'loading model' if not la.up() else '')
                la.ensure_server()
                if len(CHATS) > 20 and sid not in CHATS:
                    CHATS.pop(next(iter(CHATS)))
                msgs = CHATS.setdefault(sid, [{'role': 'system', 'content': la.system_prompt()}])
                if len(msgs) > 40:
                    keep = msgs[-36:]
                    while keep and keep[0]['role'] != 'user':
                        keep.pop(0)
                    msgs[:] = msgs[:1] + keep
                msgs.append({'role': 'user', 'content': text})
                CHAT_CWD.mkdir(parents=True, exist_ok=True)
                la.turn(msgs, la.Tools(str(CHAT_CWD), os.environ.get('BH_CHAT_READONLY') != '1', ui=lambda ev: emit('ui', json.dumps(ev)), mapstate=lambda: MAPSTATE, ui_call=ui_call), lambda t: emit('tok', t),
                        lambda n, a: emit('tool', f"{n} {json.dumps(a, ensure_ascii=False)[:100]}"),
                        lambda n, a, out: emit('done', json.dumps({'n': n, 'ok': not str(out).startswith(('no ', 'unknown', 'refused', 'bad arguments', 'timed out')) and ' failed:' not in str(out)[:80]})))
            emit('end')
        except (BrokenPipeError, ConnectionResetError):
            pass
        except SystemExit as e:
            emit('err', str(e))
        except Exception as e:
            emit('err', f'{type(e).__name__}: {e}')

    def do_POST(self) -> None:
        if not self.host_ok() or self.headers.get('X-BH') != '1':
            return self.send(b'forbidden', 'text/plain', 403)
        path = urlparse(self.path).path
        if path == '/api/chat':
            return self.chat()
        if path == '/api/mapstate':  # the Obsidian panel reports what the map shows, for the chat's map_state tool
            try:
                st = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 6000)))
                MAPSTATE.clear()
                MAPSTATE.update({k: st[k] for k in ('groups', 'group', 'selected', 'home', 'pages', 'motion') if k in st})
            except (ValueError, TypeError):
                return self.json({'ok': False}, 400)
            return self.json({'ok': True})
        if path == '/api/uiresult':
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 20000)))
                slot = UI_WAIT.get(str(body['id'])[:20])
                if slot:
                    slot[1] = str(body.get('result', ''))[:4000]
                    slot[0].set()
            except (ValueError, KeyError, TypeError):
                return self.json({'ok': False}, 400)
            return self.json({'ok': True})
        if path == '/api/chat/reset':
            try:
                CHATS.pop(str(json.loads(self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 500)))['sid'])[:40], None)
            except (ValueError, KeyError, TypeError):
                return self.json({'ok': False}, 400)
            return self.json({'ok': True})
        if path != '/api/item':
            return self.send(b'not found', 'text/plain', 404)
        try:
            size = min(int(self.headers.get('Content-Length', 0)), 2000)
            body = json.loads(self.rfile.read(size))
            status = {'done': 'done', 'dropped': 'dropped', 'drop': 'dropped', 'open': 'open', 'reopen': 'open'}[body['status']]
            import tracker
            ok = tracker.set_status(str(body['id'])[:12], status)
        except (ValueError, KeyError, TypeError):
            return self.json({'ok': False}, 400)
        self.json({'ok': bool(ok)})

    def do_GET(self) -> None:
        if not self.host_ok():
            return self.send(b'forbidden', 'text/plain', 403)
        url = urlparse(self.path)
        qs = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path == '/':
            return self.send(PAGE.encode(), 'text/html; charset=utf-8')
        db = store.connect()
        if url.path == '/api/projects':
            return self.json([{'project': r['project'], 'n': r['n'], 'last': r['last']} for r in store.projects(db)])
        if url.path == '/api/notes':
            n = max(1, min(int(qs.get('n', 60)), 200))
            project = qs.get('project') or None
            q = qs.get('q', '').strip()
            rows = store.search(q, n, project, db) if q else store.recent(n, project, db=db)
            return self.json([brief(r) for r in rows])
        if url.path == '/api/note':
            row = store.get(qs.get('id', 'zzzzzz')[:12], db)
            if not row:
                return self.send(b'{"text":"not found"}', 'application/json', 404)
            return self.json({'text': (recall.bs.VAULT / row['rel']).read_text()})
        if url.path == '/api/board':
            import tracker
            return self.json(tracker.board_json())
        if url.path == '/api/graph':
            import graph
            return self.json(graph.graph_json(max(20, min(int(qs.get('n', 150)), 400))))
        if url.path == '/api/search':
            import semantic
            hits = semantic.hybrid(qs.get('q', ''), max(1, min(int(qs.get('n', 8)), 30)), qs.get('project') or None)
            return self.json([{'rel': h['rel'], 'day': h.get('day', ''), 'project': h.get('project', ''), 'title': h.get('title', ''),
                               'lead': lead(h) if h.get('summary') else '', 'why': h.get('why', '')} for h in hits])
        if url.path == '/api/related':
            return self.json(related(qs.get('rel', '')))
        if url.path == '/api/focus':
            import tracker
            return self.json(tracker.board_json()['open'][:int(qs.get('n', 8))])
        if url.path == '/api/ping':
            return self.json({'ok': True})
        if url.path == '/api/overview':
            return self.json(overview(db))
        if url.path == '/api/mood':
            try:
                import mood
                return self.json(mood.summary())
            except Exception as e:
                return self.json({'error': str(e)}, 500)
        if url.path == '/api/entity':
            return self.json(entity_notes(qs.get('id', '')))
        self.send(b'not found', 'text/plain', 404)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=37778)
    args = ap.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'http://127.0.0.1:{args.port}', file=sys.stderr)
    server.serve_forever()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
