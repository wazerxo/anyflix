const { app, BrowserWindow, ipcMain, protocol, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { spawn, execFile } = require('child_process');

const scanner = require('./scanner');
const subtitles = require('./subtitles');
const { makeClient } = require('./tmdb');

// ffmpeg-static points inside app.asar when packaged; the binary lives in app.asar.unpacked.
const FFMPEG = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

// video.audioTracks: lets the player switch between a movie's own audio tracks without converting it.
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } },
]);

// ---------- storage ----------
// The app used to be called MyFlix: move its saved data (API key, history, My List) over once.
const OLD_DATA = path.join(app.getPath('appData'), 'MyFlix');
const NEW_DATA = process.env.ANYFLIX_DATA || path.join(app.getPath('appData'), 'AnyFlix'); // env override is for testing
if (!fs.existsSync(NEW_DATA) && fs.existsSync(OLD_DATA)) {
  try { fs.cpSync(OLD_DATA, NEW_DATA, { recursive: true }); } catch (e) { console.error('Data migration failed', e); }
}
app.setPath('userData', NEW_DATA);
const DATA = app.getPath('userData');
const IMG_DIR = path.join(DATA, 'images');
fs.mkdirSync(IMG_DIR, { recursive: true });

function load(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch { return fallback; }
}
const saveTimers = {};
const pendingWrites = {};
function save(name, obj, now = false) {
  const write = () => {
    delete pendingWrites[name];
    const f = path.join(DATA, name);
    fs.writeFileSync(f + '.tmp', JSON.stringify(obj));
    fs.renameSync(f + '.tmp', f);
  };
  clearTimeout(saveTimers[name]);
  if (now) write();
  else { pendingWrites[name] = write; saveTimers[name] = setTimeout(write, 400); }
}
// Write anything still waiting in a debounce timer (called when AnyFlix quits).
function flushSaves() {
  for (const name of Object.keys(pendingWrites)) {
    clearTimeout(saveTimers[name]);
    try { pendingWrites[name](); } catch (e) { console.error('Save failed', name, e); }
  }
}

// First-run folder: E:\movies on Windows (where this started), the Videos folder elsewhere.
// getPath('videos') throws when the desktop has no Videos folder set up (no xdg-user-dirs), so fall back to ~/Videos.
function videosFolder() {
  try { return app.getPath('videos'); } catch { return path.join(app.getPath('home'), 'Videos'); }
}
const DEFAULT_FOLDER = process.platform === 'win32' ? 'E:\\movies' : videosFolder();
let settings = load('settings.json', { apiKey: '', folders: [{ path: DEFAULT_FOLDER, type: 'auto' }] });
let library = load('library.json', []);
let meta = load('meta.json', {});
let overrides = load('overrides.json', {});
let state = load('state.json', { progress: {}, list: [], watched: {}, subPref: {}, extraSubs: {}, volume: 1 });
for (const k of ['progress', 'watched', 'subPref', 'extraSubs']) state[k] ||= {};

// My List (Letterboxd-style): any movie/show, owned or not.
// state.mylist[key] = { key: 'movie:603' | 'tv:1396' | 'local:<itemId>', title, poster, ..., want, seenAt, addedAt }
if (!state.mylist) {
  state.mylist = {};
  for (const id of state.list || []) { // migrate the old "My List" (library item ids)
    const it = library.find(x => x.id === id);
    if (!it) continue;
    const m = meta[id];
    const key = m?.tmdbId ? `${it.kind === 'series' ? 'tv' : 'movie'}:${m.tmdbId}` : `local:${id}`;
    state.mylist[key] = { ...(m || {}), key, kind: it.kind === 'series' ? 'tv' : 'movie', title: m?.title || it.title, year: m?.year || it.year, want: true, seenAt: null, addedAt: Date.now() };
  }
  delete state.list;
  save('state.json', state);
}

let videos = new Map(); // videoId -> { file, item, sharedFolder }
function indexVideos() {
  videos = new Map();
  for (const it of library) {
    if (it.kind === 'movie') videos.set(it.id, { file: it.file, item: it, sharedFolder: it.sharedFolder });
    else for (const e of it.episodes) videos.set(e.id, { file: e.file, item: it, sharedFolder: true });
  }
}
indexVideos();

