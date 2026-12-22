// node render.mjs --stills 1,5,9 | --sheet 0,12,0.5 [--cols 4] | [--fps 60 --samples 48 --from 0 --to 48.5 --name film.mp4 --workers 2]
import http from 'node:http'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'; import { dirname, join, extname } from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)); const { chromium } = await import(pathToFileURL(join(here, '../../tabs-code-oss/node_modules/playwright/index.mjs')).href);
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
const fps = +arg('fps', 60), N = +arg('samples', 48), workers = +arg('workers', 2), out = join(here, 'out'); mkdirSync(out, { recursive: true });
let sink = null; const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2', '.wav': 'audio/wav' };
const srv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); if (q.method === 'POST') { const b = []; q.on('data', (d) => b.push(d)); q.on('end', async () => { await sink(+u.searchParams.get('f'), Buffer.concat(b)); r.end('ok'); }); return; } try { const p = join(here, decodeURIComponent(u.pathname)); if (!p.startsWith(here)) throw 0; const d = readFileSync(p); r.writeHead(200, { 'content-type': T[extname(p)] || 'application/octet-stream' }); r.end(d); } catch { r.writeHead(404); r.end(); } });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--force-color-profile=srgb', '--disable-gpu-watchdog'] });
const open = async () => { const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', (e) => { console.error('page error:', e.message); process.exit(1); }); p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.error('console:', m.text().slice(0, 600)); }); await p.goto(base + '/index.html?render' + (arg('hook') ? '&hook=' + arg('hook') : '')); await p.waitForFunction('window.READY===true', null, { timeout: 20000 }); return p; };
const loop = (p, list) => p.evaluate(async ({ list, N, fps }) => { const buf = new Uint8Array(1920 * 1080 * 4); for (const [f, t] of list) { F.render(t, N, 0.5, fps); F.readPixels(buf); await fetch('/f?f=' + f, { method: 'POST', body: buf }); } }, { list, N, fps });
const ff = (a) => { const p = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: ['pipe', 'inherit', 'inherit'] }); p.done = new Promise((r) => p.on('close', r)); return p; }; const RAW = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '1920x1080'];
const write = (s, b) => (s.write(b) ? null : new Promise((r) => s.once('drain', r)));
if (arg('stills') || arg('sheet')) {
  let ts; if (arg('stills')) ts = arg('stills').split(',').map(Number); else { const [a, b, s] = arg('sheet').split(',').map(Number); ts = []; for (let t = a; t <= b + 1e-6; t += s) ts.push(+t.toFixed(3)); }
  const cols = +arg('cols', arg('sheet') ? 4 : 1), rows = Math.ceil(ts.length / cols), file = join(out, arg('name', 'sheet.jpg'));
  const p = await open(), e = ff([...RAW, '-r', '1', '-i', '-', '-vf', `vflip,scale=${cols === 1 ? 1600 : Math.round(2400 / cols)}:-2:flags=area,tile=${cols}x${rows}:padding=4`, '-frames:v', '1', '-q:v', '2', file]); sink = (f, b) => write(e.stdin, b); await loop(p, ts.map((t, i) => [i, t])); e.stdin.end(); await e.done; console.log(file, ts.join(' '));
} else {
  const from = +arg('from', 0), pages = []; for (let i = 0; i < workers; i++) pages.push(await open()); const to = +arg('to', await pages[0].evaluate('F.DURATION')), n = Math.round((to - from) * fps), file = join(out, arg('name', 'film-silent.mp4'));
  const e = ff([...RAW, '-r', String(fps), '-i', '-', '-vf', 'vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', arg('crf', '13'), '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', file]);
  let next = 0; const wait = new Map(), t0 = Date.now(); let chain = Promise.resolve();
  sink = (f, b) => new Promise((res) => { wait.set(f, [b, res]); chain = chain.then(async () => { while (wait.has(next)) { const [bb, r] = wait.get(next); wait.delete(next); await write(e.stdin, bb); r(); next++; if (next % 120 === 0) console.log(`${next}/${n}  ${((Date.now() - t0) / 1000).toFixed(0)}s`); } }); });
  await Promise.all(pages.map((p, k) => loop(p, Array.from({ length: Math.ceil((n - k) / workers) }, (_, i) => [k + i * workers, from + (k + i * workers) / fps])))); await chain; e.stdin.end(); await e.done; console.log('wrote', file, ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
await browser.close(); srv.close();
