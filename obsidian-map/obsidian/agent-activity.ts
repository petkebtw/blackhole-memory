import { Modal, Notice, Platform, type App } from 'obsidian';
import type BlackHolePlugin from './main';

// Node modules are only there on desktop, so they are loaded at start() instead of imported (no @types/node here).
interface Fs {
  existsSync(p: string): boolean;
  statSync(p: string): {size: number};
  openSync(p: string, flags: string): number;
  readSync(fd: number, buf: Uint8Array, offset: number, length: number, position: number): number;
  closeSync(fd: number): void;
  watch(p: string, cb: () => void): FSWatcher;
}
interface FSWatcher { close(): void; on(event: 'error', cb: () => void): void }
let fs: Fs;
let LOG_PATH = '';
const utf8 = new TextDecoder();
const byteLength = (s: string): number => new TextEncoder().encode(s).length;
function readRange(from: number, to: number): string {
  const fd = fs.openSync(LOG_PATH, 'r');
  try {
    const buf = new Uint8Array(to - from);
    const got = fs.readSync(fd, buf, 0, buf.length, from);
    return utf8.decode(buf.subarray(0, got));
  } finally {
    fs.closeSync(fd);
  }
}

// Agents (Claude Code with the second-brain plugin) append one JSON line per tool call to this file.
const ACTIVE_MS = 30_000;
const IDLE_MS = 60_000;
const NOTICE_GAP_MS = 5_000;
const POLL_MS = 2_000;
const KEEP = 60;

export interface AgentEvent {
  ts: number;
  agent: string;
  tool: string;
  summary: string;
  paths: string[];
}

function parseLine(line: string): AgentEvent | null {
  try {
    const raw = JSON.parse(line) as Partial<AgentEvent>;
    if (typeof raw.ts !== 'number' || typeof raw.agent !== 'string') return null;
    return {
      ts: raw.ts,
      agent: raw.agent,
      tool: typeof raw.tool === 'string' ? raw.tool : '',
      summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 80) : '',
      paths: Array.isArray(raw.paths) ? raw.paths.filter((p): p is string => typeof p === 'string') : [],
    };
  } catch {
    return null;
  }
}

export const shortId = (id: string): string => id.replace(/^pid/, 'pid-').slice(0, 8);

// Tails the activity file (fs.watch plus a 2 s stat poll), shows notices and a status bar item.
export class AgentActivity {
  private events: AgentEvent[] = [];
  private offset = 0;
  private lastTs = 0;
  private readonly seen = new Map<string, {last: number; noticed: number}>();
  private watcher: FSWatcher | null = null;
  private pollTimer = 0;
  private statusEl: HTMLElement | null = null;
  private dot: HTMLElement | null = null;
  private count: HTMLElement | null = null;
  private reading = false;
  private listeners = new Set<(event: AgentEvent) => void>();

  constructor(private readonly plugin: BlackHolePlugin) {}

  get supported(): boolean {
    return Platform.isDesktopApp;
  }

  start(): void {
    if (!this.supported) return;
    const nodeRequire = (window as unknown as {require?: (id: string) => unknown}).require;
    if (!nodeRequire) return;
    fs = nodeRequire('fs') as Fs;
    const os = nodeRequire('os') as {homedir(): string};
    const path = nodeRequire('path') as {join(...parts: string[]): string};
    LOG_PATH = path.join(os.homedir(), '.local', 'state', 'bh-sync', 'agent-activity.jsonl');
    this.statusEl = this.plugin.addStatusBarItem();
    this.statusEl.addClass('sbbh-agent-status');
    this.dot = this.statusEl.createSpan({cls: 'sbbh-agent-dot'});
    this.count = this.statusEl.createSpan({cls: 'sbbh-agent-count'});
    this.statusEl.setAttribute('aria-label', 'Agent activity in your second brain');
    this.plugin.registerDomEvent(this.statusEl, 'click', () => new AgentModal(this.plugin.app, this).open());
    // History for the modal; only events after startup raise notices.
    try {
      const size = fs.existsSync(LOG_PATH) ? fs.statSync(LOG_PATH).size : 0;
      const start = Math.max(0, size - 32_000);
      if (size > start) {
        const lines = readRange(start, size).split('\n');
        if (start > 0) lines.shift();
        this.events = lines.map(parseLine).filter((e): e is AgentEvent => !!e).slice(-KEEP);
      }
      this.offset = size;
      this.lastTs = this.events[this.events.length - 1]?.ts ?? 0;
    } catch (error) {
      console.debug('Second Brain: agent log not readable yet', error);
    }
    this.watch();
    this.pollTimer = window.setInterval(() => { this.watch(); this.read(); this.render(); }, POLL_MS);
    this.plugin.register(() => this.stop());
    this.render();
  }

