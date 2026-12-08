// Capture the 3D map: screenshots plus a frame sequence for a video. Headless Chrome over CDP, no dependencies (Node 22+).
// Software GL is about 0.1 fps; set CHROME_GL='--use-gl=egl --ignore-gpu-blocklist' on a machine with a GPU.
// usage: node capture-map.mjs <chrome-binary> <map.html> <out-dir>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
const [chrome, file, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const frames = `${out}/map-frames`; rmSync(frames, { recursive: true, force: true }); mkdirSync(frames);
const port = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(chrome, ['--headless', '--no-sandbox', ...(process.env.CHROME_GL || '--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist').split(' '),
  `--remote-debugging-port=${port}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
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
await send('Page.navigate', { url: 'file://' + file }); await sleep(2500);
// hide the page's own title block so the media carries no stray branding
await js(`(()=>{const s=document.createElement('style');s.textContent='#brand-block{display:none!important}';document.head.append(s)})()`);

let n = 0, rec = false, stop = false;
const t0 = Date.now();
const recorder = (async () => { while (!stop) { if (rec) { const d = await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }); writeFileSync(`${frames}/f${String(n++).padStart(5, '0')}.jpg`, Buffer.from(d.data, 'base64')); } else await sleep(50); } })();
const click = sel => js(`document.querySelector(${JSON.stringify(sel)})?.click()`);
const wheel = async (dy, steps) => { for (let i = 0; i < steps; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: dy }); await sleep(120); } };

if (process.env.FLY) {   // flythrough: one real render per camera step (software GL is too slow to screen-record)
  const steps = +process.env.FLY;
  await sleep(4000);
  for (let k = 0; k < steps; k++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -90 });
    const d = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
    writeFileSync(`${frames}/f${String(k).padStart(5, '0')}.jpg`, Buffer.from(d.data, 'base64'));
  }
  console.log('flythrough frames', steps); stop = true; await recorder; ws.close(); proc.kill(); process.exit(0);
}
await sleep(3000);
rec = true; const tStart = Date.now();
await sleep(4500); rec = false; await sleep(100); await shot(`${out}/map-overview.png`); rec = true;
await wheel(-120, 14); await sleep(1500); rec = false; await sleep(100); await shot(`${out}/map-zoom.png`); rec = true;
await wheel(120, 14); await sleep(1000);
await click('#home-nav, .home-btn, [data-home]'); await sleep(2500); rec = false; await sleep(100); await shot(`${out}/map-home.png`); rec = true; await sleep(1500);
rec = false; stop = true; await recorder;
const secs = (Date.now() - tStart) / 1000;
console.log(JSON.stringify({ frames: n, seconds: secs, fps: +(n / secs).toFixed(2) }));
ws.close(); proc.kill();
