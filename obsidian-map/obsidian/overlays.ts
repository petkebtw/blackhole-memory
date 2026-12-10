import { App, Component, MarkdownRenderer, Notice, setIcon, TFile } from 'obsidian';
import type { MapGraph, MapNode } from '../src/blackhole.js';
import { tagsDetailed, tagsFor } from './note-tags';
import { readSidecar, removeItem, ShotOverlay, SIDECAR } from './annotations';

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

const IMAGE_EXT = /^(png|jpe?g|webp|gif)$/i;

// Newest images in the vault, for the dashboard card.
export function latestImages(app: App, count: number): TFile[] {
  return app.vault.getFiles().filter(f => IMAGE_EXT.test(f.extension))
    .sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, count);
}

// Full-size image over the map with its agent annotations; click anywhere to close.
export function showLightbox(app: App, host: HTMLElement, src: string, alt: string, image: string | null): void {
  const box = host.createDiv({cls: 'sbbh-lightbox'});
  const wrap = box.createDiv();
  const big = wrap.createEl('img', {attr: {src, alt}});
  let shot: ShotOverlay | null = null;
  if (image) {
    const current = new ShotOverlay(wrap, big, image);
    shot = current;
    const list = box.createDiv({cls: 'sbbh-ann-list'});
    list.addEventListener('click', event => event.stopPropagation());
    current.attachList(list, id => { void removeItem(app, image, id).then(items => current.setItems(items), () => undefined); });
    void readSidecar(app, image).then(items => current.setItems(items));
  }
  box.addEventListener('click', () => { shot?.destroy(); box.remove(); });
}

const pad = (n: number): string => String(n).padStart(2, '0');

