import type { MapFeature } from '../blackhole.js';
export const FEATURES: MapFeature[];
export function pickFeatures(disabled?: string[], only?: string[] | null, theme?: string): MapFeature[];
export const THEMES: Record<string, {name: string; desc?: string}>;
export const THEME_IDS: string[];