function category(it) {
  if (it.folderType === 'anime') return 'anime';
  if (it.folderType === 'movie' || it.folderType === 'series') return it.folderType;
  return meta[it.id]?.isAnime ? 'anime' : it.kind;
}

function publicLibrary() {
  return library.map(it => ({
    ...it,
    category: category(it),
    meta: meta[it.id] && !meta[it.id].notFound ? meta[it.id] : null,
  }));
}

// ---------- window ----------
let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 900, minHeight: 600,
    backgroundColor: '#0b0b0d',
    // Windows draws its own buttons over the page; Linux desktops place them differently (left side, tiling
    // window managers), so there the window keeps the desktop's normal title bar.
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: 40 } } : {}),
    autoHideMenuBar: true,
    title: 'AnyFlix',
    // Linux takes the taskbar/window icon from the window itself (Windows uses the .exe's icon).
    ...(process.platform === 'linux' ? { icon: path.join(__dirname, '..', 'build', 'icon.png') } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));
}

// ---------- media protocol ----------
const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

function serveFile(file, req) {
  let size;
  try { size = fs.statSync(file).size; } catch { return new Response(null, { status: 404 }); } // moved or deleted
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.get('range');
  const m = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1]) { start = +m[1]; end = m[2] ? Math.min(+m[2], size - 1) : size - 1; }
    else { start = Math.max(0, size - +m[2]); end = size - 1; } // "bytes=-500": the last 500 bytes
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
  });
}

