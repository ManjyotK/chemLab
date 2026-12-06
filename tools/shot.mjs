#!/usr/bin/env node
// Headless Chrome driver for visual verification. Talks CDP over --remote-debugging-pipe
// (no network sockets). Usage:
//   node tools/shot.mjs --q "scene=storm&frames=600" --out shots/storm.png [--size 1600x1000]
//                       [--wait 30000] [--eval "js expr run after ready"] [--shots 3 --every 1000]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const [vw, vh] = (args.size || '1600x1000').split('x').map(Number);
const out = resolve(root, args.out || 'shots/shot.png');
const waitMs = Number(args.wait || 30000);
const shots = Number(args.shots || 1);
const every = Number(args.every || 1000);
const url = pathToFileURL(join(root, 'index.html')).href + '?shot&' + (args.q || '');

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'chemlab-shot-'));
const proc = spawn(
  chrome,
  [
    '--headless=new',
    '--remote-debugging-pipe',
    '--enable-unsafe-webgpu',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--window-size=${vw},${vh}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] },
);
let stderr = '';
proc.stderr.on('data', (d) => (stderr += d));
const toChrome = proc.stdio[3];
const fromChrome = proc.stdio[4];

let nextId = 1;
const pending = new Map();
const listeners = [];
let buf = Buffer.alloc(0);
fromChrome.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  let idx;
  while ((idx = buf.indexOf(0)) >= 0) {
    const msg = JSON.parse(buf.subarray(0, idx).toString('utf8'));
    buf = buf.subarray(idx + 1);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    } else listeners.forEach((l) => l(msg));
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  toChrome.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function finish(code) {
  try { proc.kill('SIGKILL'); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
setTimeout(() => { console.error('TIMEOUT'); finish(2); }, waitMs + 20000 + shots * every);

try {
  const { targetInfos } = await send('Target.getTargets');
  const page = targetInfos.find((t) => t.type === 'page');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      console.log(`[${m.params.type}] ${text}`);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      console.log(`[exception] ${d.exception?.description || d.text}`);
    } else if (m.method === 'Log.entryAdded') {
      console.log(`[log:${m.params.entry.level}] ${m.params.entry.text}`);
    }
  });
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: Number(args.dpr || 1), mobile: false }, sessionId);
  await send('Page.navigate', { url }, sessionId);
  const t0 = Date.now();
  let ready = false;
  while (Date.now() - t0 < waitMs) {
    const r = await send('Runtime.evaluate', { expression: 'window.__shotReady === true', returnByValue: true }, sessionId);
    if (r.result.value) { ready = true; break; }
    const f = await send('Runtime.evaluate', { expression: 'window.__shotFail || ""', returnByValue: true }, sessionId);
    if (f.result.value) { console.log('PAGE FAILED: ' + f.result.value); break; }
    await sleep(200);
  }
  if (!ready) console.log('WARNING: page never signalled ready');
  if (args.evalFile) args.eval = (await import('node:fs')).readFileSync(resolve(root, args.evalFile), 'utf8');
  if (args.eval) {
    const r = await send('Runtime.evaluate', { expression: args.eval, awaitPromise: true, returnByValue: true }, sessionId);
    console.log('eval ->', JSON.stringify(r.result.value ?? r.result.description));
  }
  mkdirSync(dirname(out), { recursive: true });
  for (let i = 0; i < shots; i++) {
    if (i > 0) await sleep(every);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const file = shots > 1 ? out.replace(/\.png$/, `-${i}.png`) : out;
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log('saved', file);
  }
  if (args.stats) {
    const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__chemlab?.debugStats?.() ?? null)', returnByValue: true }, sessionId);
    console.log('stats ->', r.result.value);
  }
  finish(ready ? 0 : 1);
} catch (e) {
  console.error(e);
  if (stderr) console.error(stderr.slice(-2000));
  finish(1);
}
