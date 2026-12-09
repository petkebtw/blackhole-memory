const { Plugin, ItemView, requestUrl, setIcon, Notice, PluginSettingTab, Setting } = require('obsidian');
const VIEW = 'brain-panel';
const BH = 'second-brain-black-hole';
const DEFAULTS = { base: 'http://127.0.0.1:37778', viewer: '', autostart: true };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOOL_LABEL = { find_note: 'Searching your notes', vault_search: 'Searching your notes', open_note: 'Opening the note', open_items: 'Reading open items', mark_item: 'Updating the item', note_write: 'Saving a note', write_file: 'Writing a file', read_file: 'Reading a file', recall_search: 'Searching memory', recall_get: 'Reading memory', list_notes: 'Listing notes', delegate_to: 'Handing off to another AI' };

class ChatPane {
  constructor(plugin) {
    this.p = plugin; this.sid = Math.random().toString(36).slice(2); this.busy = false; this.scroll = 0; this.chip = null; this.think = null;
    const el = this.el = document.createElement('div'); el.className = 'bp-chat';
    const hd = el.createDiv({ cls: 'bp-chat-hd' });
    hd.createSpan({ text: 'Ask' });
    const nw = hd.createEl('button', { cls: 'bp-chat-new', text: 'New chat' });
    nw.onclick = () => { if (!this.busy) this.reset(); };
    this.list = el.createDiv({ cls: 'bp-chat-list' });
    this.stat = el.createDiv({ cls: 'bp-chat-stat' });
    this.empty();
    const form = el.createDiv({ cls: 'bp-chat-form' });
    this.input = form.createEl('textarea', { attr: { rows: '1', placeholder: 'Ask about your notes', 'aria-label': 'Message' } });
    this.btn = form.createEl('button', { cls: 'bp-chat-send', attr: { 'aria-label': 'Send' } });
    setIcon(this.btn, 'arrow-up');
    this.btn.onclick = () => this.submit();
    this.input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(); } };
    this.input.oninput = () => { this.input.style.height = 'auto'; this.input.style.height = Math.min(110, this.input.scrollHeight) + 'px'; };
    this.list.onscroll = () => { this.scroll = this.list.scrollTop; };
  }
  empty() {
    this.list.empty();
    const h = this.list.createDiv({ cls: 'bp-chat-hint' });
    h.createDiv({ cls: 'bp-chat-title', text: 'What are you looking for?' });
    ['Where is the Far Cry 3 knife glow note?', 'What is still open?', 'Write a note about today'].forEach((q) => {
      h.createDiv({ cls: 'bp-chat-try', text: q }).onclick = () => { this.input.value = q; this.submit(); };
    });
  }
  restore() { this.list.scrollTop = this.scroll; }
  reset() { this.sid = Math.random().toString(36).slice(2); this.empty(); }
  add(cls, text) { const d = this.list.createDiv({ cls: 'bp-msg ' + cls }); if (text != null) d.setText(text); return d; }
  bottom() { this.list.scrollTo({ top: this.list.scrollHeight, behavior: 'smooth' }); }
  settle() {
    if (this.think) { this.think.remove(); this.think = null; }
    if (this.chip) { this.chip.classList.remove('run'); this.chip = null; }
  }
  md(box, text) {
    box.empty(); let code = null, ul = null;
    const inline = (par, t) => t.split(/(`[^`]+`|\*\*[^*]+\*\*)/).forEach((part) => {
      if (!part) return;
      if (part[0] === '`') par.createEl('code', { text: part.slice(1, -1) });
      else if (part.startsWith('**')) par.createEl('b', { text: part.slice(2, -2) });
      else par.appendText(part);
    });
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) { if (code) code = null; else { code = box.createEl('pre').createEl('code'); ul = null; } continue; }
      if (code) { code.appendText((code.textContent ? '\n' : '') + line); continue; }
      let m;
      if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (!ul) ul = box.createEl('ul'); inline(ul.createEl('li'), m[1]); }
      else if (line.trim()) { ul = null; inline(box.createEl('p'), line.replace(/^#{1,3}\s+/, '')); }
      else ul = null;
    }
  }
  async submit() {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.input.value = ''; this.input.style.height = 'auto';
    this.busy = true; this.btn.disabled = true;
    const hint = this.list.querySelector('.bp-chat-hint'); if (hint) hint.remove();
    this.add('me', text); this.ai = null; this.raw = '';
    this.think = this.add('think'); for (let i = 0; i < 3; i++) this.think.createEl('i');
    this.bottom();
    try {
      if (!(await this.p.chatAlive())) { this.stat.setText('Starting the model'); await this.p.startChat(); if (!(await this.p.waitChat(20000))) throw new Error('chat server did not start'); }
      this.stat.setText('');
      await this.stream(text);
    } catch (e) { this.settle(); this.add('err', 'Error: ' + (e && e.message ? e.message : e)); }
    this.settle(); this.stat.setText(''); this.busy = false; this.btn.disabled = false; this.bottom();
  }
  stream(text) {
    return new Promise((resolve, reject) => {
      const http = require('http'), u = new URL(this.p.settings.base + '/api/chat');
      const body = JSON.stringify({ sid: this.sid, text });
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-BH': '1', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        if (res.statusCode !== 200) { reject(new Error('chat server said ' + res.statusCode)); res.resume(); return; }
        res.setEncoding('utf8'); let buf = '';
        res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const ln = buf.slice(0, i); buf = buf.slice(i + 1); if (ln) { try { this.event(JSON.parse(ln)); } catch (e) { /* ignore a bad line */ } } } });
        res.on('end', resolve); res.on('error', reject);
      });
      req.on('error', reject); req.write(body); req.end();
    });
  }
  event(ev) {
    if (ev.t === 'status') this.stat.setText(ev.v ? 'Starting the model, the first reply can take a minute' : '');
    else if (ev.t === 'tok') { this.settle(); if (!this.ai) this.ai = this.add('ai'); this.raw += ev.v; this.md(this.ai, this.raw); this.stat.setText(''); this.bottom(); }
    else if (ev.t === 'tool') { this.settle(); const n = ev.v.split(' ')[0]; this.chip = this.add('tool run', TOOL_LABEL[n] || n); this.ai = null; this.raw = ''; this.bottom(); }
    else if (ev.t === 'ui') { try { const a = JSON.parse(ev.v); if (a.action === 'open') { this.card(a.path); this.p.goto(a.path); } } catch (e) { /* ignore */ } }
    else if (ev.t === 'err') { this.settle(); this.add('err', 'Error: ' + ev.v); }
  }
  card(path) {
    const name = path.split('/').pop().replace(/\.md$/, '').replace(/^Record - /, '');
    const c = this.add('open'); setIcon(c.createSpan({ cls: 'ic' }), 'file-text'); c.createSpan({ cls: 'nm', text: name });
    c.onclick = () => this.p.goto(path);
  }
}

