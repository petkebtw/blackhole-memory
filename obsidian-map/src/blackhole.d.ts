// Types for blackhole.js (used by the Obsidian plugin's TypeScript).
import type { NoteFacts } from './facts.js';
import type { Edge, Region } from './graph.js';

export interface MapNode {
  title: string; region: string; path: string; degree: number; ideas?: string[];
  category?: string; url?: string; status?: string; updated?: string; modified?: number; html?: string; position?: number[];
  facts?: NoteFacts;
}
export interface MapGraph { nodes: MapNode[]; edges: Edge[]; regions: Record<string, Region>; }
export interface SelectInfo { index: number | null; idea: {page: number; k: number; title: string} | null; event: PointerEvent | null; }
export interface BlackHoleOptions {
  onSelect?: (node: MapNode | null, info: SelectInfo) => void;
  readingPanel?: boolean;
  onRegionChange?: (name: string | null, source: 'hub' | 'select' | 'api' | 'update') => void;
  onCoreClick?: () => void;
  onFps?: (fps: number) => void;
  onMotionChange?: (enabled: boolean) => void;
  label?: string;
  // Optional add-ons from src/features/ (see src/features/README.md).
  features?: MapFeature[];
}
export interface MapFeature {
  id: string;
  name: string;
  group: string;
  description: string;
  // Gets the feature API; returns hooks. Typed loosely: features are plain JS.
  setup(api: unknown): Record<string, unknown> | void;
}
export interface BlackHole {
  update(graph: MapGraph): void;
  resize(): void;
  destroy(): void;
  resetCamera(): void;
  readonly features: string[];
  select(index: number | null): void;
  focusRegion(name: string | null): void;
  zoomBy(factor: number): void;
  flyHome(): void;
  setFilter(indices: number[] | null): void;
  readonly filtered: number;
  setOverlayOpen(open: boolean): void;
  setMotion(enabled: boolean): void;
  hubButton(name: string): HTMLButtonElement | undefined;
  readonly region: string | null;
  readonly selected: number | null;
  readonly motion: boolean;
  readonly moving: boolean;
}
export function createBlackHole(container: HTMLElement, graph: MapGraph, options?: BlackHoleOptions): BlackHole;
export function supportsWebGL2(doc: Document): boolean;
