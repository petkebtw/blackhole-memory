import type { App } from 'obsidian';

// Agents write <image>.annotations.json next to a screenshot (plugin/mcp/server.py, annotate_shot).
export interface AnnItem {
  id: string;
  agent: string;
  ts: number;
  type: 'box' | 'arrow' | 'text' | 'pin';
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
  color?: string;
}

export const SIDECAR = '.annotations.json';
export const sidecarOf = (image: string): string => image + SIDECAR;

// Paths this plugin just wrote itself (a delete button), so they do not raise "Agent annotated" notices.
export const selfWrites = new Map<string, number>();

const PALETTE = ['#a78bfa', '#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#fb923c'];
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined);

function parseItems(raw: unknown): AnnItem[] {
  const list = (raw as {items?: unknown} | null)?.items;
  if (!Array.isArray(list)) return [];
  const out: AnnItem[] = [];
  for (const entry of list as Record<string, unknown>[]) {
    const type = entry.type;
    const x = num(entry.x);
    const y = num(entry.y);
    if ((type !== 'box' && type !== 'arrow' && type !== 'text' && type !== 'pin') || x === undefined || y === undefined) continue;
    out.push({
      id: typeof entry.id === 'string' ? entry.id : '', agent: (typeof entry.agent === 'string' ? entry.agent : 'agent').slice(0, 40), ts: Number(entry.ts) || 0, type, x, y,
      w: num(entry.w), h: num(entry.h), x2: num(entry.x2), y2: num(entry.y2),
      text: typeof entry.text === 'string' ? entry.text : undefined,
      color: typeof entry.color === 'string' && /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/.test(entry.color) ? entry.color : undefined,
    });
  }
  return out;
}

export async function readSidecar(app: App, image: string): Promise<AnnItem[]> {
  const path = sidecarOf(image);
  try {
    if (!(await app.vault.adapter.exists(path))) return [];
    return parseItems(JSON.parse(await app.vault.adapter.read(path)));
  } catch {
    return [];
  }
}

// Rewrites the sidecar without one item; keeps unknown fields (note, image).
export async function removeItem(app: App, image: string, id: string): Promise<AnnItem[]> {
  const path = sidecarOf(image);
  const data = JSON.parse(await app.vault.adapter.read(path)) as {items?: {id?: string}[]};
  data.items = (data.items ?? []).filter(item => item.id !== id);
  selfWrites.set(path, Date.now());
  await app.vault.adapter.write(path, JSON.stringify(data, null, 1));
  return parseItems(data);
}

const colorOf = (item: AnnItem): string => {
  if (item.color) return item.color;
  let h = 0;
  for (const ch of item.agent) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length] ?? '#a78bfa';
};

// An image with an SVG layer on top and an "Annotations (N)" toggle. The SVG is drawn in screen pixels, so
// strokes, arrowheads and labels keep their shape when the image is scaled.
export class ShotOverlay {
  items: AnnItem[] = [];
  private hidden = false;
  private readonly svg: SVGSVGElement;
  private readonly toggle: HTMLButtonElement;
  private readonly observer: ResizeObserver;
  private listEl: HTMLElement | null = null;
  private onDelete: ((id: string) => void) | null = null;

  constructor(readonly wrap: HTMLElement, private readonly img: HTMLImageElement, readonly image: string) {
    wrap.addClass('sbbh-shot-wrap');
    this.svg = wrap.createSvg('svg', {cls: 'sbbh-ann-svg'});
    this.toggle = wrap.createEl('button', {cls: 'sbbh-ann-toggle', attr: {type: 'button', 'aria-label': 'Show or hide agent annotations'}});
    this.toggle.hide();
    this.toggle.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      this.hidden = !this.hidden;
      this.draw();
    });
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(img);
    img.addEventListener('load', () => this.draw());
  }

  // Annotation list under the image (lightbox), with a delete button per item.
  attachList(el: HTMLElement, onDelete: (id: string) => void): void {
    this.listEl = el;
    this.onDelete = onDelete;
    this.renderList();
  }

  setItems(items: AnnItem[]): void {
    this.items = items;
    this.draw();
    this.renderList();
  }

  destroy(): void {
    this.observer.disconnect();
  }

  private renderList(): void {
    const el = this.listEl;
    if (!el) return;
    el.empty();
    for (const item of this.items) {
      const row = el.createDiv({cls: 'sbbh-ann-item'});
      row.createSpan({cls: 'sbbh-ann-item-agent', text: item.agent});
      row.createSpan({cls: 'sbbh-ann-item-text', text: item.text || item.type});
      const del = row.createEl('button', {text: '×', attr: {type: 'button', 'aria-label': 'Delete annotation'}});
      del.addEventListener('click', event => { event.stopPropagation(); this.onDelete?.(item.id); });
    }
  }

  private draw(): void {
    const items = this.items;
    this.toggle.toggle(items.length > 0);
    this.toggle.setText(`Annotations (${items.length})`);
    this.toggle.toggleClass('is-off', this.hidden);
    this.svg.toggleClass('is-hidden', this.hidden);
    this.svg.empty();
    const w = this.img.clientWidth;
    const h = this.img.clientHeight;
    if (this.hidden || !items.length || !w || !h) return;
    this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    let pins = 0;
    for (const item of items) {
      const color = colorOf(item);
      const x = item.x * w;
      const y = item.y * h;
      let lx = x;
      let ly = y - 5;
      if (item.type === 'box') {
        const bw = Math.min((item.w ?? 0.1) * w, w - x);
        const bh = Math.min((item.h ?? 0.1) * h, h - y);
        this.svg.createSvg('rect', {attr: {x, y, width: bw, height: bh, rx: 3, fill: color, 'fill-opacity': 0.12, stroke: color, 'stroke-width': 2}});
      } else if (item.type === 'arrow') {
        const x2 = (item.x2 ?? item.x) * w;
        const y2 = (item.y2 ?? item.y) * h;
        const angle = Math.atan2(y2 - y, x2 - x);
        const head = 10;
        const p = (a: number) => `${x2 - head * Math.cos(angle + a)},${y2 - head * Math.sin(angle + a)}`;
        this.svg.createSvg('line', {attr: {x1: x, y1: y, x2, y2, stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round'}});
        this.svg.createSvg('polygon', {attr: {points: `${x2},${y2} ${p(-0.45)} ${p(0.45)}`, fill: color}});
      } else if (item.type === 'pin') {
        pins++;
        this.svg.createSvg('circle', {attr: {cx: x, cy: y, r: 9, fill: color, stroke: '#fff', 'stroke-width': 1.5}});
        this.svg.createSvg('text', {cls: 'sbbh-ann-pin', attr: {x, y: y + 4, 'text-anchor': 'middle', fill: '#111', 'font-size': 11, 'font-weight': 700}}).setText(String(pins));
        lx = x + 13;
        ly = y + 4;
      }
      const label = item.type === 'pin' && !item.text ? '' : `${item.agent}${item.text ? ': ' + item.text : ''}`;
      if (label) {
        const text = this.svg.createSvg('text', {cls: 'sbbh-ann-label', attr: {x: Math.min(lx, Math.max(0, w - 8)), y: Math.max(12, ly), fill: color}});
        text.setText(label.length > 60 ? label.slice(0, 59) + '…' : label);
      }
    }
  }
}
