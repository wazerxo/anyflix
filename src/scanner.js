// Walks the library folders and groups video files into movies and series.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|webm|wmv|ts|m2ts|mpg|mpeg|flv)$/i;
const EPISODE = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]*e(\d{1,3})|(?:^|[^0-9])(\d{1,2})x(\d{2,3})(?:[^0-9]|$)/i;
const ANIME_EP = /[ _-]+-?[ _]*(?:ep?\.?\s*)?(\d{1,4})(?:v\d)?(?:[ _]*[\[(]|\s*$)/i; // "[Group] Show - 05 [1080p]"

const id = s => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 12);

function cleanTitle(s) {
  return s
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr\d*|bluray|brrip|bdrip|web[- ]?dl|webrip|web|hdtv|x26[45]|h ?26[45]|hevc|10bit|aac\d?(\s?\d\s?\d)?|ddp?\d?|dts|atmos|remux|repack|proper|extended|uncut|remastered|yify|yts.*|rarbg|multi|dual audio)\b.*$/i, '')
    .replace(/\s+-\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseName(raw) {
  const s = raw.replace(VIDEO_EXT, '');
  let m = s.match(/^(.*?)\s*\((\d{4})\)/);                 // "Title (2010) [...]"
  if (m && m[1].trim()) return { title: cleanTitle(m[1]), year: +m[2] };
  m = s.match(/^(.+?)[\s._\[(-]+((?:19|20)\d{2})(?=[\s._\])-]|$)/); // "Title.2010.1080p"
  if (m && m[1].trim()) return { title: cleanTitle(m[1]), year: +m[2] };
  return { title: cleanTitle(s), year: null };
}

function walk(dir, out, depth = 0) {
  if (depth > 6) return;
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    const full = path.join(dir, it.name);
    if (it.isDirectory()) { if (!/^(sample|samples|extras|featurettes|\$recycle\.bin|system volume information)$/i.test(it.name)) walk(full, out, depth + 1); }
    else if (VIDEO_EXT.test(it.name) && !/(^|[ ._-])sample([ ._-]|$)/i.test(it.name)) out.push(full);
  }
}

function episodeInfo(file, forceSeries) {
  const name = path.basename(file);
  let m = name.match(EPISODE);
  if (m) return { season: +(m[1] || m[3]), episode: +(m[2] || m[4]), prefix: name.slice(0, m.index) };
  if (forceSeries) {
    m = name.replace(VIDEO_EXT, '').match(ANIME_EP);
    if (m) {
      const parent = path.basename(path.dirname(file));
      const sm = parent.match(/season\s*(\d+)/i);
      return { season: sm ? +sm[1] : 1, episode: +m[1], prefix: name.slice(0, m.index) };
    }
  }
  return null;
}

// folders: [{ path, type: 'auto' | 'movie' | 'series' | 'anime' }]
function scan(folders) {
  const movies = new Map();
  const shows = new Map();
  for (const f of folders) {
    if (!f.path || !fs.existsSync(f.path)) continue;
    const root = path.resolve(f.path);
    const files = [];
    walk(root, files);
    const forceSeries = f.type === 'series' || f.type === 'anime';
    for (const file of files) {
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.size < 20 * 1024 * 1024) continue; // skip tiny clips
      const ep = f.type === 'movie' ? null : episodeInfo(file, forceSeries);
      if (ep) {
        // Show folder: the folder under root that contains it, skipping "Season N" folders.
        const rel = path.relative(root, file).split(path.sep);
        let showName, showDir;
        if (rel.length > 1) { showDir = path.join(root, rel[0]); showName = rel[0]; }
        else { showDir = root; showName = ep.prefix || path.basename(root); }
        const p = parseName(showName);
        const key = id(showDir + '|' + p.title);
        if (!shows.has(key)) shows.set(key, {
          id: key, kind: 'series', folderType: f.type, title: p.title || showName, year: p.year,
          folder: showDir, added: 0, episodes: [],
        });
        const show = shows.get(key);
        show.added = Math.max(show.added, stat.mtimeMs);
        show.episodes.push({ id: id(file), season: ep.season, episode: ep.episode, file, size: stat.size });
      } else {
        const dir = path.dirname(file);
        const useFolder = dir !== root;
        const p = parseName(useFolder ? path.basename(dir) : path.basename(file));
        const fromFile = parseName(path.basename(file));
        const key = id(file);
        movies.set(key, {
          id: key, kind: 'movie', folderType: f.type,
          title: p.title || fromFile.title, year: p.year || fromFile.year,
          folder: dir, file, size: stat.size, added: stat.mtimeMs, sharedFolder: !useFolder,
        });
      }
    }
  }
  for (const s of shows.values()) s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return [...movies.values(), ...shows.values()];
}

module.exports = { scan, parseName, cleanTitle };
