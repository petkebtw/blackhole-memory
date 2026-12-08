import { App, Component, MarkdownRenderer, setIcon, TFile } from 'obsidian';
import type { MapGraph, MapNode } from '../src/blackhole.js';

type Listen = (el: HTMLElement, type: string, callback: (event: Event) => void) => void;

const hourGreeting = (hour: number): string =>
  hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : hour >= 18 && hour < 23 ? 'Good evening' : 'Late session';

function sinceText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 6e4));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const joinTitles = (titles: string[]): string =>
  titles.length <= 1 ? titles.join('') : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;

// Top-left: app name, vault and fps, plus a greeting that types out what changed since the last visit.
export class Header {
  readonly el: HTMLElement;
  private readonly sub: HTMLElement;
  private readonly greeting: HTMLElement;
  private vault = '';
  private fps = 0;
  private typing = 0;
  private fadeTimer = 0;

  constructor(host: HTMLElement, vaultName: string) {
    this.vault = vaultName;
    this.el = host.createDiv({cls: 'sbbh-header'});
    this.el.createDiv({cls: 'sbbh-header-title', text: 'Second Brain'});
    this.sub = this.el.createDiv({cls: 'sbbh-header-sub'});
    this.greeting = this.el.createDiv({cls: 'sbbh-greeting'});
    this.greeting.hide();
    this.renderSub();
  }

  setFps(fps: number): void {
    this.fps = fps;
    this.renderSub();
  }

  private renderSub(): void {
    this.sub.setText(`${this.vault} · ${this.fps ? this.fps + ' fps' : '– fps'}`);
  }

  // lastVisit = 0 on the first visit.
  greet(graph: MapGraph, name: string, lastVisit: number, reducedMotion: boolean): void {
    const win = this.el.win;
    const now = Date.now();
    const title = `${hourGreeting(new Date(now).getHours())}${name ? ', ' + name : ''}.`;
    let since: string;
    let body: string;
    const groups = Object.keys(graph.regions).length;
    if (!lastVisit) {
      since = 'First visit';
      body = `Your vault has ${graph.nodes.length} pages in ${groups} groups. Every star is a note; lines are links between them.`;
    } else {
      since = `Since you were last here · ${sinceText(now - lastVisit)}`;
      const changed = graph.nodes.filter(node => (node.modified ?? 0) > lastVisit)
        .sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
      if (!changed.length) {
        body = `Nothing changed since your last visit. ${graph.nodes.length} pages across ${groups} groups.`;
      } else {
        const count = new Map<string, number>();
        for (const node of changed) count.set(node.region, (count.get(node.region) ?? 0) + 1);
        const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
        const records = changed.filter(node => node.category === 'Record');
        const titles = (records.length ? records : changed).slice(0, 2).map(node => node.title);
        body = `${changed.length} page${changed.length === 1 ? '' : 's'} changed since your last visit, mostly in ${top}. New: ${joinTitles(titles)}.`;
      }
    }
    this.greeting.empty();
    this.greeting.createEl('h1', {text: title});
    this.greeting.createDiv({cls: 'sbbh-greeting-since', text: since});
    const text = this.greeting.createEl('p');
    const caret = this.greeting.createSpan({cls: 'sbbh-caret'});
    this.greeting.show();
    this.greeting.removeClass('is-fading');
    win.clearInterval(this.typing);
    win.clearTimeout(this.fadeTimer);
    if (reducedMotion) { text.setText(body); caret.remove(); }
    else {
      let shown = 0;
      this.typing = win.setInterval(() => {
        shown = Math.min(body.length, shown + 2);
        text.setText(body.slice(0, shown));
        text.append(caret);
        if (shown >= body.length) win.clearInterval(this.typing);
      }, 28);
    }
    this.fadeTimer = win.setTimeout(() => this.dismissGreeting(), 14000);
  }

  dismissGreeting(): void {
    if (!this.greeting.isShown()) return;
    const win = this.el.win;
    win.clearInterval(this.typing);
    this.greeting.addClass('is-fading');
    win.setTimeout(() => this.greeting.hide(), 600);
  }

