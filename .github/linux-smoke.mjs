// Starts the built AppImage under a virtual screen and checks that a library scan, direct play,
// audio track switching and the ffmpeg conversion work. Usage: node linux-smoke.mjs <AppImage>
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const appImage = path.resolve(process.argv[2]);
const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const work = fs.mkdtempSync('/tmp/anyflix-smoke-');
const shots = path.resolve('smoke-shots');
fs.mkdirSync(shots, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

// Test library: an H.264 movie with three audio tracks (AAC eng, AAC fre, AC-3 jpn) and an HEVC movie.
const lib = path.join(work, 'Movies');
const make = (dir, file, args) => { fs.mkdirSync(path.join(lib, dir), { recursive: true }); execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, path.join(lib, dir, file)]); };
const tones = [440, 880, 330].flatMap(f => ['-f', 'lavfi', '-i', `sine=frequency=${f}:sample_rate=48000`]);
make('Multi Audio Test (2020)', 'Multi.Audio.Test.2020.1080p.mkv', ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24', ...tones, '-t', '60',
  '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-c:v', 'libx264', '-b:v', '4M', '-pix_fmt', 'yuv420p',
  '-c:a:0', 'aac', '-c:a:1', 'aac', '-c:a:2', 'ac3', '-ac:a:2', '6', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fre', '-metadata:s:a:2', 'language=jpn']);
make('Hevc Test (2021)', 'Hevc.Test.2021.2160p.x265.mkv', ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000',
  '-t', '40', '-c:v', 'libx265', '-preset', 'ultrafast', '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);

const data = path.join(work, 'data');
fs.mkdirSync(data);
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ folders: [{ path: lib, type: 'auto' }] }));

const app = spawn('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', appImage, '--remote-debugging-port=9333'], {
  env: { ...process.env, ANYFLIX_DATA: data, ANYFLIX_UPDATE_URL: 'http://127.0.0.1:1/none', APPIMAGE_EXTRACT_AND_RUN: '1' },
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', d => { log += d; });
app.stderr.on('data', d => { log += d; });

let fail = 0;
const check = (name, ok, detail = '') => { if (!ok) fail++; console.log(ok ? 'ok  ' : 'FAIL', name, detail); };
try {
  let targets;
  for (let i = 0; i < 120; i++) { try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); if (targets.some(t => t.type === 'page')) break; } catch {} await wait(500); }
  if (!targets?.some(t => t.type === 'page')) throw new Error('AnyFlix did not start');
  check('app started', true, `(sandbox: ${/--no-sandbox/.test(execFileSync('ps', ['-eo', 'args']).toString()) ? 'off, user namespaces blocked' : 'on'})`);
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let n = 0; const pending = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; } };
  const send = (method, params = {}) => new Promise(r => { const id = ++n; pending[id] = r; ws.send(JSON.stringify({ id, method, params })); });
  const ev = async expr => { const m = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? 'EXC ' + m.result.exceptionDetails.exception?.description : m.result?.result?.value; };
  const shot = async name => { const m = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(m.result.data, 'base64')); };

  await wait(3000);
  await ev(`document.querySelector('#smodal').classList.remove('open')`);
  for (let i = 0; i < 60 && (await ev(`items.length`)) < 2; i++) await wait(1000);
  const titles = JSON.parse(await ev(`JSON.stringify(items.map(i => i.title).sort())`));
  check('scan found both movies', JSON.stringify(titles) === JSON.stringify(['Hevc Test', 'Multi Audio Test']), JSON.stringify(titles));
  await shot('1-home');
  const frame = JSON.parse(await ev(`JSON.stringify({ overlay: !!(navigator.windowControlsOverlay && navigator.windowControlsOverlay.visible), pad: getComputedStyle(document.querySelector('nav')).paddingRight })`));
  check('uses the desktop title bar', !frame.overlay && frame.pad !== '150px', JSON.stringify(frame));

  const state = () => ev(`JSON.stringify({ mode: P.mode, audio: P.audio, w: video.videoWidth, t: Math.round(pos()), err: video.error && video.error.code, tracks: P.tracks && P.tracks.length })`);
  await ev(`play(items.find(i => i.title === 'Multi Audio Test').id)`);
  await wait(6000);
  let s = JSON.parse(await state());
  check('H.264 plays directly', s.mode === 'direct' && s.w === 1280 && s.t > 0, JSON.stringify(s));
  check('three audio tracks listed', s.tracks === 3, JSON.stringify(await ev(`JSON.stringify(P.tracks.map((t, i) => trackName(t, i)))`)));
  await ev(`toggleMenu('subs')`); await wait(300); await shot('2-audio-menu');
  await ev(`document.querySelector('#pMenu').classList.remove('open'); selectAudio(1)`); await wait(2500);
  s = JSON.parse(await state());
  check('switch to French stays direct', s.mode === 'direct' && s.audio === 1 && s.w === 1280, JSON.stringify(s));
  await ev(`selectAudio(2)`); await wait(10000);
  s = JSON.parse(await state());
  check('AC-3 track plays through conversion', s.mode === 'transcode' && s.audio === 2 && s.w > 0, JSON.stringify(s));
  await ev(`closePlayer()`); await wait(1500);

  await ev(`play(items.find(i => i.title === 'Hevc Test').id)`);
  await wait(15000);
  s = JSON.parse(await state());
  check('HEVC shows a picture', s.w > 0 && s.t > 0, `${JSON.stringify(s)} (${s.mode === 'direct' ? 'decoded directly' : 'converted by ffmpeg'})`);
  await shot('3-hevc');
  await ev(`closePlayer()`); await wait(1500);
  check('no ffmpeg left running', !execFileSync('ps', ['-eo', 'comm']).toString().split('\n').some(l => l.trim() === 'ffmpeg'));
  ws.close();
} catch (e) {
  fail++;
  console.log('FAIL', e.message);
} finally {
  try { process.kill(-app.pid, 'SIGKILL'); } catch {}
  if (fail) console.log('--- app output ---\n' + log.slice(-4000));
}
console.log(fail ? `${fail} check(s) failed` : 'all checks passed');
process.exit(fail ? 1 : 0);
