// Smooth, deterministic capture of the 3D map. Software GL renders ~1 frame per few seconds, so instead of screen-recording
// we pause the page clock, advance it a fixed step, render one real frame, repeat. Playback is smooth at STEP ms per frame.
// usage: node capture-smooth.mjs <chrome-binary> <map.html> <out-dir> <scenario.json>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
const [chrome, file, out, scenarioFile] = process.argv.slice(2);
const W = +process.env.W || 960, H = +process.env.H || 600, STEP = +process.env.STEP || 100;
const scenario = JSON.parse(readFileSync(scenarioFile, 'utf8'));   // [{frames, cmd?}, ...]
mkdirSync(out, { recursive: true });
const frames = `${out}/frames`; rmSync(frames, { recursive: true, force: true }); mkdirSync(frames);
const port = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(chrome, ['--headless', '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  `--remote-debugging-port=${port}`, `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {} await sleep(200); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const wait = new Map(), events = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m.result); wait.delete(m.id); } else if (m.method && events.has(m.method)) { events.get(m.method)(); events.delete(m.method); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const once = method => new Promise(r => events.set(method, r));
const js = expr => send('Runtime.evaluate', { expression: expr, awaitPromise: true });
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'file://' + file }); await sleep(3000);
await js(`(()=>{const s=document.createElement('style');s.textContent='#brand-block{display:none!important}';document.head.append(s)})()`);
await send('Emulation.setVirtualTimePolicy', { policy: 'pause' });

const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function run(cmd) {
  if (!cmd) return;
  if (cmd.js) await js(cmd.js);
  if (cmd.wheel) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cmd.x ?? W / 2, y: cmd.y ?? H / 2, deltaX: 0, deltaY: cmd.wheel });
  if (cmd.down) await mouse('mousePressed', cmd.down[0], cmd.down[1]);
  if (cmd.move) await mouse('mouseMoved', cmd.move[0], cmd.move[1]);
  if (cmd.up) await mouse('mouseReleased', cmd.up[0], cmd.up[1]);
}
let n = 0; const t0 = Date.now();
for (const seg of scenario) {
  for (let f = 0; f < seg.frames; f++) {
    const cmd = seg.each ? (typeof seg.each === 'string' ? Object.fromEntries(Object.entries(JSON.parse(seg.each)).map(([k, v]) => [k, Array.isArray(v) ? v.map((x, i) => x + (seg.delta?.[k]?.[i] ?? 0) * f) : v + (seg.delta?.[k] ?? 0) * f])) : null) : (f === 0 ? seg.cmd : null);
    await run(cmd);
    const expired = once('Emulation.virtualTimeBudgetExpired');
    await send('Emulation.setVirtualTimePolicy', { policy: 'advance', budget: STEP });
    await Promise.race([expired, sleep(60000)]);   // a stuck budget must not hang the run
    const d = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    writeFileSync(`${frames}/f${String(n++).padStart(5, '0')}.jpg`, Buffer.from(d.data, 'base64'));
    if (seg.shot && f === seg.frames - 1) writeFileSync(`${out}/${seg.shot}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }
}
console.log(JSON.stringify({ frames: n, seconds: +((Date.now() - t0) / 1000).toFixed(1) }));
ws.close(); proc.kill();