  destroy(): void {
    this.el.win.clearInterval(this.typing);
    this.el.win.clearTimeout(this.fadeTimer);
  }
}

export interface DockActions {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  toggleMotion: () => void;
  toggleFullscreen: () => void;
  home: () => void;
  pages: () => void;
}

// Bottom-center control bar: zoom, reset, pause, fullscreen | Home, Pages.
export class Dock {
  readonly el: HTMLElement;
  private readonly pause: HTMLButtonElement;
  private readonly full: HTMLButtonElement;
  private readonly homeBtn: HTMLButtonElement;
  private readonly pagesBtn: HTMLButtonElement;

  constructor(host: HTMLElement, actions: DockActions, listen: Listen) {
    this.el = host.createDiv({cls: 'sbbh-dock', attr: {role: 'toolbar', 'aria-label': 'Map controls'}});
    const icon = (iconName: string, label: string, fn: () => void) => {
      const button = this.el.createEl('button', {cls: 'sbbh-dock-icon', attr: {type: 'button', 'aria-label': label}});
      setIcon(button, iconName);
      listen(button, 'click', fn);
      return button;
    };
    icon('minus', 'Zoom out', actions.zoomOut);
    icon('plus', 'Zoom in', actions.zoomIn);
    icon('rotate-ccw', 'Reset view', actions.reset);
    this.el.createSpan({cls: 'sbbh-dock-gap'});
    this.pause = icon('pause', 'Pause motion', actions.toggleMotion);
    this.full = icon('maximize', 'Full screen', actions.toggleFullscreen);
    const pill = (text: string, fn: () => void) => {
      const button = this.el.createEl('button', {cls: 'sbbh-dock-pill', text, attr: {type: 'button'}});
      listen(button, 'click', fn);
      return button;
    };
    this.homeBtn = pill('Home', actions.home);
    this.pagesBtn = pill('Pages', actions.pages);
  }

  setMotion(on: boolean): void {
    setIcon(this.pause, on ? 'pause' : 'play');
    this.pause.setAttribute('aria-label', on ? 'Pause motion' : 'Resume motion');
  }

  setFullscreen(on: boolean): void {
    setIcon(this.full, on ? 'minimize' : 'maximize');
  }

  setActive(home: boolean, pages: boolean): void {
    this.homeBtn.toggleClass('is-active', home);
    this.pagesBtn.toggleClass('is-active', pages);
  }
}

export interface PagesActions {
  // a note was picked in the list: show it on the map too
  onPick: (index: number) => void;
  onClose: () => void;
}

// Right-hand panel: search, a note picker, and the selected note rendered by Obsidian, with "Open file".
export class PagesPanel {
  readonly el: HTMLElement;
  isOpen = false;
  private graph: MapGraph | null = null;
  private current: number | null = null;
  private readonly search: HTMLInputElement;
  private readonly picker: HTMLSelectElement;
  private readonly body: HTMLElement;
  private renderer: Component | null = null;

  constructor(host: HTMLElement, private readonly app: App, private readonly actions: PagesActions, listen: Listen) {
    this.el = host.createDiv({cls: 'sbbh-pages', attr: {role: 'dialog', 'aria-label': 'Pages'}});
    this.el.hide();
    const top = this.el.createDiv({cls: 'sbbh-pages-top'});
    top.createEl('h3', {text: 'Pages'});
    const close = top.createEl('button', {cls: 'sbbh-dash-close', text: '×', attr: {type: 'button', 'aria-label': 'Close pages'}});
    listen(close, 'click', () => actions.onClose());
    const searchWrap = this.el.createDiv({cls: 'sbbh-dash-search'});
    setIcon(searchWrap.createSpan({cls: 'sbbh-dash-search-icon'}), 'search');
    this.search = searchWrap.createEl('input', {attr: {type: 'search', placeholder: 'Search pages (press / anywhere)', spellcheck: 'false'}});
    listen(this.search, 'input', () => { this.current = null; this.render(); });
    this.picker = this.el.createEl('select', {cls: 'sbbh-pages-select dropdown'});
    listen(this.picker, 'change', () => {
      const index = Number(this.picker.value);
      if (Number.isInteger(index) && index >= 0) actions.onPick(index);
    });
    this.body = this.el.createDiv({cls: 'sbbh-pages-body'});
  }

  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  open(graph: MapGraph, index: number | null): void {
    this.graph = graph;
    this.isOpen = true;
    this.el.show();
    this.show(index);
  }