// Pick the fastest H.264 encoder this PC has, for files the built-in player can't decode.
let encoderPromise = null; // detected once, shared by every request
function detectEncoder() {
  const tryEnc = args => new Promise(res => execFile(FFMPEG, ['-hide_banner', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.2', ...args, '-f', 'null', '-'], { timeout: 15000 }, err => res(!err)));
  return encoderPromise ||= (async () => {
    if (await tryEnc(['-c:v', 'h264_nvenc'])) return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0'];
    if (await tryEnc(['-c:v', 'h264_qsv'])) return ['-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', '23'];
    return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22'];
  })();
}

let transcodeProc = null;
let transcodeToken = 0;
function stopTranscode() {
  transcodeToken++; // also cancels a request still waiting for encoder detection
  if (transcodeProc) { try { transcodeProc.kill('SIGKILL'); } catch {} transcodeProc = null; }
}

async function serveTranscode(file, start, audio, signal) {
  stopTranscode();
  const token = transcodeToken;
  const encoder = await detectEncoder();
  if (token !== transcodeToken) return new Response(null, { status: 409 }); // a newer request (seek) took over
  const args = [
    '-hide_banner', '-loglevel', 'error', '-hwaccel', 'auto',
    '-ss', String(start), '-i', file,
    // 0:V (capital) skips cover art attached as a picture stream.
    '-map', '0:V:0', '-map', `0:a:${audio}?`, '-sn',
    // Height capped at 1080 and kept even (yuv420p needs even sizes; 1920x803 crops exist).
    '-vf', "scale=-2:'trunc(min(1080,ih)/2)*2',format=yuv420p",
    ...encoder,
    '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1',
  ];
  const p = spawn(FFMPEG, args, { windowsHide: true });
  transcodeProc = p;
  p.on('error', e => { console.error('[ffmpeg] failed to start:', e.message); if (transcodeProc === p) transcodeProc = null; });
  p.stdout.on('error', () => {}); // the player closing the stream mid-way is normal
  p.stderr.on('data', d => console.error('[ffmpeg]', d.toString().trim()));
  p.on('close', () => { if (transcodeProc === p) transcodeProc = null; });
  // The player dropped the stream (closed, reloaded): don't leave ffmpeg running.
  signal?.addEventListener('abort', () => { if (transcodeProc === p) stopTranscode(); });
  return new Response(Readable.toWeb(p.stdout), { status: 200, headers: { 'Content-Type': 'video/mp4' } });
}

function registerProtocol() {
  protocol.handle('media', async req => {
    try {
      const u = new URL(req.url);
      const [, id] = u.pathname.split('/');
      if (u.host === 'img') {
        const f = path.join(IMG_DIR, path.basename(decodeURIComponent(id)));
        return fs.existsSync(f) ? serveFile(f, req) : new Response(null, { status: 404 });
      }
      const v = videos.get(id);
      if (!v) return new Response(null, { status: 404 });
      if (u.host === 'video') return serveFile(v.file, req);
      if (u.host === 'transcode') return serveTranscode(v.file, +u.searchParams.get('start') || 0, +u.searchParams.get('audio') || 0, req.signal);
      return new Response(null, { status: 404 });
    } catch (e) {
      console.error(e);
      return new Response(String(e), { status: 500 });
    }
  });
}

// Duration + audio tracks, read from ffmpeg's banner (no ffprobe needed).
function probe(file) {
  return new Promise(res => {
    execFile(FFMPEG, ['-hide_banner', '-i', file], { timeout: 20000, maxBuffer: 4 << 20 }, (_e, _o, err) => {
      const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
      const duration = d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : 0;
      // Audio tracks in file order (the order ffmpeg's "0:a:N" uses), with the "title" from each
      // stream's metadata block ("English 5.1", "Commentary") when there is one.
      const audio = [];
      let cur = null;
      for (const line of err.split(/\r?\n/)) {
        const m = line.match(/Stream #0:\d+(?:\[[^\]]*\])?(?:\(([\w-]+)\))?: (\w+): (.*)/);
        if (m) {
          cur = null;
          if (m[2] !== 'Audio') continue;
          const f = m[3].split(',').map(x => x.trim());
          cur = {
            lang: m[1] && m[1] !== 'und' ? m[1] : null, desc: f.slice(0, 3).join(', '),
            codec: f[0].split(/[\s(]/)[0].toLowerCase(), channels: f[2] || '', default: /\(default\)/.test(m[3]), title: null,
          };
          audio.push(cur);
        } else if (/^\S|^\s*(?:Chapters?\b|Chapter #|Input #|Output #|Program\b)/.test(line)) {
          cur = null; // left the stream's block: a chapter's "title" isn't the track's name
        } else if (cur) {
          const t = line.match(/^\s+title\s*:\s*(.+)/);
          if (t) cur.title = t[1].trim();
        }
      }
      const video = (err.match(/Stream #0:\d+[^\n]*Video: ([^\n]+)/) || [])[1] || '';
      res({ duration, audio, video });
    });
  });
}

// ---------- scanning + metadata ----------
// A scan asked for while one is running (new folder saved, "Refresh all info") runs right after it,
// with the newest settings, instead of being dropped. Several such requests share one follow-up scan.
let currentScan = null, queuedScan = null;
function runScan(opts = {}) {
  if (!currentScan) {
    currentScan = doScan(opts).finally(() => { currentScan = null; });
    return currentScan;
  }
  if (queuedScan) { queuedScan.opts.refetch ||= !!opts.refetch; return queuedScan.promise; }
  const q = { opts: { ...opts } };
  q.promise = currentScan.catch(() => {}).then(() => { queuedScan = null; return runScan(q.opts); });
  queuedScan = q;
  return q.promise;
}

// A series needs fetching again when:
//  - a season on disk was never asked for (new season folder), or
//  - an episode on disk is listed by TMDB but was fetched before we had the file (no still yet).
// Things TMDB didn't have last time are retried at most once a day, not on every launch:
//  - the show itself wasn't found, a season TMDB doesn't list (local "Specials"), an episode not aired yet.
function seriesNeedsFetch(it, m) {
  const dayPassed = Date.now() - (m.fetchedAt || 0) > 24 * 3600e3;
  if (m.notFound || !m.seasons) return dayPassed;
  let retryLater = false;
  for (const e of it.episodes) {
    const s = m.seasons[e.season];
    if (!s) {
      if (!(m.triedSeasons || []).includes(e.season)) return true; // new season: fetch now
      retryLater = true;
      continue;
    }
    const info = s.episodes?.[e.episode];
    if (info && !info.fetched) return true;
    if (!info) retryLater = true;
  }
  return retryLater && dayPassed;
}

async function doScan({ refetch = false } = {}) {
  const send = p => win?.webContents.send('scan:progress', p);
  try {
    send({ phase: 'files' });
    library = scanner.scan(settings.folders);
    indexVideos();
    save('library.json', library, true);
    if (!settings.apiKey) return publicLibrary();

    const client = makeClient(settings.apiKey, IMG_DIR);
    const todo = library.filter(it => {
      const m = meta[it.id];
      if (refetch || !m) return true;
      if (overrides[it.id] && m.tmdbId !== overrides[it.id]) return true;
      if (it.kind === 'series') return seriesNeedsFetch(it, m); // new episodes since last fetch
      return false;
    });
    let done = 0;
    const queue = [...todo];
    const worker = async () => {
      while (queue.length) {
        const it = queue.shift();
        try { meta[it.id] = await client.details(it, overrides[it.id]); }
        catch (e) {
          if (/401/.test(e.message)) { queue.length = 0; send({ phase: 'error', message: e.message }); return; }
          console.error(it.title, e.message);
        }
        done++;
        send({ phase: 'meta', done, total: todo.length, title: it.title });
        save('meta.json', meta);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    save('meta.json', meta, true);
    return publicLibrary();
  } finally {
    send({ phase: 'done' });
  }
}

// ---------- IPC ----------
// Finding subtitles reads (and unzips) every subtitle file, so remember the result per video
// until the folder changes or 30 seconds pass.
const subsCache = new Map();
function subsFor(videoId) {
  const v = videos.get(videoId);
  if (!v) return [];
  let sig;
  try { sig = fs.statSync(path.dirname(v.file)).mtimeMs + '|' + (state.extraSubs[videoId] || []).join('|'); } catch { sig = ''; }
  const hit = subsCache.get(videoId);
  if (hit && hit.sig === sig && Date.now() - hit.at < 30000) return hit.list;

  const found = subtitles.findSubtitles(v.file, { sharedFolder: v.sharedFolder });
  for (const f of state.extraSubs[videoId] || []) {
    if (!fs.existsSync(f) || found.some(s => s.file === f)) continue;
    const name = path.basename(f);
    const lang = subtitles.guessLang(name);
    // Unique label, otherwise two added English files would both be "English (added)".
    const base = lang || name.replace(/\.(srt|vtt|ass|ssa)$/i, '');
    let label = base + ' (added)';
    for (let n = 2; found.some(s => s.label === label); n++) label = `${base} ${n} (added)`;
    found.push({ kind: 'file', file: f, name, lang, label });
  }
  subsCache.set(videoId, { sig, list: found, at: Date.now() });
  return found;
}
const cueCache = new Map(); // last few parsed subtitle files
function loadCues(s) {
  const key = s.file + '|' + (s.entry || '');
  if (!cueCache.has(key)) {
    cueCache.set(key, subtitles.load(s));
    if (cueCache.size > 6) cueCache.delete(cueCache.keys().next().value);
  }
  return cueCache.get(key);
}

function setupIpc() {
  ipcMain.handle('init', () => ({ settings, library: publicLibrary(), state, needsScan: !library.length }));
  ipcMain.handle('scan', (_e, opts) => runScan(opts));
  ipcMain.handle('settings:save', async (_e, s) => {
    // Test a new key BEFORE storing it, so a rejected key is never saved (and gets tested again next time).
    if ('apiKey' in s && s.apiKey && s.apiKey !== settings.apiKey) {
      try { await makeClient(s.apiKey, IMG_DIR).test(); }
      catch (e) {
        settings = { ...settings, ...s, apiKey: settings.apiKey }; // keep the other changes (folders)
        save('settings.json', settings, true);
        return { ok: false, error: e.message, settings }; // the renderer syncs to what was really saved
      }
    }
    settings = { ...settings, ...s };
    save('settings.json', settings, true);
    return { ok: true, settings };
  });
  ipcMain.handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('subs:list', (_e, videoId) => subsFor(videoId).map((s, i) => ({ idx: i, label: s.label, lang: s.lang })));
  ipcMain.handle('subs:load', (_e, videoId, idx) => {
    const s = subsFor(videoId)[idx];
    return s ? loadCues(s) : [];
  });
  ipcMain.handle('subs:add', async (_e, videoId) => {
    const v = videos.get(videoId);
    const r = await dialog.showOpenDialog(win, { defaultPath: v ? path.dirname(v.file) : undefined, filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'ass', 'ssa'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const file = r.filePaths[0];
    const extra = (state.extraSubs[videoId] ||= []);
    if (!extra.includes(file)) extra.push(file);
    save('state.json', state);
    const list = subsFor(videoId);
    const idx = list.findIndex(s => s.file === file); // -1 if it's a copy of one already listed
    return { list: list.map((s, i) => ({ idx: i, label: s.label, lang: s.lang })), idx };
  });

  ipcMain.handle('probe', (_e, videoId) => { const v = videos.get(videoId); return v ? probe(v.file) : null; });
  ipcMain.handle('transcode:stop', () => stopTranscode());

  const saveProgress = (videoId, t, d) => {
    if (!videoId || !videos.has(videoId)) return null;
    state.progress[videoId] = { t, d, at: Date.now() };
    if (d && t / d > 0.92) { state.watched[videoId] = Date.now(); state.progress[videoId].t = 0; }
    save('state.json', state);
    return state.progress[videoId];
  };
  ipcMain.handle('progress:save', (_e, videoId, t, d) => saveProgress(videoId, t, d));
  // Sent while the window is closing: write to disk right away.
  ipcMain.on('progress:saveSync', (e, videoId, t, d) => { saveProgress(videoId, t, d); flushSaves(); e.returnValue = true; });
  ipcMain.handle('watched:set', (_e, videoIds, on) => {
    for (const id of videoIds) {
      if (on) { state.watched[id] = Date.now(); delete state.progress[id]; }
      else { delete state.watched[id]; delete state.progress[id]; }
    }
    save('state.json', state);
    return state;
  });
  ipcMain.handle('mylist:put', (_e, entry) => {
    state.mylist[entry.key] = entry;
    save('state.json', state);
    return state.mylist;
  });
  ipcMain.handle('mylist:remove', (_e, key) => {
    delete state.mylist[key];
    save('state.json', state);
    return state.mylist;
  });
  ipcMain.handle('remote:search', (_e, query) => makeClient(settings.apiKey, IMG_DIR).searchAll(query));
  ipcMain.handle('remote:details', (_e, kind, tmdbId) => makeClient(settings.apiKey, IMG_DIR).entry(kind, tmdbId));
  ipcMain.handle('pref:set', (_e, key, value) => { state[key] = value; save('state.json', state); });
  ipcMain.handle('subPref:set', (_e, itemId, label) => { state.subPref[itemId] = label; save('state.json', state); });

  ipcMain.handle('tmdb:search', (_e, kind, query) => makeClient(settings.apiKey, IMG_DIR).search(kind, query));
  ipcMain.handle('tmdb:apply', async (_e, itemId, tmdbId) => {
    const it = library.find(x => x.id === itemId);
    if (!it) return null;
    const oldKey = meta[itemId]?.tmdbId ? `${it.kind === 'series' ? 'tv' : 'movie'}:${meta[itemId].tmdbId}` : `local:${itemId}`;
    const m = await makeClient(settings.apiKey, IMG_DIR).details(it, tmdbId);
    overrides[itemId] = tmdbId;
    save('overrides.json', overrides, true);
    meta[itemId] = m;
    save('meta.json', meta, true);
    // Its My List entry moves to the new key, otherwise the old one lingers as "Not in your library".
    const newKey = `${it.kind === 'series' ? 'tv' : 'movie'}:${tmdbId}`;
    if (oldKey !== newKey && state.mylist[oldKey]) {
      const { want, seenAt, addedAt } = state.mylist[oldKey];
      const keep = state.mylist[newKey] || {};
      const { seasons, ...info } = m; // episode lists belong to the library item, not My List
      state.mylist[newKey] = { ...info, ...keep, key: newKey, kind: it.kind === 'series' ? 'tv' : 'movie', want: want || !!keep.want, seenAt: seenAt || keep.seenAt || null, addedAt: keep.addedAt || addedAt };
      delete state.mylist[oldKey];
      save('state.json', state);
    }
    return { library: publicLibrary(), mylist: state.mylist };
  });
  ipcMain.handle('showInFolder', (_e, videoId) => { const v = videos.get(videoId); if (v) shell.showItemInFolder(v.file); });
  ipcMain.handle('fullscreen', (_e, on) => win.setFullScreen(on));
}

// ---------- updates (GitHub Releases) ----------
const REPO_URL = 'https://github.com/wazerxo/anyflix';
let updater = null;
function getUpdater() {
  if (updater) return updater;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = false;          // ask first
  autoUpdater.autoInstallOnAppQuit = true;   // once downloaded, installs when AnyFlix closes
  autoUpdater.fullChangelog = true;          // notes for every version since the installed one
  if (process.env.ANYFLIX_UPDATE_URL) {      // testing against a local server
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: 'generic', url: process.env.ANYFLIX_UPDATE_URL });
  }
  const send = (ch, data) => win?.webContents.send(ch, data);
  autoUpdater.on('download-progress', p => send('update:progress', { percent: p.percent, bytesPerSecond: p.bytesPerSecond, transferred: p.transferred, total: p.total }));
  autoUpdater.on('update-downloaded', i => send('update:downloaded', { version: i.version }));
  autoUpdater.on('error', e => send('update:error', { message: String(e?.message || e).split('\n')[0] }));
  updater = autoUpdater;
  return updater;
}
const canUpdate = () => app.isPackaged || !!process.env.ANYFLIX_UPDATE_URL;

function notesOf(info) {
  const n = info.releaseNotes;
  if (!n) return [];
  if (typeof n === 'string') return [{ version: info.version, note: n }];
  return n.map(x => ({ version: x.version, note: x.note || '' }));
}

async function checkForUpdate() {
  if (!canUpdate()) return { status: 'dev', current: app.getVersion() };
  const r = await getUpdater().checkForUpdates();
  const info = r?.updateInfo;
  const available = !!(r?.isUpdateAvailable ?? (info && info.version !== app.getVersion()));
  if (!available) return { status: 'latest', current: app.getVersion() };
  return {
    status: 'available', current: app.getVersion(), version: info.version,
    date: info.releaseDate, notes: notesOf(info), url: `${REPO_URL}/releases/tag/v${info.version}`,
  };
}

function setupUpdateIpc() {
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:check', async () => {
    try { return await checkForUpdate(); }
    catch (e) { return { status: 'error', message: String(e?.message || e).split('\n')[0], current: app.getVersion() }; }
  });
  ipcMain.handle('update:download', async () => { await getUpdater().downloadUpdate(); return true; });
  ipcMain.handle('update:install', () => { setImmediate(() => getUpdater().quitAndInstall(false, true)); });
  ipcMain.handle('update:skip', (_e, version) => { settings.skipVersion = version; save('settings.json', settings, true); });
  ipcMain.handle('openExternal', (_e, url) => { if (/^https:\/\/github\.com\//.test(url)) shell.openExternal(url); });
}

// Check a few seconds after start-up; the renderer shows the window.
function autoCheck() {
  if (!canUpdate() || settings.autoUpdate === false) return;
  setTimeout(async () => {
    try {
      const r = await checkForUpdate();
      if (r.status === 'available' && r.version !== settings.skipVersion) win?.webContents.send('update:available', r);
    } catch (e) { console.error('Update check failed:', e?.message || e); }
  }, 4000);
}

app.whenReady().then(() => {
  registerProtocol();
  setupIpc();
  setupUpdateIpc();
  createWindow();
  win.webContents.once('did-finish-load', autoCheck);
  // Links inside release notes open in the browser, never inside AnyFlix.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('did-start-loading', stopTranscode); // reload (Ctrl+R): drop a running conversion
  win.webContents.on('render-process-gone', stopTranscode);
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
});
app.on('window-all-closed', () => { stopTranscode(); flushSaves(); app.quit(); });
app.on('will-quit', flushSaves); // also covers quitting to install an update
