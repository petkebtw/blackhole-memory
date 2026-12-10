import { getAllTags, type App, type TFile } from 'obsidian';

export interface NoteTag {
  tag: string;
  // derived from type, folder or Topics links, not written in the note
  auto: boolean;
}

const MAX_TAGS = 8;

const slug = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// Real tags (inline and front matter) first, then derived ones: note type, project or folder, linked Topics.
export function tagsDetailed(app: App, file: TFile): NoteTag[] {
  const out: NoteTag[] = [];
  const seen = new Set<string>();
  const add = (raw: string, auto: boolean) => {
    const name = auto ? slug(raw) : raw.replace(/^#/, '').toLowerCase();
    if (!name || out.length >= MAX_TAGS || seen.has(name)) return;
    seen.add(name);
    out.push({tag: '#' + name, auto});
  };
  const cache = app.metadataCache.getFileCache(file);
  if (cache) for (const tag of getAllTags(cache) ?? []) add(tag, false);
  const fm: Record<string, unknown> | undefined = cache?.frontmatter;
  const fmTags = fm?.tags ?? fm?.tag;
  for (const tag of Array.isArray(fmTags) ? fmTags : typeof fmTags === 'string' ? fmTags.split(/[,\s]+/) : []) {
    if (typeof tag === 'string') add(tag, false);
  }
  const type = asText(fm?.type) || (file.basename.startsWith('Record - ') ? 'record' : '');
  add(type === 'session' ? 'record' : type, true);
  const top = file.path.includes('/') ? file.path.split('/')[0] ?? '' : '';
  add(asText(fm?.project) || top, true);
  const links = app.metadataCache.resolvedLinks[file.path] ?? {};
  for (const path of Object.keys(links)) {
    if (path === file.path || !/(^|\/)Topics\//.test(path)) continue;
    const name = path.split('/').pop()?.replace(/\.md$/, '') ?? '';
    add(name, true);
  }
  return out;
}

export const tagsFor = (app: App, file: TFile): string[] => tagsDetailed(app, file).map(t => t.tag);