class BrainView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.query = ''; this.timer = null; }
  getViewType() { return VIEW; }
  getDisplayText() { return 'Brain'; }
  getIcon() { return 'brain'; }
  async onOpen() {
    this.plugin.ping('onOpen');
    this.contentEl.empty();
    this.root = this.contentEl.createDiv({ cls: 'bp' });
    this.root.createDiv({ cls: 'bp-off', text: 'Loading brain panel...' });
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.refresh()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.refresh()));
    this.registerInterval(window.setInterval(() => this.refresh(), 60000));
    await this.refresh();
  }
  async refresh() {
    try { await this.refresh2(); }
    catch (e) { this.plugin.ping('ERR ' + (e && e.message)); this.root.empty(); this.root.createDiv({ cls: 'bp-off', text: 'Brain panel error: ' + (e && e.message ? e.message : String(e)) }); }
  }
  async refresh2() {
    const p = this.plugin;
    if (this.tab === 'chat' && this.root.contains(p.chat().el)) return;  // keep a live chat from being redrawn
    p.ping('refresh');
    if (!(await p.alive())) {
      this.offline();
      if (!this.retry) this.retry = window.setTimeout(() => { this.retry = null; this.refresh(); }, 3000);
      return;
    }
    const file = this.app.workspace.getActiveFile();
    const [focus, rel, hits, ov, mood] = await Promise.all([
      p.get('/api/focus?n=10'),
      file && file.path.endsWith('.md') ? p.get('/api/related?rel=' + encodeURIComponent(file.path)) : null,
      this.query ? p.get('/api/search?n=8&q=' + encodeURIComponent(this.query)) : null,
      p.get('/api/overview'),
      p.get('/api/mood'),
    ]);
    p.ping('fetched');
    this.draw({ focus: focus || [], rel, hits, ov, mood });
    p.ping('drawn');
  }
  offline() {
    this.root.empty();
    const d = this.root.createDiv({ cls: 'bp-off' });
    d.createDiv({ text: 'The brain server is not running.' });
    const b = d.createEl('button', { text: 'Start it' });
    b.onclick = async () => { await this.plugin.start(); setTimeout(() => this.refresh(), 1500); };
  }
  open(rel) { this.app.workspace.openLinkText(rel.replace(/\.md$/, ''), '', false); }
  dot(el, name) {
    const pal = ['#f2a65a', '#4fc3b0', '#6b8cff', '#e9c46a', '#c77dff', '#ef6f6c', '#7bd88f'];
    let h = 0; for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const d = el.createSpan({ cls: 'bp-dot' }); d.style.background = pal[h % pal.length];
  }
  noteRow(parent, n) {
    const r = parent.createDiv({ cls: 'bp-note' });
    const t = r.createDiv({ cls: 't' }); this.dot(t, n.project); t.createSpan({ text: n.title });
    r.createDiv({ cls: 'm', text: [n.day, n.project].filter(Boolean).join(' · ') });
    r.onclick = () => this.open(n.rel);
  }
  count(e, n) {
    if (!this._anim || n < 2) { e.setText(String(n)); return; }
    const t0 = performance.now(); e.setText('0');
    const step = (t) => { const k = Math.min(1, (t - t0) / 900); e.setText(String(Math.round(n * (1 - Math.pow(1 - k, 3))))); if (k < 1 && e.isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  statGrid(g, arr) {
    g.style.gridTemplateColumns = 'repeat(' + arr.length + ',1fr)';
    arr.forEach(([n, l]) => { const c = g.createDiv({ cls: 'bp-stat' }); this.count(c.createDiv({ cls: 'n' }), Number(n) || 0); c.createDiv({ cls: 'l', text: l }); });
  }
  stats(root, ov) {
    if (!ov) return;
    this.statGrid(root.createDiv({ cls: 'bp-stats' }), [[ov.notes, 'notes'], [ov.week, 'this week'], [ov.open, 'open'], [ov.stale || 0, 'stale']]);
  }
  vbars(parent, items, cls) {
    const max = Math.max(1, ...items.map((x) => x.v));
    const w = parent.createDiv({ cls: 'bp-b ' + (cls || '') });
    items.forEach((x, k) => { const c = w.createDiv(); const b = c.createEl('i'); b.style.setProperty('--h', Math.max(4, Math.round(100 * x.v / max))); b.style.setProperty('--i', k); if (x.c) b.style.background = x.c; c.setAttr('aria-label', x.t || ''); });
    return w;
  }
  hrow(parent, label, frac, right, dotName) {
    const r = parent.createDiv({ cls: 'bp-hrow' });
    const l = r.createDiv({ cls: 'l' }); if (dotName) this.dot(l, dotName); l.createSpan({ text: label });
    const tr = r.createDiv({ cls: 'tr' }); const f = tr.createEl('i'); f.style.setProperty('--w', Math.max(2, Math.round(frac * 100)));
    r.createDiv({ cls: 'r', text: right });
  }
  moodBlock(root, mood) {
    if (!mood || mood.error || !mood.days) return;
    const s = root.createDiv(); s.createEl('h4', { text: 'You, lately' });
    const days = mood.days.filter((d) => d.msgs).slice(-30);
    const NS = 'http://www.w3.org/2000/svg', W = 300, H = 96;
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'bp-line');
    for (let g = 0; g < 4; g++) { const l = document.createElementNS(NS, 'line'); l.setAttribute('x1', 0); l.setAttribute('x2', W); l.setAttribute('y1', 8 + g * 26); l.setAttribute('y2', 8 + g * 26); l.setAttribute('class', 'g'); svg.appendChild(l); }
    const pts = days.map((d, k) => {
      const sc = Math.max(-1, Math.min(1, (d.happy - d.angry) / d.msgs));
      return { x: days.length > 1 ? 8 + k * (W - 16) / (days.length - 1) : W / 2, y: 86 - (sc + 1) / 2 * 76, sc, d };
    });
    if (pts.length > 1) { const pl = document.createElementNS(NS, 'polyline'); pl.setAttribute('points', pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ')); pl.setAttribute('class', 'ln'); svg.appendChild(pl); }
    pts.forEach((q) => {
      const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', q.x); c.setAttribute('cy', q.y); c.setAttribute('r', 3.2);
      c.setAttribute('fill', q.sc < -0.15 ? '#6b8cff' : q.sc < 0.05 ? '#4fc3b0' : q.sc < 0.3 ? '#e9c46a' : '#f2a65a');
      const tt = document.createElementNS(NS, 'title'); tt.textContent = q.d.day + ': ' + q.d.msgs + ' msgs, ' + q.d.angry + ' angry, ' + q.d.happy + ' happy'; c.appendChild(tt); svg.appendChild(c);
    });
    s.appendChild(svg);
    const legend = s.createDiv({ cls: 'bp-legend bp-axis' });
    legend.createSpan({ text: days.length ? days[0].day.slice(5) : '' }); legend.createSpan({ text: 'blue grumpy · orange happy' }); legend.createSpan({ text: 'today' });
    if (mood.facts && mood.facts.length) {
      const f = s.createDiv({ cls: 'bp-fact', text: mood.facts[this.factI % mood.facts.length] });
      f.onclick = () => { this.factI++; f.setText(mood.facts[this.factI % mood.facts.length]); };
      s.createDiv({ cls: 'bp-legend', text: 'click for another' });
    }
    if (mood.totals) {
      const t = root.createDiv(); t.createEl('h4', { text: 'Last ' + mood.totals.days + ' days' });
      this.statGrid(t.createDiv({ cls: 'bp-stats' }), [[mood.totals.msgs, 'messages'], [mood.totals.swears, 'swears'], [mood.totals.angry, 'grumpy'], [mood.totals.happy, 'happy']]);
    }
    if (mood.hours && mood.hours.length) {
      const t = root.createDiv(); t.createEl('h4', { text: 'When you work' });
      const pk = mood.hours.indexOf(Math.max(...mood.hours));
      this.vbars(t, mood.hours.map((v, h) => ({ v, t: h + ':00 · ' + v + ' msgs', c: h === pk ? '#f2a65a' : '' })), 'bp-hours');
      const ax = t.createDiv({ cls: 'bp-legend bp-axis' }); ['0h', '6h', '12h', '18h', '23h'].forEach((x) => ax.createSpan({ text: x }));
      t.createDiv({ cls: 'bp-legend', text: 'Busiest around ' + pk + ':00' });
    }
    if (mood.weekday && mood.weekday.length) {
      const t = root.createDiv(); t.createEl('h4', { text: 'By weekday' });
      const mx = Math.max(1, ...mood.weekday.map((d) => d.msgs));
      mood.weekday.forEach((d) => this.hrow(t, d.name, d.msgs / mx, Math.round(d.angry_pct) + '% grumpy'));
    }
    if (mood.projects && mood.projects.length) {
      const t = root.createDiv(); t.createEl('h4', { text: 'By project' });
      const mx = Math.max(1, ...mood.projects.map((d) => d.msgs));
      mood.projects.forEach((d) => this.hrow(t, d.project, d.msgs / mx, Math.round(d.angry_pct) + '% grumpy', d.project));
    }
  }
  draw(d) {
    this._last = d;
    const { focus, rel, hits, ov, mood } = d;
    const root = this.root; root.empty();
    this.factI = this.factI || 0;
    this.tab = this.tab || 'now';
    const anim = this._anim !== false; this._anim = anim;
    if (!this.bar) {
      this.bar = document.createElement('div'); this.bar.className = 'bp-tabs';
      [['now', 'Overview'], ['open', 'Open'], ['you', 'You'], ['chat', 'Ask']].forEach(([k, l]) => {
        const b = this.bar.createEl('button', { text: l, cls: 'bp-tab' }); b.dataset.k = k;
        b.onclick = () => { this.tab = k; this._anim = true; this.draw(this._last); };
      });
    }
    root.appendChild(this.bar);
    const order = ['now', 'open', 'you', 'chat'];
    this.bar.style.setProperty('--ti', order.indexOf(this.tab));
    this.bar.querySelectorAll('.bp-tab').forEach((b) => b.classList.toggle('on', b.dataset.k === this.tab));
    if (this.ov) this.ov.classList.toggle('bp-ov-chat', this.tab === 'chat');
    if (this.tab === 'chat') {
      const c = this.plugin.chat();
      root.appendChild(c.el); root.classList.remove('bp-anim'); this._anim = false; c.restore();
      return;
    }
    if (ov) {
      const now = new Date(), hero = root.createDiv({ cls: 'bp-hero' });
      hero.createDiv({ cls: 'd1', text: now.toLocaleDateString('en-US', { weekday: 'long' }) });
      hero.createDiv({ cls: 'd2', text: now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) });
      hero.createDiv({ cls: 'd3', text: ov.week + ' sessions this week · ' + ov.open + ' open' + (ov.stale ? ' · ' + ov.stale + ' stale' : '') });
    }
    this.stats(root, ov);
    const input = root.createEl('input', { cls: 'bp-search', type: 'search', placeholder: 'Search by meaning' });
    input.value = this.query;
    input.onkeydown = (e) => { if (e.key === 'Enter') { this.query = input.value.trim(); this.refresh(); } };
    if (this.query) {
      const s = root.createDiv(); s.createEl('h4', { text: 'Results for "' + this.query + '"' });
      if (!hits || !hits.length) s.createDiv({ cls: 'bp-off', text: 'Nothing found.' });
      else hits.forEach((n) => this.noteRow(s, n));
    }
    if (rel && (rel.entities.length || rel.notes.length)) {
      const s = root.createDiv();
      if (rel.entities.length) {
        s.createEl('h4', { text: 'In this note' });
        const c = s.createDiv({ cls: 'bp-chips' });
        rel.entities.forEach((e) => {
          const chip = c.createDiv({ cls: 'bp-chip', text: e.label });
          chip.onclick = () => { this.query = e.label; this.refresh(); };
        });
      }
      if (rel.notes.length) {
        s.createEl('h4', { text: 'Related notes' }).style.marginTop = '12px';
        rel.notes.forEach((n) => this.noteRow(s, n));
      }
    }
    const f = root.createDiv(); f.createEl('h4', { text: 'Open items · ' + focus.length + (ov && ov.stale ? ' (' + ov.stale + ' stale)' : '') });
    if (!focus.length) f.createDiv({ cls: 'bp-off', text: 'Nothing open.' });
    focus.forEach((i) => {
      const r = f.createDiv({ cls: 'bp-item' });
      const it = r.createDiv({ cls: 't' }); this.dot(it, i.project); it.createSpan({ text: i.text });
      r.createDiv({ cls: 'm', text: [i.project, i.first_day ? 'since ' + i.first_day.slice(5) : '', i.seen_in > 1 ? 'seen in ' + i.seen_in + ' sessions' : ''].filter(Boolean).join(' · ') });
      const a = r.createDiv({ cls: 'a' });
      const act = (label, status, cta) => {
        const b = a.createEl('button', { text: label, cls: 'bp-btn' + (cta ? ' mod-cta' : '') });
        b.onclick = async () => { await this.plugin.post('/api/item', { id: i.id, status }); this.refresh(); };
      };
      act('Done', 'done', true); act('Drop', 'dropped', false);
    });
    if (mood && mood.days && mood.days.length) {
      const s = root.createDiv(); s.createEl('h4', { text: 'Activity' });
      const ds = mood.days.slice(-21);
      this.vbars(s, ds.map((d) => ({ v: d.msgs, t: d.day + ': ' + d.msgs + ' msgs' })), 'bp-act');
      const ax = s.createDiv({ cls: 'bp-legend bp-axis' }); ax.createSpan({ text: ds[0].day.slice(5) }); ax.createSpan({ text: 'messages per day' }); ax.createSpan({ text: 'today' });
    }
    if (ov && ov.recent && ov.recent.length) {
      const s = root.createDiv(); s.createEl('h4', { text: 'Recent sessions' });
      ov.recent.forEach((n) => this.noteRow(s, n));
    }
    if (ov && ov.projects && ov.projects.length) {
      const s = root.createDiv(); s.createEl('h4', { text: 'Busy this week' });
      const max = ov.projects[0].n;
      ov.projects.forEach((p) => {
        const r = s.createDiv({ cls: 'bp-proj' });
        r.createSpan({ text: p.project }); const bar = r.createDiv({ cls: 'bp-pbar' });
        const fill = bar.createDiv(); fill.style.width = Math.round(100 * p.n / max) + '%';
        r.createSpan({ cls: 'c', text: String(p.n) });
      });
    }
    this.moodBlock(root, mood);
    const tabOf = (t) => /^Open/.test(t) ? 'open' : /^(You|When|By |Last \d)/.test(t) ? 'you' : 'now';
    let k = 0;
    Array.from(root.children).forEach((el) => {
      if (el === this.bar) return;
      if (el.classList.contains('bp-search') || (el.firstChild && /^Results for/.test(el.firstChild.textContent || ''))) { el.style.setProperty('--k', k++); return; }
      const h = el.querySelector('h4');
      const t = el.classList.contains('bp-hero') || el.classList.contains('bp-stats') ? 'now' : (h ? tabOf(h.textContent) : 'now');
      if (t !== this.tab) el.style.display = 'none'; else el.style.setProperty('--k', k++);
    });
    root.classList.toggle('bp-anim', anim);
    this._anim = false;
  }
}

module.exports = class BrainPanel extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.hosts = [];
    this.registerView(VIEW, (leaf) => new BrainView(leaf, this));   // kept only so old saved leaves can be dropped
    this.addRibbonIcon('sparkles', 'Brain panel (on the black hole map)', () => this.show());
    this.addCommand({ id: 'open', name: 'Open brain panel', callback: () => this.show() });
    this.addSettingTab(new Tab(this.app, this));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.later()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.hosts.forEach((h) => h.ov.isConnected && h.refresh())));
    this.registerInterval(window.setInterval(() => { this.hosts = this.hosts.filter((h) => h.ov.isConnected); this.hosts.forEach((h) => h.refresh()); }, 60000));
    this.app.workspace.onLayoutReady(async () => {
      this.app.workspace.detachLeavesOfType(VIEW);
      if (this.settings.autostart && !(await this.alive())) { await this.start(); await this.waitAlive(15000); }
      if (this.settings.autostart && !(await this.chatAlive())) this.startChat();
      this.attach();
    });
  }
  later() { window.clearTimeout(this._t); this._t = window.setTimeout(() => this.attach(), 400); }
  attach() {
    this.app.workspace.getLeavesOfType(BH).forEach((leaf) => {
      const v = leaf.view;
      if (!v || !v.contentEl || v.contentEl.querySelector(':scope > .bp-ov')) return;
      if (getComputedStyle(v.contentEl).position === 'static') v.contentEl.style.position = 'relative';
      const host = Object.create(BrainView.prototype);
      host.app = this.app; host.plugin = this; host.query = ''; host.factI = 0;
      host.ov = v.contentEl.createDiv({ cls: 'bp-ov bp-ov-in' + (this.settings.closed ? ' bp-ov-closed' : '') });
      const hd = host.ov.createDiv({ cls: 'bp-ov-hd' });
      hd.createSpan({ text: 'Brain' });
      const tg = hd.createEl('button', { cls: 'bp-ov-tg', text: this.settings.closed ? 'Show' : 'Hide' });
      tg.onclick = async () => {
        const c = host.ov.classList.toggle('bp-ov-closed');
        tg.setText(c ? 'Show' : 'Hide'); this.settings.closed = c; await this.saveData(this.settings);
        if (!c) { host._anim = true; host.refresh(); }
      };
      host.root = host.ov.createDiv({ cls: 'bp' });
      this.hosts.push(host);
      host.refresh();
    });
  }
  async show() {
    if (!this.app.workspace.getLeavesOfType(BH).length) {
      this.app.commands.executeCommandById('second-brain-black-hole:open-map');
      await new Promise((r) => setTimeout(r, 900));
    }
    this.attach();
    this.hosts.forEach((h) => { if (h.ov.isConnected && h.ov.classList.contains('bp-ov-closed')) h.ov.querySelector('.bp-ov-tg').click(); });
  }
  // Slide the chat out of the way and show a small return button in the map's top-left corner.
  setAway(on) {
    this.hosts.filter((h) => h.ov.isConnected).forEach((h) => {
      h.ov.classList.toggle('bp-ov-away', on);
      const par = h.ov.parentElement; let b = par.querySelector(':scope > .bp-return');
      if (on && !b) {
        b = par.createEl('button', { cls: 'bp-return' }); setIcon(b.createSpan({ cls: 'ic' }), 'arrow-left'); b.createSpan({ text: 'Back to chat' });
        b.onclick = () => this.setAway(false);
      }
      if (!on && b) { b.classList.add('out'); window.setTimeout(() => b.remove(), 260); }
    });
  }
  chat() { if (!this._chat) this._chat = new ChatPane(this); return this._chat; }
  // The chat asked to open a note: show the map, fly to the star, open the note in the map's reading panel.
  async goto(rel) {
    const ws = this.app.workspace;
    this.setAway(true);
    await sleep(380);
    let leaf = ws.getLeavesOfType(BH)[0];
    if (!leaf) { this.app.commands.executeCommandById('second-brain-black-hole:open-map'); await sleep(900); leaf = ws.getLeavesOfType(BH)[0]; }
    if (!leaf) { ws.openLinkText(rel.replace(/\.md$/, ''), '', false); return; }
    ws.revealLeaf(leaf);
    const v = leaf.view;
    for (let k = 0; k < 24 && !(v.graph && v.map); k++) await sleep(250);
    const i = v.graph && v.graph.nodes ? v.graph.nodes.findIndex((n) => n.path === rel) : -1;
    if (i >= 0 && typeof v.showPage === 'function') v.showPage(i);
    else ws.openLinkText(rel.replace(/\.md$/, ''), '', false);
  }
  chatAlive() { return this.alive(); }
  waitChat(ms) { return this.waitAlive(ms); }
  startChat() { return this.start(); }
  ping(s) { try { requestUrl({ url: this.settings.base + '/api/ping?s=' + encodeURIComponent(String(s).slice(0, 80)), throw: false }); } catch (e) {} }
  async waitAlive(ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await this.alive()) return true; await new Promise((r) => setTimeout(r, 500)); } return false; }
  async alive() { try { await requestUrl({ url: this.settings.base + '/api/projects', throw: true }); return true; } catch (e) { return false; } }
  async get(path) { try { return (await requestUrl({ url: this.settings.base + path })).json; } catch (e) { return null; } }
  async post(path, body) {
    try { return (await requestUrl({ url: this.settings.base + path, method: 'POST', contentType: 'application/json', headers: { 'X-BH': '1', 'X-Brain': '1' }, body: JSON.stringify(body) })).json; }
    catch (e) { new Notice('Blackhole: request failed'); return null; }
  }
  viewerPath() {
    const fs = require('fs'), path = require('path'), os = require('os');
    if (this.settings.viewer) return this.settings.viewer;
    const root = path.join(os.homedir(), '.claude', 'plugins');
    const cands = [];
    try {
      const base = path.join(root, 'cache', 'blackhole', 'blackhole-memory');
      fs.readdirSync(base).sort().reverse().forEach((v) => cands.push(path.join(base, v, 'engine', 'viewer.py')));
    } catch (e) { /* not installed from the marketplace */ }
    cands.push(path.join(root, 'marketplaces', 'blackhole', 'plugin', 'engine', 'viewer.py'));
    return cands.find((p) => fs.existsSync(p)) || cands[cands.length - 1];
  }
  async start() {
    try {
      const path = require('path'), { spawn } = require('child_process');
      const script = this.viewerPath();
      const port = new URL(this.settings.base).port || '37778';
      const notes = path.join(this.app.vault.adapter.basePath, 'Local agent notes');
      spawn('python3', [script, '--port', port], { detached: true, stdio: 'ignore', cwd: path.dirname(script), env: Object.assign({}, process.env, { BH_NOTES_DIR: notes }) }).unref();
    } catch (e) { new Notice('Blackhole: could not start the viewer'); }
  }
};

class Tab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl: el } = this; el.empty();
    new Setting(el).setName('Server address').addText((t) => t.setValue(this.plugin.settings.base).onChange(async (v) => { this.plugin.settings.base = v.trim(); await this.plugin.saveData(this.plugin.settings); }));
    new Setting(el).setName('Start the server with Obsidian').addToggle((t) => t.setValue(this.plugin.settings.autostart).onChange(async (v) => { this.plugin.settings.autostart = v; await this.plugin.saveData(this.plugin.settings); }));
    new Setting(el).setName('Path to viewer.py').setDesc('Leave empty to use the blackhole-memory plugin').addText((t) => t.setValue(this.plugin.settings.viewer).onChange(async (v) => { this.plugin.settings.viewer = v.trim(); await this.plugin.saveData(this.plugin.settings); }));
  }
}