// Save an image under Screenshots/ and embed it under "## Screenshots" at the end of the note.
export async function addScreenshot(app: App, note: TFile, data: ArrayBuffer, ext: string): Promise<void> {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  if (!app.vault.getFolderByPath('Screenshots')) await app.vault.createFolder('Screenshots');
  const name = `${note.basename}-${stamp}.${ext}`;
  await app.vault.createBinary(`Screenshots/${name}`, data);
  const embed = `![[Screenshots/${name}]]`;
  await app.vault.process(note, text => {
    const lines = text.replace(/\s+$/, '').split('\n');
    const at = lines.findIndex(l => /^##\s+Screenshots\s*$/.test(l));
    if (at < 0) return [...lines, '', '## Screenshots', '', embed, ''].join('\n');
    let end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
    if (end < 0) end = lines.length;
    lines.splice(end, 0, '', embed, ...(end < lines.length ? [''] : []));
    return lines.join('\n') + '\n';
  });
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
  private shots = new Set<ShotOverlay>();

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

  setSearch(query: string): void {
    this.search.value = query;
    this.current = null;
    this.render();
  }

  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  open(graph: MapGraph, index: number | null): void {
    this.graph = graph;
    this.isOpen = true;
    this.el.show();
    this.el.doc.addEventListener('paste', this.onPaste);
    this.show(index);
  }

  close(): void {
    this.isOpen = false;
    this.el.hide();
    this.el.doc.removeEventListener('paste', this.onPaste);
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

  private readonly onPaste = (event: ClipboardEvent): void => {
    if (!this.isOpen || this.current === null) return;
    const item = [...event.clipboardData?.items ?? []].find(i => i.kind === 'file' && i.type.startsWith('image/'));
    const blob = item?.getAsFile();
    if (!blob) return;
    event.preventDefault();
    void this.saveImage(blob);
  };

  // Save an image for the note on show, then redraw the panel so it appears.
  private async saveImage(blob: Blob): Promise<void> {
    const node = this.current === null ? null : this.graph?.nodes[this.current] ?? null;
    const file = node ? this.app.vault.getFileByPath(node.path) : null;
    if (!file) return;
    const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
    try {
      await addScreenshot(this.app, file, await blob.arrayBuffer(), ext);
      new Notice('Screenshot added to ' + file.basename);
      if (this.isOpen && this.current !== null && this.graph?.nodes[this.current]?.path === file.path) this.render();
    } catch (error) {
      new Notice('Could not save screenshot: ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  private unloadRenderer(): void {
    this.renderer?.unload();
    this.renderer = null;
    for (const shot of this.shots) shot.destroy();
    this.shots.clear();
  }

  // A sidecar changed on disk (an agent annotated, or one was deleted): redraw every copy of that screenshot.
  onSidecar(path: string): void {
    if (!path.endsWith(SIDECAR)) return;
    const image = path.slice(0, -SIDECAR.length);
    for (const shot of [...this.shots]) {
      if (!shot.wrap.isConnected) { shot.destroy(); this.shots.delete(shot); continue; }
      if (shot.image === image) void readSidecar(this.app, image).then(items => shot.setItems(items));
    }
  }

  // Vault path of a rendered image, or null for external images.
  private imagePath(img: HTMLImageElement, from: string): string | null {
    const embed = img.closest('.internal-embed')?.getAttribute('src') ?? img.getAttribute('src') ?? '';
    if (!embed || /^(https?|data):/.test(embed)) return null;
    const link = decodeURIComponent(embed.split('#')[0] ?? '');
    return this.app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null;
  }

  private track(shot: ShotOverlay): void {
    this.shots.add(shot);
    void readSidecar(this.app, shot.image).then(items => shot.setItems(items));
  }

  private openLightbox(img: HTMLImageElement, image: string | null): void {
    const box = (this.el.parentElement ?? this.el).createDiv({cls: 'sbbh-lightbox'});
    const wrap = box.createDiv();
    const big = wrap.createEl('img', {attr: {src: img.currentSrc || img.src, alt: img.alt}});
    let shot: ShotOverlay | null = null;
    if (image) {
      shot = new ShotOverlay(wrap, big, image);
      const list = box.createDiv({cls: 'sbbh-ann-list'});
      list.addEventListener('click', event => event.stopPropagation());
      shot.attachList(list, id => {
        void removeItem(this.app, image, id).then(items => { for (const s of this.shots) if (s.image === image) s.setItems(items); }, () => undefined);
      });
      this.track(shot);
    }
    box.addEventListener('click', () => { if (shot) { shot.destroy(); this.shots.delete(shot); } box.remove(); });
  }

  private render(): void {
    const graph = this.graph;
    if (!graph) return;
    const nodes = graph.nodes;
    const query = this.search.value.trim().toLowerCase();
    const list = nodes.map((node, i) => i)
      .filter(i => !query || (nodes[i]?.title.toLowerCase().includes(query) ?? false) || (query.startsWith('#') && this.tagsOf(nodes[i]).some(t => t.includes(query))))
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

  // Real and derived tags of a note, with the leading #.
  private tagsOf(node: MapNode | undefined): string[] {
    const file = node ? this.app.vault.getFileByPath(node.path) : null;
    return file ? tagsFor(this.app, file) : [];
  }

  // Filter the list by a tag, as if it was typed into search.
  searchTag(tag: string): void {
    this.search.value = tag;
    this.current = null;
    this.render();
    this.search.focus();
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
    const tags = file ? tagsDetailed(this.app, file) : [];
    if (tags.length) {
      const row = this.body.createDiv({cls: 'sbbh-pages-tags'});
      for (const {tag, auto} of tags) {
        const chip = row.createEl('button', {cls: 'sbbh-pages-tag', text: tag, attr: {type: 'button'}});
        if (auto) chip.addClass('sbbh-tag-auto');
        chip.addEventListener('click', () => this.searchTag(tag));
      }
    }
    const add = this.body.createEl('button', {cls: 'sbbh-pages-open sbbh-pages-addshot', text: 'Add screenshot', attr: {type: 'button'}});
    const picker = this.body.createEl('input', {cls: 'sbbh-hidden', attr: {type: 'file', accept: 'image/png,image/jpeg,image/webp'}});
    add.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      const picked = picker.files?.[0];
      if (picked) void this.saveImage(picked);
    });
    const open = this.body.createEl('button', {cls: 'sbbh-pages-open', text: 'Open file ↗', attr: {type: 'button'}});
    open.addEventListener('click', () => { if (file) void this.app.workspace.getLeaf('tab').openFile(file); });
    const content = this.body.createDiv({cls: 'sbbh-pages-content markdown-rendered'});
    if (!(file instanceof TFile)) return;
    const text = await this.app.vault.cachedRead(file);
    const component = new Component();
    component.load();
    this.renderer = component;
    await MarkdownRenderer.render(this.app, text, content, file.path, component);
    // Screenshots open full size over the map; agent annotations are drawn on top of them.
    content.querySelectorAll('img').forEach(img => {
      img.addClass('sbbh-shot');
      const image = this.imagePath(img, file.path);
      if (image) {
        const wrap = createDiv();
        img.before(wrap);
        wrap.appendChild(img);
        this.track(new ShotOverlay(wrap, img, image));
      }
      img.addEventListener('click', event => {
        event.preventDefault();
        this.openLightbox(img, image);
      });
    });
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
