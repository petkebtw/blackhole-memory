// Shared by build.mjs and import-markdown.mjs: graph object in, single-file HTML out.
import { readFileSync } from 'node:fs';
import esbuild from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(`${root}/src/${f}`, 'utf8');

export function assemble(graph) {
  for (const key of ['nodes', 'edges', 'regions']) {
    if (!graph[key]) throw new Error(`graph is missing "${key}"`);
  }
  const owner = String(graph.owner ?? 'Second Brain')
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const data = JSON.stringify({ nodes: graph.nodes, edges: graph.edges, regions: graph.regions })
    .replace(/</g, '\\u003c');
  return read('prototype.html')
    .replace('@@CORE_CSS@@', () => read('blackhole.css'))
    .replace('@@SCRIPT@@', () => inlineModules())
    .replace('@@GRAPH@@', () => data)
    .replace('@@OWNER@@', () => owner);
}

// Bundles src/app.mjs (the map, its features and the page around it) into one classic script with esbuild,
// so feature modules can import freely without their names colliding.
function inlineModules() {
  const result = esbuild.buildSync({
    entryPoints: [`${root}/src/app.mjs`], bundle: true, format: 'iife', target: 'es2022', write: false,
    legalComments: 'none', logLevel: 'silent',
  });
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
}
