// Walks the library folders and groups video files into movies and series.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|webm|wmv|ts|m2ts|mpg|mpeg|flv)$/i;
// "Show.S01E02", "Show.S01E1089" (long-running anime), "Show 1x02"
const EPISODE = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]*e(\d{1,4})(?!\d)|(?:^|[^0-9])(\d{1,2})x(\d{2,3})(?:[^0-9]|$)/i;
// Anime-style numbering, only trusted in folders marked Series/Anime:
//   "[Group] Show - 05 [1080p]", "Show - 05 - Episode Title", "Show - E05", "Show EP05", "Show Episode 5", "Show #05"
// A bare number after the title ("Akira 1988", "Mob Psycho 100") is NOT an episode.
// Tested on the name with "_" turned into spaces ("[Group]_Show_-_05_[1080p]").
// A number followed by ".<digit>" is a decimal title ("Evangelion - 2.22"), not an episode,
// unless what follows is a resolution ("Show - 05.1080p").
const ANIME_EP = [
  /\s-\s+(?:e|ep|episode)?\.?\s*(\d{1,4})(?:v\d)?(?=$|[\s\[(,_-]|\.(?!\d)|\.\d{3,4}p\b)/i,
  /(?:^|[\s._\[-])(?:ep|episode)[\s._-]*(\d{1,4})(?:v\d)?(?=$|\D)/i,
  /(?:^|[\s._])#(\d{1,4})(?=$|\D)/,
];
// Folders that only group seasons: "Season 1", "S02", "Series 3", "Saison 2", "Specials"
const SEASON_DIR = /^(?:(?:season|series|saison|staffel|s)[\s._-]*(\d{1,2})|specials?)$/i;
// Season written in an anime file/show name: "Show S2", "Show 2nd Season", "Show Season 2"
const SEASON_IN_NAME = /\bS(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+season\b|\bseason\s*(\d{1,2})\b/i;
// Release tags that can't be part of a real title. Everything from the first one on is junk.
// (Plain words such as "web", "uncut", "extended" are left alone: "Madame Web", "Uncut Gems".)
const RELEASE_TAG = /(?:^|\s)(?:2160p|1080p|720p|576p|480p|4k|uhd|blu-?ray|brrip|bdrip|dvdrip|web-?dl|webrip|hdtv|hdrip|x26[45]|h\s?26[45]|hevc|10bit|remux|yify|yts(?:\s\w{2})?|rarbg|ddp?5\s?1|aac\d?(?:\s?\d\s?\d)?)(?=\s|$)/i;

const id = s => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 12);

function cleanTitle(s) {
  s = s.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/[._]+/g, ' ');
  const m = s.match(RELEASE_TAG);
  if (m && m.index > 0) s = s.slice(0, m.index);
  return s.replace(/[\s(-]+$/, '').replace(/^[\s-]+/, '').replace(/\s{2,}/g, ' ').trim();
}

const MAX_YEAR = new Date().getFullYear() + 2;
function parseName(raw) {
  const s = raw.replace(VIDEO_EXT, '');
  let m = s.match(/^(.*?)\s*\((\d{4})\)/);                 // "Title (2010) [...]"
  if (m && m[1].trim()) return { title: cleanTitle(m[1]), year: +m[2] };
  // "Title.2010.1080p": the release year is the LAST year before the release tags, so years that
  // belong to the title stay in it ("Blade.Runner.2049.2017", "Wonder.Woman.1984.2020", "2001.A.Space.Odyssey.1968").
  const tag = s.replace(/[._]/g, ' ').match(RELEASE_TAG); // one-for-one, so tag.index fits s
  const head = tag && tag.index > 0 ? s.slice(0, tag.index) : s;
  let best = null;
  for (const y of head.matchAll(/[\s._\[(-]+((?:19|20)\d{2})(?=[\s._\])-]|$)/g)) {
    if (+y[1] <= MAX_YEAR && s.slice(0, y.index).trim()) best = y;
  }
  if (best) return { title: cleanTitle(s.slice(0, best.index)), year: +best[1] };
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

const seasonOfDir = name => { const m = name.match(SEASON_DIR); return m ? (m[1] ? +m[1] : 0) : null; };

function episodeInfo(file, forceSeries) {
  const name = path.basename(file);
  let m = name.match(EPISODE);
  // "1x02" needs a show name before it and no year right after, so "10x10 (2018)" stays a movie.
  if (m && m[3] && (!name.slice(0, m.index).trim() || /^\D?\d{1,2}x\d{2,3}[\s._(\[-]*(?:19|20)\d{2}(?!\d)/i.test(name.slice(m.index)))) m = null;
  if (m) return { season: +(m[1] || m[3]), episode: +(m[2] || m[4]), prefix: name.slice(0, m.index) };
  if (!forceSeries) return null;
  const bare = name.replace(VIDEO_EXT, '').replace(/_/g, ' ');
  for (const re of ANIME_EP) {
    m = bare.match(re);
    if (!m) continue;
    const n = +m[1];
    if (m[1].length === 4 && n >= 1900 && n <= 2099) continue; // a year, not an episode
    // Release-group tags are dropped first, so "[S2-Subs] Show S2 - 01" finds the season after "Show".
    const prefix = bare.slice(0, m.index).replace(/\[[^\]]*\]/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const dirSeason = seasonOfDir(path.basename(path.dirname(file)));
    const sm = prefix.match(SEASON_IN_NAME);
    const season = dirSeason ?? (sm ? +(sm[1] || sm[2] || sm[3]) : 1);
    return { season, episode: n, prefix: sm ? prefix.slice(0, sm.index) : prefix };
  }
  return null;
}

// folders: [{ path, type: 'auto' | 'movie' | 'series' | 'anime' }]
function scan(folders) {
  const movies = new Map();
  const shows = new Map();
  const seenFiles = new Set();
  // Most specific folder first, so a file inside two configured folders (E:\Media and
  // E:\Media\Anime) is scanned once, with the type of the deeper one.
  const ordered = folders.filter(f => f.path && fs.existsSync(f.path))
    .map(f => ({ ...f, root: path.resolve(f.path) }))
    .sort((a, b) => b.root.length - a.root.length);

  for (const f of ordered) {
    const { root } = f;
    const files = [];
    walk(root, files);
    const forceSeries = f.type === 'series' || f.type === 'anime';
    const entries = [];
    for (const file of files) {
      const key = file.toLowerCase();
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.size < 20 * 1024 * 1024) continue; // skip tiny clips
      entries.push({ file, stat, ep: f.type === 'movie' ? null : episodeInfo(file, forceSeries) });
    }
    // How many videos share each folder (a "Harry Potter" folder with 8 films, or an OVA next to
    // a show's episodes, is shared: the folder name isn't this movie's name).
    const videosPerDir = {};
    for (const e of entries) { const d = path.dirname(e.file); videosPerDir[d] = (videosPerDir[d] || 0) + 1; }

    for (const { file, stat, ep } of entries) {
      if (ep) {
        // Show folder: the nearest folder above the file that isn't a "Season N" folder.
        let dir = path.dirname(file), inSeasonDir = false;
        while (dir !== root && seasonOfDir(path.basename(dir)) !== null) { dir = path.dirname(dir); inSeasonDir = true; }
        let showDir, showName;
        if (dir !== root) { showDir = dir; showName = path.basename(dir); }
        else if (inSeasonDir) { showDir = root; showName = path.basename(root); } // the folder added is the show itself
        else { showDir = root; showName = ep.prefix || path.basename(root); }    // loose episodes: name from the file
        const p = parseName(showName);
        const title = p.title || cleanTitle(showName) || path.basename(showDir);
        const key = id(showDir + '|' + title);
        if (!shows.has(key)) shows.set(key, {
          id: key, kind: 'series', folderType: f.type, title, year: p.year,
          folder: showDir, added: 0, episodes: [],
        });
        const show = shows.get(key);
        show.added = Math.max(show.added, stat.mtimeMs);
        show.episodes.push({ id: id(file), season: ep.season, episode: ep.episode, file, size: stat.size });
      } else {
        const dir = path.dirname(file);
        const ownFolder = dir !== root && videosPerDir[dir] === 1; // folder named after this one movie
        const fromFile = parseName(path.basename(file));
        const p = ownFolder ? parseName(path.basename(dir)) : fromFile;
        const key = id(file);
        movies.set(key, {
          id: key, kind: 'movie', folderType: f.type,
          title: p.title || fromFile.title, year: p.year || fromFile.year,
          folder: dir, file, size: stat.size, added: stat.mtimeMs, sharedFolder: !ownFolder,
        });
      }
    }
  }
  for (const s of shows.values()) {
    // Same episode twice (e.g. a 720p and a 1080p copy): keep the bigger file.
    const best = new Map();
    for (const e of s.episodes) { const k = `${e.season}x${e.episode}`; if (!best.has(k) || best.get(k).size < e.size) best.set(k, e); }
    s.episodes = [...best.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
  }
  return [...movies.values(), ...shows.values()];
}

module.exports = { scan, parseName, cleanTitle, episodeInfo };
