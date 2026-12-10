import { debounce, ItemView, Keymap, Scope, WorkspaceLeaf, type KeymapEventHandler } from 'obsidian';
import { createBlackHole, supportsWebGL2, type BlackHole, type MapGraph, type MapNode } from '../src/blackhole.js';
import { DashboardPanel } from './dashboard-panel';
import { Dock, Header, PagesPanel } from './overlays';
import type BlackHolePlugin from './main';
import { pickFeatures } from '../src/features/index.js';
import { buildVaultGraph, readTemplateBodies, type NoteBody } from './vault-graph';

export const VIEW_TYPE = 'second-brain-black-hole';

export class BlackHoleView extends ItemView {
  // Not a navigable view: opening a note never replaces the map in this tab.
  navigation = false;
  private map: BlackHole | null = null;
  private host: HTMLElement | null = null;
  private message: HTMLElement | null = null;
  private toolbar: HTMLElement | null = null;
  private backButton: HTMLButtonElement | null = null;
  private dashboard: DashboardPanel | null = null;
  private header: Header | null = null;
  private dock: Dock | null = null;
  private pages: PagesPanel | null = null;
  private greeted = false;
  private graph: MapGraph | null = null;
  // Escape is only claimed while Home or a group is open, so Obsidian's own Escape works everywhere else.
  private escapeHandler: KeymapEventHandler | null = null;
  // Many vault events arrive in bursts (sync, bulk renames): rebuild once things settle.
  readonly scheduleRefresh = debounce(() => this.refresh(), 500, true);

