import { Notice, Plugin, TFile } from 'obsidian';
import { AgentActivity } from './agent-activity';
import { readSidecar, selfWrites, SIDECAR } from './annotations';
import { BlackHoleSettingTab, DEFAULT_OFF_FEATURES, DEFAULT_SETTINGS, LOOK_VERSION, type BlackHoleSettings } from './settings';
import { BlackHoleView, VIEW_TYPE } from './view';

export default class BlackHolePlugin extends Plugin {
  settings: BlackHoleSettings = {...DEFAULT_SETTINGS};
  readonly agentActivity = new AgentActivity(this);
  // annotation ids already announced, per sidecar path
  private readonly announced = new Map<string, Set<string>>();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.registerView(VIEW_TYPE, leaf => new BlackHoleView(leaf, this));
    this.addRibbonIcon('orbit', 'Open black hole map', () => this.openMap());
    this.addCommand({id: 'open-map', name: 'Open black hole map', callback: () => this.openMap()});
    this.addSettingTab(new BlackHoleSettingTab(this.app, this));
    this.agentActivity.start();
    const onSidecar = (file: unknown) => { if (file instanceof TFile && file.path.endsWith(SIDECAR)) void this.annotationsChanged(file.path); };
    this.registerEvent(this.app.vault.on('modify', onSidecar));
    this.registerEvent(this.app.vault.on('create', onSidecar));
  }

  // A sidecar of agent annotations changed: tell the user once per new annotation, and refresh open maps.
  private async annotationsChanged(path: string): Promise<void> {
    const image = path.slice(0, -SIDECAR.length);
    const items = await readSidecar(this.app, image);
    const known = this.announced.get(path);
    const fresh = items.filter(item => !known?.has(item.id));
    this.announced.set(path, new Set(items.map(item => item.id)));
    this.forEachView(view => view.onSidecar(path));
    const mine = Date.now() - (selfWrites.get(path) ?? 0) < 3000;
    if (fresh.length && !mine) new Notice(`Agent annotated ${image.split('/').pop() ?? image}`);
  }

  async openMap(): Promise<void> {
    const {workspace} = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({type: VIEW_TYPE, active: true});
    }
    await workspace.revealLeaf(leaf);
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<BlackHoleSettings> | null;
    this.settings = {...DEFAULT_SETTINGS, ...saved};
    if (saved && (saved.lookVersion ?? 0) < LOOK_VERSION) {
      // one-time move to the new default look (older saved settings had every effect on)
      this.settings.disabledFeatures = [...DEFAULT_OFF_FEATURES];
      this.settings.lookVersion = LOOK_VERSION;
      await this.saveData(this.settings);
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.forEachView(view => view.scheduleRefresh());
  }

  async setFeature(id: string, on: boolean): Promise<void> {
    const off = new Set(this.settings.disabledFeatures);
    if (on) off.delete(id); else off.add(id);
    this.settings.disabledFeatures = [...off];
    await this.saveData(this.settings);
    this.forEachView(view => view.restartMap());
  }

  async setTheme(id: string): Promise<void> {
    this.settings.theme = id;
    await this.saveData(this.settings);
    this.forEachView(view => view.restartMap());
  }

  resetCamera(): void {
    this.forEachView(view => view.resetCamera());
  }

  private forEachView(fn: (view: BlackHoleView) => void): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof BlackHoleView) fn(leaf.view);
    }
  }
}
