import { hideDashboardTip, renderHomeDashboard, type DashboardElements } from '../src/dashboard.js';
import type { MapGraph } from '../src/blackhole.js';
import { setIcon, type App } from 'obsidian';
import { tagsDetailed } from './note-tags';
import { latestImages, showLightbox } from './overlays';
import { ColorPicker } from './color-picker';

export interface DashboardActions {
  onGroup: (name: string) => void;
  onNote: (index: number) => void;
  onClose: () => void;
  // a tag chip was clicked: filter the map and pages by it
  onTag: (tag: string) => void;
  // the saved chart color, or null for the theme accent
  getColor: () => string | null;
  saveColor: (color: string | null) => void;
  // vault paths of recently opened notes, newest first
  getRecentPaths: () => string[];
  // when a note was summarized (ms), from its front matter, for "Newest session summaries"
  getSummarized: (path: string) => number | null;
}

// The Home dashboard over the map: number tiles and charts, drawn by src/dashboard.js.
export class DashboardPanel {
  private readonly els: DashboardElements;
  private graph: MapGraph | null = null;
  private readonly picker: ColorPicker;
  isOpen = false;
  private readonly search: HTMLInputElement;
  private readonly results: HTMLElement;
  private readonly recentEl: HTMLElement;
  private readonly changedEl: HTMLElement;
  private readonly shotsEl: HTMLElement;
  private readonly host: HTMLElement;