  stop(): void {
    window.clearInterval(this.pollTimer);
    this.watcher?.close();
    this.watcher = null;
    this.statusEl?.remove();
    this.statusEl = null;
  }

  // Re-read the setting: the status bar item and notices follow it.
  applySettings(): void {
    this.render();
  }

  onEvent(fn: (event: AgentEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  recent(): AgentEvent[] {
    return [...this.events].reverse();
  }

  activeAgents(now = Date.now()): string[] {
    const ids = new Set<string>();
    for (const event of this.events) if (now - event.ts <= ACTIVE_MS) ids.add(event.agent);
    return [...ids];
  }

  private watch(): void {
    if (this.watcher) return;
    try {
      // The directory may not exist until the first agent writes; the poll retries.
      this.watcher = fs.watch(LOG_PATH, () => this.read());
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null; });
    } catch {
      this.watcher = null;
    }
  }

  private read(): void {
    if (this.reading) return;
    this.reading = true;
    try {
      let size: number;
      try { size = fs.statSync(LOG_PATH).size; } catch { return; }
      if (size < this.offset) this.offset = 0; // truncated by the writer
      if (size === this.offset) return;
      const text = readRange(this.offset, size);
      // Keep a half-written last line for the next read.
      const cut = text.lastIndexOf('\n');
      if (cut < 0) return;
      this.offset += byteLength(text.slice(0, cut + 1));
      for (const line of text.slice(0, cut).split('\n')) {
        const event = parseLine(line);
        if (event && event.ts > this.lastTs) this.handle(event);
      }
    } catch (error) {
      console.debug('Second Brain: agent log read failed', error);
    } finally {
      this.reading = false;
    }
    this.render();
  }

  private handle(event: AgentEvent): void {
    this.lastTs = event.ts;
    this.events.push(event);
    if (this.events.length > KEEP) this.events.shift();
    const now = Date.now();
    const prev = this.seen.get(event.agent);
    const fresh = !prev || now - prev.last > IDLE_MS;
    const due = !prev || now - prev.noticed >= NOTICE_GAP_MS;
    let noticed = prev?.noticed ?? 0;
    if (this.plugin.settings.showAgentNotifications && (fresh || due)) {
      new Notice(`Agent ${shortId(event.agent)} is using your second brain: ${event.summary}`, 4000);
      noticed = now;
    }
    this.seen.set(event.agent, {last: now, noticed});
    for (const fn of this.listeners) fn(event);
  }

  private render(): void {
    if (!this.statusEl) return;
    const on = this.plugin.settings.showAgentNotifications;
    this.statusEl.toggle(on);
    const active = this.activeAgents().length;
    this.statusEl.toggleClass('is-active', active > 0);
    this.count?.setText(active ? `${active} agent${active === 1 ? '' : 's'}` : 'agents');
    this.dot?.setAttribute('aria-hidden', 'true');
  }
}

const ago = (ms: number): string => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

class AgentModal extends Modal {
  constructor(app: App, private readonly activity: AgentActivity) {
    super(app);
  }

  onOpen(): void {
    this.setTitle('Agent activity');
    const list = this.contentEl.createDiv({cls: 'sbbh-agent-list'});
    const events = this.activity.recent();
    if (!events.length) list.createDiv({cls: 'sbbh-agent-row-meta', text: 'No agent activity yet.'});
    for (const event of events) {
      const path0 = event.paths[0];
      const row = list.createEl('button', {cls: 'sbbh-agent-row', attr: {type: 'button'}});
      row.toggleClass('has-path', !!path0);
      row.createSpan({cls: 'sbbh-agent-row-meta', text: `${shortId(event.agent)} · ${ago(event.ts)}`});
      row.createSpan({cls: 'sbbh-agent-row-text', text: event.summary});
      if (path0) {
        row.addEventListener('click', () => {
          const file = this.app.vault.getFileByPath(path0);
          if (!file) return;
          this.close();
          void this.app.workspace.getLeaf('tab').openFile(file);
        });
      }
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
