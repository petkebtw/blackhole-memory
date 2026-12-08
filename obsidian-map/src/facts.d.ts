export interface RelatedFact { link: string; similar: number; index: number }
export interface NoteFacts {
  type: string; session: string; cwd: string; project: string; started: number; ended: number; prompts: number; toolCalls: number;
  topics: string[]; summary: string; did: string[]; how: string[]; decisions: string[]; problems: string[]; open: string[];
  files: string[]; terms: string[]; related: RelatedFact[];
}
export function parseFrontMatter(front: string): Record<string, unknown>;
export function noteFacts(front?: Record<string, unknown>, body?: string): NoteFacts;
export function linkFacts<T extends {path: string; title: string; facts?: NoteFacts}>(nodes: T[]): T[];