  constructor(host: HTMLElement, private readonly app: App, private readonly actions: DashboardActions,
    registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void) {
    this.host = host;
    const panel = host.createDiv({cls: 'sbbh-dash', attr: {role: 'dialog', 'aria-label': 'Home dashboard'}});
    panel.hide();
    const top = panel.createDiv({cls: 'sbbh-dash-top'});
    const title = top.createEl('h2', {text: 'Home'});
    const date = title.createSpan({cls: 'sbbh-dash-date'});
    const buttons = top.createDiv({cls: 'sbbh-dash-actions'});
    // Quiet palette button: opens the chart color picker.
    const palette = buttons.createEl('button', {cls: 'clickable-icon sbbh-dash-palette', attr: {type: 'button', 'aria-label': 'Chart color'}});
    setIcon(palette, 'palette');
    const close = buttons.createEl('button', {cls: 'sbbh-dash-close', text: '×', attr: {type: 'button', 'aria-label': 'Close Home'}});
    registerDomEvent(close, 'click', () => actions.onClose());
    // Search every note by title; Enter or click opens the first match.
    const searchWrap = panel.createDiv({cls: 'sbbh-dash-search'});
    setIcon(searchWrap.createSpan({cls: 'sbbh-dash-search-icon'}), 'search');
    this.search = searchWrap.createEl('input', {attr: {type: 'search', placeholder: 'Search every page…', 'aria-label': 'Search notes', spellcheck: 'false'}});
    this.results = searchWrap.createDiv({cls: 'sbbh-dash-results'});
    this.results.hide();
    registerDomEvent(this.search, 'input', () => this.renderResults());
    registerDomEvent(this.search, 'keydown', event => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Enter') { const first = this.matches()[0]; if (first !== undefined) actions.onNote(first); }
    });
    const kpis = panel.createDiv({cls: 'kpis'});
    const grid = panel.createDiv({cls: 'dash-grid'});
    const card = (heading: string, sub: string, cls: string) => {
      const section = grid.createEl('section', {cls: 'chart-card'});
      section.createEl('h3', {text: heading});
      section.createEl('p', {cls: 'sub', text: sub});
      return section.createDiv({cls});
    };
    const activity = card('Notes updated', 'Per day, last 30 days', 'chart');
    const groups = card('Ideas by group', 'Headings per group · select to fly there', 'bar-list');
    const connected = card('Most connected notes', 'Links to other notes · select to open', 'bar-list');
    const lists = panel.createDiv({cls: 'sbbh-dash-lists'});
    const listCard = (heading: string) => {
      const section = lists.createEl('section', {cls: 'sbbh-dash-listcard'});
      section.createEl('h4', {text: heading});
      return section.createDiv({cls: 'sbbh-dash-rows'});
    };
    this.recentEl = listCard('Recent activity');
    this.changedEl = listCard('Newest session summaries');
    this.shotsEl = listCard('Screenshots');
    this.shotsEl.addClass('sbbh-dash-shots');
    const tip = panel.createDiv({cls: 'sbbh-dash-tip', attr: {role: 'tooltip'}});
    tip.hidden = true;
    this.els = {panel, date, kpis, activity, groups, connected, tip};
    this.picker = new ColorPicker(panel, {
      onPreview: color => this.applyColor(color),
      onSave: color => { this.applyColor(color); actions.saveColor(color); },
    }, registerDomEvent);
    registerDomEvent(palette, 'click', () => {
      if (this.picker.isOpen) this.picker.cancel();
      else this.picker.open(actions.getColor(), this.themeAccent());
    });
    this.applyColor(actions.getColor());
  }

  get pickerOpen(): boolean {
    return this.picker.isOpen;
  }

  // Close the color picker without saving.
  cancelPicker(): void {
    this.picker.cancel();
  }

  private applyColor(color: string | null): void {
    this.els.panel.setCssProps({'--sbbh-chart': color ?? 'var(--interactive-accent)'});
  }

  // The theme's accent as #rrggbb, so the picker can start from it.
  private themeAccent(): string {
    const probe = this.els.panel.createDiv({cls: 'sbbh-accent-probe'});
    const rgb = getComputedStyle(probe).color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [124, 92, 255];
    probe.remove();
    return '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('');
  }

  open(graph: MapGraph): void {
    this.graph = graph;
    this.isOpen = true;
    this.els.panel.show();
    this.els.panel.scrollTop = 0;
    this.search.value = '';
    const reduced = this.els.panel.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.render(!reduced);
  }

  close(): void {
    if (!this.isOpen) return;
    this.picker.cancel();
    this.isOpen = false;
    hideDashboardTip(this.els);
    this.els.panel.hide();
  }

  // New notes or a resized pane: redraw if it's showing.
  update(graph: MapGraph): void {
    this.graph = graph;
    if (this.isOpen) this.render(false);
  }

  private render(countUp: boolean): void {
    if (!this.graph) return;
    renderHomeDashboard(this.els, this.graph, {countUp, onGroup: this.actions.onGroup, onNote: this.actions.onNote});
    const nodes = this.graph.nodes;
    const byPath = new Map(nodes.map((node, i) => [node.path, i]));
    const opened = this.actions.getRecentPaths().map(path => byPath.get(path)).filter((i): i is number => i !== undefined).slice(0, 5);
    this.fillRows(this.recentEl, opened, () => 'Opened', 'Notes you open will appear here.');
    const summarized = nodes.map((node, i) => ({i, at: this.actions.getSummarized(node.path)}))
      .filter((s): s is {i: number; at: number} => s.at !== null).sort((a, b) => b.at - a.at).slice(0, 6);
    if (summarized.length) this.fillRows(this.changedEl, summarized.map(s => s.i), i => 'Summary created ' + this.ago(summarized.find(s => s.i === i)?.at ?? 0), '');
    else {
      const changed = nodes.map((node, i) => i).sort((a, b) => (nodes[b]?.modified ?? 0) - (nodes[a]?.modified ?? 0)).slice(0, 6);
      this.fillRows(this.changedEl, changed, i => 'Changed ' + this.ago(nodes[i]?.modified ?? 0), 'No notes yet.');
    }
    this.renderShots();
    this.renderResults();
  }

  // Latest 6 images in the vault as thumbnails; click opens the lightbox with annotations.
  private renderShots(): void {
    const el = this.shotsEl;
    el.empty();
    const files = latestImages(this.app, 6);
    if (!files.length) { el.createEl('p', {cls: 'sbbh-dash-empty', text: 'No screenshots yet. Open a note on the map and paste one.'}); return; }
    for (const file of files) {
      const src = this.app.vault.getResourcePath(file);
      const thumb = el.createEl('button', {cls: 'sbbh-dash-shot', attr: {type: 'button', 'aria-label': file.basename}});
      thumb.createEl('img', {attr: {src, alt: file.basename, loading: 'lazy'}});
      thumb.addEventListener('click', () => showLightbox(this.app, this.host, src, file.basename, file.path));
    }
  }

  // One row per note: title, then a quiet line with what happened and its group.
  private fillRows(el: HTMLElement, indexes: number[], what: (i: number) => string, empty: string): void {
    el.empty();
    if (!indexes.length) { el.createEl('p', {cls: 'sbbh-dash-empty', text: empty}); return; }
    for (const i of indexes) {
      const node = this.graph?.nodes[i];
      if (!node) continue;
      const row = el.createEl('button', {cls: 'sbbh-dash-row', attr: {type: 'button'}});
      row.createSpan({cls: 'sbbh-dash-row-title', text: node.title});
      row.createSpan({cls: 'sbbh-dash-row-sub', text: `${what(i)} · ${node.region}`});
      const file = this.app.vault.getFileByPath(node.path);
      const tags = file ? tagsDetailed(this.app, file).slice(0, 3) : [];
      if (tags.length) {
        const chips = row.createDiv({cls: 'sbbh-dash-row-tags'});
        for (const {tag, auto} of tags) {
          const chip = chips.createSpan({cls: 'sbbh-pages-tag', text: tag, attr: {role: 'button', tabindex: '0'}});
          if (auto) chip.addClass('sbbh-tag-auto');
          chip.addEventListener('click', event => { event.stopPropagation(); this.actions.onTag(tag); });
        }
      }
      row.addEventListener('click', () => this.actions.onNote(i));
    }
  }

  private ago(t: number): string {
    const minutes = Math.max(0, Math.round((Date.now() - t) / 6e4));
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    return new Date(t).toISOString().slice(0, 10);
  }

  private matches(): number[] {
    const query = this.search.value.trim().toLowerCase();
    if (!query || !this.graph) return [];
    const nodes = this.graph.nodes;
    return nodes.map((node, i) => ({i, at: node.title.toLowerCase().indexOf(query)}))
      .filter(m => m.at >= 0).sort((a, b) => a.at - b.at || (nodes[a.i]?.title.length ?? 0) - (nodes[b.i]?.title.length ?? 0))
      .slice(0, 8).map(m => m.i);
  }

  private renderResults(): void {
    const found = this.matches();
    this.results.empty();
    if (!this.search.value.trim()) { this.results.hide(); return; }
    this.results.show();
    if (!found.length) { this.results.createEl('p', {cls: 'sbbh-dash-empty', text: 'No matching notes.'}); return; }
    this.fillRows(this.results, found, () => 'Note', '');
  }
}
