// Copies the built plugin into an Obsidian vault so it runs without the community-plugin review.
// Usage: npm run install:local -- <vault-folder>   (or set OBSIDIAN_VAULT)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const vault = resolve(process.argv[2] || process.env.OBSIDIAN_VAULT || '');
if (!process.argv[2] && !process.env.OBSIDIAN_VAULT) {
  console.error('Give the vault folder: npm run install:local -- /path/to/vault');
  process.exit(1);
}
if (!existsSync(join(vault, '.obsidian'))) {
  console.error(`${vault} has no .obsidian folder. Open it once in Obsidian first.`);
  process.exit(1);
}
for (const f of ['main.js', 'styles.css']) {
  if (!existsSync(f)) { console.error(`${f} missing. Run: npm run build:plugin`); process.exit(1); }
}
const id = JSON.parse(readFileSync('manifest.json', 'utf8')).id;
const dir = join(vault, '.obsidian', 'plugins', id);
mkdirSync(dir, { recursive: true });
for (const f of ['main.js', 'styles.css', 'manifest.json']) copyFileSync(f, join(dir, f));

// Turn it on (community plugins must already be allowed in this vault).
const listFile = join(vault, '.obsidian', 'community-plugins.json');
const list = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : [];
if (!list.includes(id)) writeFileSync(listFile, JSON.stringify([...list, id], null, 2));
console.log(`Installed ${id} -> ${dir}\nRestart Obsidian or reload plugins to load it.`);
