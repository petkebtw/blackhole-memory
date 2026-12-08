import { App, getAllTags, normalizePath, TFile } from 'obsidian';
import { linkFacts, noteFacts } from '../src/facts.js';
import { buildRegions, clusterNotes, degrees, keepMostConnected, pickIdeas, templateHeadings, type Edge } from '../src/graph.js';
import type { MapGraph } from '../src/blackhole.js';
import type { BlackHoleSettings } from './settings';

export interface VaultGraph extends MapGraph {
  method: string;
  total: number;
}

interface Note {
  file: TFile;
  title: string;
  folder: string;
  tags: string[];
  ideas: string[];
  facts: ReturnType<typeof noteFacts>;
  modified: number;
  kind: string;
}

function mapFiles(app: App, settings: BlackHoleSettings): TFile[] {
  const excluded = settings.excludedFolders.map(folder => normalizePath(folder)).filter(folder => folder && folder !== '/');
  return app.vault.getMarkdownFiles()
    .filter(file => !excluded.some(folder => file.path === folder || file.path.startsWith(folder + '/')))
    .sort((a, b) => a.path.localeCompare(b.path));
}
const sectionHeadings = (app: App, file: TFile) =>
  (app.metadataCache.getFileCache(file)?.headings ?? []).filter(h => h.level === 2 || h.level === 3);

// Notes with template sections ("Summary", "Decisions" on many notes) give their bullets as ideas, which
// needs the note text. Reads just those notes (from Obsidian's cache) so buildVaultGraph can stay synchronous.
export interface NoteBody { text: string; mtime: number }
export async function readTemplateBodies(app: App, settings: BlackHoleSettings): Promise<Map<string, NoteBody>> {
  const files = mapFiles(app, settings);
  const template = templateHeadings(files.map(file => sectionHeadings(app, file).map(h => h.heading)));
  const wanted = files.filter(file => sectionHeadings(app, file).some(h => template.has(h.heading.trim().toLowerCase())));
  const bodies = new Map<string, NoteBody>();
  await Promise.all(wanted.map(async file => {
    const mtime = file.stat.mtime;
    bodies.set(file.path, {text: await app.vault.cachedRead(file), mtime});
  }));
  return bodies;
}

// Builds the map from Obsidian's own index: notes, resolved links, tags and headings. bodies (from
// readTemplateBodies) lets template sections contribute their bullets as ideas.
export function buildVaultGraph(app: App, settings: BlackHoleSettings, bodies: Map<string, NoteBody> = new Map()): VaultGraph {
  const files = mapFiles(app, settings);
  const template = templateHeadings(files.map(file => sectionHeadings(app, file).map(h => h.heading)));
  const bodyOf = (file: TFile): string => {
    const read = bodies.get(file.path);
    return read && read.mtime === file.stat.mtime ? read.text.replace(/^---\n[\s\S]*?\n---\n?/, '') : '';
  };
  const ideasOf = (file: TFile): string[] => {
    const cache = app.metadataCache.getFileCache(file);
    // A body read before the note last changed would be cut at the wrong offsets: ignore it until re-read.
    const read = bodies.get(file.path), body = read && read.mtime === file.stat.mtime ? read.text : '';
    const all = cache?.headings ?? [];
    const items = (cache?.listItems ?? []).filter(item => item.parent < 0);
    const sections = all.flatMap((h, k) => {
      if (h.level !== 2 && h.level !== 3) return [];
      const start = h.position?.end.offset ?? Infinity, end = all.slice(k + 1).find(n => n.level <= 3)?.position?.start.offset ?? Infinity;
      const bullets = body && start !== Infinity ? items.filter(item => item.position.start.offset > start && item.position.start.offset < end)
        .map(item => body.slice(item.position.start.offset, item.position.end.offset).split('\n')[0] ?? '') : [];
      return [{heading: h.heading, bullets}];
    });
    return pickIdeas(sections, template);
  };
  const index = new Map(files.map((file, i) => [file.path, i]));

  const pairs = new Set<string>();
  files.forEach((file, i) => {
    for (const target of Object.keys(app.metadataCache.resolvedLinks[file.path] ?? {})) {
      const j = index.get(target);
      if (j !== undefined && j !== i) pairs.add(`${Math.min(i, j)},${Math.max(i, j)}`);
    }
  });
  let edges = [...pairs].map(pair => pair.split(',').map(Number) as Edge);

  let notes: Note[] = files.map(file => {
    const cache = app.metadataCache.getFileCache(file);
    const title: unknown = cache?.frontmatter?.title;
    const tags = (cache ? getAllTags(cache) ?? [] : []).map(tag => tag.replace(/^#/, '').toLowerCase());
    return {
      file,
      title: typeof title === 'string' && title.trim() ? title.trim() : file.basename,
      folder: file.path.includes('/') ? file.path.split('/')[0] ?? 'Notes' : 'Notes',
      tags: [...new Set(tags)].filter(Boolean),
      ideas: ideasOf(file),
      facts: noteFacts(cache?.frontmatter ?? {}, bodyOf(file)),
      modified: file.stat.mtime,
      kind: String(cache?.frontmatter?.type ?? ''),
    };
  });
  const total = notes.length;

  const pick = (keep: number[], kept: Edge[]) => {
    notes = keep.map(i => notes[i]).filter((note): note is Note => !!note);
    edges = kept;
  };
  if (!settings.showUnlinked) {
    const degree = degrees(notes.length, edges);
    const keep = notes.map((_, i) => i).filter(i => (degree[i] ?? 0) > 0);
    const remap = new Map(keep.map((old, i) => [old, i]));
    pick(keep, edges.map(([a, b]) => [remap.get(a) ?? 0, remap.get(b) ?? 0]));
  }
  const capped = keepMostConnected(notes, edges, Math.max(1, settings.maxNotes));
  pick(capped.keep, capped.edges);
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const degree = degrees(notes.length, edges);
  const {groups, method} = clusterNotes(notes, edges, settings.clusterMode);
  const {regions, regionOf} = buildRegions(groups);
  const nodes = notes.map((note, i) => ({
    title: note.title,
    // brain-sync notes: sessions are records; topic and project notes are hubs drawn as amber cores.
    category: note.kind === 'session' ? 'Record' : note.kind === 'topic' ? 'Topic' : note.kind === 'project' ? 'Project' : 'Note',
    region: regionOf(groups[i] ?? ''),
    path: note.file.path,
    degree: degree[i] ?? 0,
    ideas: note.ideas,
    facts: note.facts,
    modified: Math.round(note.modified),
    updated: new Date(note.modified).toISOString().slice(0, 10),
  }));
  linkFacts(nodes);
  return {nodes, edges, regions, method, total};
}
