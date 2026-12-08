// Capture README media from a running viewer. Drives headless Chrome over CDP, no dependencies (Node 22+).
// usage: node capture.mjs <chrome-binary> <viewer-url> <out-dir>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
const [chrome, url, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const frames = `${out}/frames`; rmSync(frames, { recursive: true, force: true }); mkdirSync(frames);
const port = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(chrome, ['--headless', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {} await sleep(200); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const wait = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m.result); wait.delete(m.id); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = expr => send('Runtime.evaluate', { expression: expr, awaitPromise: true });
const shot = async f => writeFileSync(f, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url }); await sleep(1500);

let n = 0, rec = false, stop = false;
const recorder = (async () => { while (!stop) { if (rec) { const d = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); writeFileSync(`${frames}/f${String(n++).padStart(5, '0')}.jpg`, Buffer.from(d.data, 'base64')); } await sleep(90); } })();
const click = sel => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
const type = async (sel, text) => { for (let i = 1; i <= text.length; i++) { await js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.value=${JSON.stringify(text)}.slice(0,${i});e.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(110); } };

rec = true;
await sleep(900);
await type('input', 'redis cache'); await sleep(1100);
await js(`document.querySelector('.card, .note, #list > *')?.click()`); await sleep(1600);
await shot(`${out}/viewer-notes.png`);
await js(`(()=>{const e=document.querySelector('input');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(500);
await click('[data-v=board]'); await sleep(1500); await shot(`${out}/viewer-board.png`); await sleep(700);
await click('[data-v=graph]'); await sleep(2500); await shot(`${out}/viewer-graph.png`); await sleep(1200);
rec = false; stop = true; await recorder;
console.log('frames', n);
ws.close(); proc.kill();