  constructor(leaf: WorkspaceLeaf, private readonly plugin: BlackHolePlugin) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Black hole map';
  }

  getIcon(): string {
    return 'orbit';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('sbbh-view');
    if (!supportsWebGL2(this.contentEl.doc)) {
      this.showMessage('This map needs WebGL2, which is not available here. Try turning on hardware acceleration in Settings → Advanced, then restart Obsidian.');
      return;
    }
    this.host = this.contentEl.createDiv({cls: 'sbbh-host'});
    this.buildToolbar(this.host);
    this.header = new Header(this.host, this.app.vault.getName());
    const listen = (el: HTMLElement, type: string, callback: (event: Event) => void) =>
      this.registerDomEvent(el, type as keyof HTMLElementEventMap, callback);
    this.dock = new Dock(this.host, {
      zoomIn: () => this.map?.zoomBy(1.2),
      zoomOut: () => this.map?.zoomBy(1 / 1.2),
      reset: () => { this.map?.focusRegion(null); this.map?.resetCamera(); },
      toggleMotion: () => { if (this.map) this.map.setMotion(!this.map.motion); },
      toggleFullscreen: () => this.toggleFullscreen(),
      home: () => this.toggleDashboard(),
      pages: () => this.togglePages(),
    }, listen);
    this.dock.el.hide();
    this.pages = new PagesPanel(this.host, this.app, {
      onPick: index => this.showPage(index),
      onClose: () => this.closePages(),
    }, listen);
    this.registerDomEvent(this.host, 'pointerdown', () => this.header?.dismissGreeting());
    this.registerDomEvent(this.contentEl.doc, 'fullscreenchange', () => {
      this.dock?.setFullscreen(this.contentEl.doc.fullscreenElement === this.host);
      this.map?.resize();
    });
    // "/" focuses page search while the map is the active view.
    this.scope?.register([], '/', () => { this.openPages(null); this.pages?.focusSearch(); return false; });
    this.dashboard = new DashboardPanel(this.host, this.app, {
      onTag: tag => { this.openPages(null); this.pages?.searchTag(tag); },
      onGroup: name => { this.closeDashboard(); this.map?.focusRegion(name); },
      onNote: index => {
        this.closeDashboard();
        this.showPage(index);
      },
      onClose: () => this.closeDashboard(),
      getColor: () => this.plugin.settings.chartColor || null,
      getRecentPaths: () => this.app.workspace.getLastOpenFiles(),
      getSummarized: path => {
        const file = this.app.vault.getFileByPath(path);
        const value: unknown = file ? this.app.metadataCache.getFileCache(file)?.frontmatter?.summarized : null;
        const t = typeof value === 'string' ? Date.parse(value) : NaN;
        return Number.isFinite(t) ? t : null;
      },
      saveColor: color => {
        this.plugin.settings.chartColor = color ?? '';
        void this.plugin.saveSettings();
      },
    }, (el, type, callback) => this.registerDomEvent(el, type as keyof HTMLElementEventMap, callback));
    this.register(() => this.closeMap());
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.scheduleRefresh()));
    this.registerEvent(this.app.vault.on('create', () => this.scheduleRefresh()));
    this.registerEvent(this.app.vault.on('rename', () => this.scheduleRefresh()));
    this.registerEvent(this.app.vault.on('delete', () => this.scheduleRefresh()));
    this.app.workspace.onLayoutReady(() => this.refresh());
    await Promise.resolve();
  }

  async onClose(): Promise<void> {
    this.scheduleRefresh.cancel();
    this.bodyRead++; // a note read still in flight must not reopen the map
    this.closed = true;
    this.closeMap();
    await Promise.resolve();
  }

  onResize(): void {
    this.map?.resize();
    if (this.graph) this.dashboard?.update(this.graph);
  }

  resetCamera(): void {
    this.map?.resetCamera();
  }

  onSidecar(path: string): void {
    this.pages?.onSidecar(path);
  }

  // Top-left controls: Home is always there; Back appears while a group is open.
  private buildToolbar(host: HTMLElement): void {
    this.toolbar = host.createDiv({cls: 'sbbh-toolbar'});
    this.toolbar.hide();
    this.backButton = this.toolbar.createEl('button', {cls: 'sbbh-toolbar-button', text: '← All groups', attr: {type: 'button', 'aria-label': 'Leave this group and show all groups'}});
    this.backButton.hide();
    this.registerDomEvent(this.backButton, 'click', () => this.map?.focusRegion(null));
  }

  private onRegionChange(name: string | null): void {
    if (name === null) { this.backButton?.hide(); this.header?.el.show(); }
    else { this.backButton?.setText('← ' + name); this.backButton?.show(); this.header?.el.hide(); }
    this.updateEscape();
  }

  // Home: fly back to the full map and show the dashboard over it, like the web version.
  private toggleDashboard(): void {
    if (this.dashboard?.isOpen) { this.closeDashboard(); return; }
    if (!this.map || !this.graph) return;
    this.closePages();
    this.header?.dismissGreeting();
    this.map.focusRegion(null);
    this.map.flyHome();
    this.map.setOverlayOpen(true);
    this.dashboard?.open(this.graph);
    this.syncDock();
    this.updateEscape();
  }

  private syncDock(): void {
    this.dock?.setActive(!!this.dashboard?.isOpen, !!this.pages?.isOpen);
  }

  private togglePages(): void {
    if (this.pages?.isOpen) this.closePages();
    else this.openPages(this.map?.selected ?? null);
  }

  private openPages(index: number | null): void {
    if (!this.graph || !this.pages) return;
    this.closeDashboard();
    this.header?.dismissGreeting();
    if (!this.pages.isOpen) this.pages.open(this.graph, index);
    else this.pages.show(index);
    this.host?.addClass('has-pages');
    this.syncDock();
    this.updateEscape();
  }

  private closePages(): void {
    if (!this.pages?.isOpen) return;
    this.pages.close();
    this.host?.removeClass('has-pages');
    this.map?.select(null);
    this.syncDock();
    this.updateEscape();
  }

  // A note picked in the Pages panel or the dashboard: fly to its star and show it.
  // open = false (the chat's "take me there"): fly and highlight the star only, leave the note closed.
  private showPage(index: number, open = true): void {
    this.map?.select(index);
    if (open) this.openPages(index);
  }

  // What the chat assistant can read: where the map is and what is on screen.
  state(): {groups: string[]; group: string | null; selected: string | null; home: boolean; pages: boolean; motion: boolean} {
    const nodes = this.graph?.nodes ?? [];
    const sel = this.map?.selected;
    return {
      groups: Object.keys(this.graph?.regions ?? {}),
      group: this.map?.region ?? null,
      selected: typeof sel === 'number' ? (nodes[sel]?.path ?? null) : null,
      home: !!this.dashboard?.isOpen,
      pages: !!this.pages?.isOpen,
      motion: !!this.map?.motion,
    };
  }

  // Everything the dock, toolbar and panels can do, for the chat assistant. Returns a short result for the model.
  control(action: string, target = ''): string {
    const map = this.map;
    const graph = this.graph;
    if (!map || !graph) return 'the map is not ready';
    const find = (list: string[], q: string): string | null => {
      const s = q.trim().toLowerCase();
      if (!s) return null;
      return list.find(x => x.toLowerCase() === s) ?? list.find(x => x.toLowerCase().includes(s)) ?? null;
    };
    const noteIndex = (q: string): number => {
      const s = q.trim().toLowerCase();
      let i = graph.nodes.findIndex(n => n.path === q);
      if (i < 0) i = graph.nodes.findIndex(n => n.path.toLowerCase() === s || n.title.toLowerCase() === s);
      if (i < 0) i = graph.nodes.findIndex(n => n.path.toLowerCase().includes(s) || n.title.toLowerCase().includes(s));
      return i;
    };
    switch (action) {
      case 'home': if (!this.dashboard?.isOpen) this.toggleDashboard(); return 'showing Home';
      case 'filter': {
        // Keep only the stars whose title, path or group contain every word of the query (plural 's' ignored).
        const skip = new Set(['stars', 'star', 'only', 'show', 'the', 'of', 'me', 'notes', 'note', 'and', 'all', 'with', 'about', 'for', 'to']);
        const words = target.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1 && !skip.has(w)).map(w => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
        if (!words.length) return 'filter needs words to match';
        const hits: number[] = [];
        graph.nodes.forEach((n, i) => {
          const hay = `${n.title} ${n.path} ${n.region}`.toLowerCase();
          if (words.every(w => hay.includes(w))) hits.push(i);
        });
        if (!hits.length) return 'no notes match "' + target + '", nothing was filtered. Try fewer words.';
        this.closeDashboard(); this.closePages(); map.focusRegion(null); map.flyHome(); map.setFilter(hits);
        return `showing only ${hits.length} of ${graph.nodes.length} stars matching "${target}": ` + hits.slice(0, 5).map(i => graph.nodes[i]?.title).join('; ');
      }
      case 'clear_filter': map.setFilter(null); return 'showing all stars again';
      case 'overview': case 'back': this.closeDashboard(); this.closePages(); map.setFilter(null); map.focusRegion(null); map.flyHome(); return 'showing all groups';
      case 'group': {
        const name = find(Object.keys(graph.regions), target);
        if (!name) return 'no such group; groups are: ' + Object.keys(graph.regions).join(', ');
        this.closeDashboard(); map.focusRegion(name); return 'flew to group ' + name;
      }
      case 'goto': case 'select': case 'open': {
        const i = noteIndex(target);
        if (i < 0) return 'no such note: ' + target;
        this.closeDashboard();
        this.showPage(i, action === 'open');
        return (action === 'open' ? 'opened ' : 'flew to and highlighted ') + (graph.nodes[i]?.title ?? target);
      }
      case 'editor': {
        const i = noteIndex(target);
        const path = graph.nodes[i]?.path;
        if (!path) return 'no such note: ' + target;
        void this.app.workspace.openLinkText(path.replace(/\.md$/, ''), '', true);
        return 'opened in the Obsidian editor in a new tab';
      }
      case 'pages': if (!this.pages?.isOpen) this.openPages(map.selected ?? null); return 'pages panel open';
      case 'search': this.openPages(null); this.pages?.setSearch(target); return 'searching pages for ' + target;
      case 'close': this.closeDashboard(); this.closePages(); map.select(null); return 'panels closed';
      case 'zoom_in': map.zoomBy(1.5); return 'zoomed in';
      case 'zoom_out': map.zoomBy(1 / 1.5); return 'zoomed out';
      case 'reset': map.setFilter(null); map.focusRegion(null); map.resetCamera(); return 'camera reset';
      case 'motion': map.setMotion(!/^(off|false|stop|0)$/i.test(target.trim()) && (target.trim() ? true : !map.motion)); return map.motion ? 'motion on' : 'motion off';
      case 'fullscreen': this.toggleFullscreen(); return 'toggled fullscreen';
      default: return 'unknown action: ' + action;
    }
  }

  private toggleFullscreen(): void {
    const doc = this.contentEl.doc;
    if (doc.fullscreenElement) void doc.exitFullscreen();
    else void this.host?.requestFullscreen();
  }

  private closeDashboard(): void {
    if (!this.dashboard?.isOpen) return;
    this.dashboard.close();
    this.map?.setOverlayOpen(false);
    this.syncDock();
    this.updateEscape();
  }

  // Escape closes Home first, then leaves an open group.
  private updateEscape(): void {
    const wanted = !!this.dashboard?.isOpen || !!this.pages?.isOpen || (this.map?.region ?? null) !== null;
    // (the color picker lives inside the dashboard, so it is covered by isOpen)
    if (wanted && !this.escapeHandler) {
      this.escapeHandler = this.scope?.register([], 'Escape', () => {
        if (this.dashboard?.pickerOpen) this.dashboard.cancelPicker();
        else if (this.dashboard?.isOpen) this.closeDashboard();
        else if (this.pages?.isOpen) this.closePages();
        else this.map?.focusRegion(null);
        return false;
      }) ?? null;
    } else if (!wanted && this.escapeHandler) {
      this.scope?.unregister(this.escapeHandler);
      this.escapeHandler = null;
    }
  }

  private bodies = new Map<string, NoteBody>();
  private closed = false;
  private bodyRead = 0;
  refresh(): void {
    if (!this.host) return;
    // Draw now from the index, then again once template notes are read for their bullet ideas.
    const read = ++this.bodyRead;
    void readTemplateBodies(this.app, this.plugin.settings).then(bodies => {
      if (read !== this.bodyRead || this.closed || !this.host) return;
      const changed = bodies.size !== this.bodies.size || [...bodies].some(([path, body]) => this.bodies.get(path)?.mtime !== body.mtime || this.bodies.get(path)?.text !== body.text);
      this.bodies = bodies;
      if (changed) this.draw();
    }).catch(error => console.error('Second Brain: could not read notes for ideas', error));
    this.draw();
  }

  private draw(): void {
    if (!this.host || this.closed) return;
    const graph = buildVaultGraph(this.app, this.plugin.settings, this.bodies);
    if (!graph.nodes.length) {
      this.closeMap();
      this.showMessage(graph.total
        ? 'No notes to show with the current settings. Check "Show unlinked notes" and "Excluded folders".'
        : 'No notes yet. Create a note and it will appear here.');
      return;
    }
    this.message?.remove();
    this.message = null;
    this.graph = graph;
    if (this.map) {
      this.map.update(graph);
      this.dashboard?.update(graph);
      this.pages?.update(graph);
      return;
    }
    this.map = createBlackHole(this.host, graph, {
      readingPanel: true,
      features: pickFeatures(this.plugin.settings.disabledFeatures, null, this.plugin.settings.theme),
      label: 'Map of your notes. Drag to rotate, scroll to zoom, select a star to read its note. Ctrl-click opens it in a tab.',
      onSelect: (node, {index, event}) => {
        // Ctrl/Cmd-click opens the note in Obsidian; a plain click reads it in the Pages panel.
        if (node && event && Keymap.isModEvent(event)) { this.openNote(node, event); return; }
        if (index !== null) this.openPages(index);
      },
      onFps: fps => this.header?.setFps(fps),
      onMotionChange: on => this.dock?.setMotion(on),
      onRegionChange: name => this.onRegionChange(name),
      // The black hole itself is a Home button too, as in the web version.
      onCoreClick: () => this.toggleDashboard(),
    });
    this.toolbar?.show();
    this.dock?.el.show();
    if (!this.greeted) {
      this.greeted = true;
      const settings = this.plugin.settings;
      const reduced = this.contentEl.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.header?.greet(graph, settings.ownerName, settings.lastVisit, reduced);
      settings.lastVisit = Date.now();
      void this.plugin.saveData(settings);
    }
  }

  private openNote(node: MapNode | null, event: PointerEvent | null): void {
    if (!node) return;
    const file = this.app.vault.getFileByPath(node.path);
    if (!file) return;
    // Ctrl/Cmd-click opens a new tab, like links in notes.
    void this.app.workspace.getLeaf(event ? Keymap.isModEvent(event) : false).openFile(file);
  }

  private showMessage(text: string): void {
    this.message?.remove();
    this.message = this.contentEl.createDiv({cls: 'sbbh-message', text});
  }

  // Features are chosen when the map starts, so changing them rebuilds the map (the camera starts over).
  restartMap(): void {
    if (!this.map || !this.host) return;
    this.map.destroy();
    this.map = null;
    this.draw();
  }

  private closeMap(): void {
    this.dashboard?.close();
    this.pages?.close();
    this.header?.destroy();
    this.dock?.el.hide();
    this.map?.destroy();
    this.map = null;
    this.toolbar?.hide();
    this.onRegionChange(null);
  }
}