  close(): void {
    this.isOpen = false;
    this.el.hide();
    this.unloadRenderer();
  }

  update(graph: MapGraph): void {
    this.graph = graph;
    if (this.isOpen) this.render();
  }

  show(index: number | null): void {
    this.current = index;
    if (index !== null) this.search.value = '';
    this.render();
  }

  private unloadRenderer(): void {
    this.renderer?.unload();
    this.renderer = null;
  }

  private render(): void {
    const graph = this.graph;
    if (!graph) return;
    const nodes = graph.nodes;
    const query = this.search.value.trim().toLowerCase();
    const list = nodes.map((node, i) => i)
      .filter(i => !query || (nodes[i]?.title.toLowerCase().includes(query) ?? false))
      .sort((a, b) => (nodes[a]?.title ?? '').localeCompare(nodes[b]?.title ?? ''));
    this.picker.empty();
    this.picker.createEl('option', {text: list.length ? `${list.length} page${list.length === 1 ? '' : 's'}` : 'No matching pages', value: '-1'});
    for (const i of list.slice(0, 400)) this.picker.createEl('option', {text: nodes[i]?.title ?? '', value: String(i)});
    this.picker.value = String(this.current ?? -1);
    this.unloadRenderer();
    this.body.empty();
    const node = this.current === null ? null : nodes[this.current] ?? null;
    if (!node) { this.renderList(list.slice(0, 60)); return; }
    void this.renderNote(node);
  }

  private renderList(indexes: number[]): void {
    const nodes = this.graph?.nodes ?? [];
    for (const i of indexes) {
      const node = nodes[i];
      if (!node) continue;
      const row = this.body.createEl('button', {cls: 'sbbh-dash-row', attr: {type: 'button'}});
      row.createSpan({cls: 'sbbh-dash-row-title', text: node.title});
      row.createSpan({cls: 'sbbh-dash-row-sub', text: node.region});
      row.addEventListener('click', () => this.actions.onPick(i));
    }
  }

  private async renderNote(node: MapNode): Promise<void> {
    const file = this.app.vault.getFileByPath(node.path);
    const kind: unknown = file ? this.app.metadataCache.getFileCache(file)?.frontmatter?.type : null;
    const kicker = kind === 'session' ? 'Chat record' : kind === 'topic' ? 'Topic' : kind === 'project' ? 'Project' : node.region;
    this.body.createSpan({cls: 'sbbh-pages-kicker', text: kicker});
    this.body.createEl('h2', {cls: 'sbbh-pages-title', text: node.title});
    if (node.modified) this.body.createDiv({cls: 'sbbh-pages-meta', text: 'Updated ' + new Date(node.modified).toISOString().slice(0, 10)});
    const open = this.body.createEl('button', {cls: 'sbbh-pages-open', text: 'Open file ↗', attr: {type: 'button'}});
    open.addEventListener('click', () => { if (file) void this.app.workspace.getLeaf('tab').openFile(file); });
    const content = this.body.createDiv({cls: 'sbbh-pages-content markdown-rendered'});
    if (!(file instanceof TFile)) return;
    const text = await this.app.vault.cachedRead(file);
    const component = new Component();
    component.load();
    this.renderer = component;
    await MarkdownRenderer.render(this.app, text, content, file.path, component);
    // Internal links inside the preview open the linked note on the map.
    content.querySelectorAll('a.internal-link').forEach(link => link.addEventListener('click', event => {
      event.preventDefault();
      const target = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
      const dest = this.app.metadataCache.getFirstLinkpathDest(target.split('#')[0] ?? '', file.path);
      const index = dest ? (this.graph?.nodes.findIndex(n => n.path === dest.path) ?? -1) : -1;
      if (index >= 0) this.actions.onPick(index);
      else if (dest) void this.app.workspace.getLeaf('tab').openFile(dest);
    }));
  }
}
