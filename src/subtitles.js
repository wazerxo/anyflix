// Subtitle discovery (loose .srt/.vtt files and .srt inside .zip) and parsing into cues.
const fs = require('fs');
const path = require('path');
const zip = require('./zip');

const LANGS = {
  english: 'English', eng: 'English', en: 'English',
  arabic: 'Arabic', ara: 'Arabic', ar: 'Arabic',
  french: 'French', fre: 'French', fra: 'French', fr: 'French',
  spanish: 'Spanish', spa: 'Spanish', es: 'Spanish',
  german: 'German', ger: 'German', deu: 'German', de: 'German',
  italian: 'Italian', ita: 'Italian', it: 'Italian',
  portuguese: 'Portuguese', por: 'Portuguese', pt: 'Portuguese', brazilian: 'Portuguese (BR)',
  japanese: 'Japanese', jpn: 'Japanese', ja: 'Japanese',
  korean: 'Korean', kor: 'Korean', ko: 'Korean',
  chinese: 'Chinese', chi: 'Chinese', zho: 'Chinese', zh: 'Chinese',
  turkish: 'Turkish', tur: 'Turkish', tr: 'Turkish',
  dutch: 'Dutch', nld: 'Dutch', russian: 'Russian', rus: 'Russian',
};

function guessLang(name) {
  const tokens = name.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  // Prefer full language words, then short codes near the end of the name.
  for (const t of tokens) if (t.length > 3 && LANGS[t]) return LANGS[t];
  for (const t of tokens.slice(-3).reverse()) if (LANGS[t]) return LANGS[t];
  return null;
}

const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i;

// --- which subtitle belongs to which episode (folders shared by many videos) ---
const EP_CODE = /s(\d{1,2})[ ._-]*e(\d{1,4})(?!\d)|(?:^|[^0-9])(\d{1,2})x(\d{2,3})(?:[^0-9]|$)/i;
const epCode = n => { const m = n.match(EP_CODE); return m ? `${+(m[1] || m[3])}x${+(m[2] || m[4])}` : null; };
const LANG_WORDS = new RegExp(`(\\s(${Object.keys(LANGS).join('|')}|forced|sdh|hi|cc))+$`);
// Lower-case words of a name in any script (Arabic, Japanese, accents...), without the extension
// and without "[Group]" / "{tags}" (release groups are often missing from the subtitle's name).
const stem = n => n.toLowerCase()
  .replace(/\.(srt|vtt|ass|ssa|zip|mkv|mp4|m4v|avi)$/, '')
  .replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// One name starts with the other, word for word ("show" ~ "show 1080p", but "show 1" !~ "show 10").
const sameStart = (a, b) => a === b || a.startsWith(b + ' ') || b.startsWith(a + ' ');
// "Breaking.Bad.S01E01.1080p.mkv" matches "Breaking.Bad.S01E01.srt", "S01E01.English.srt", entries in "Breaking.Bad.S01.zip",
// but not "Better.Call.Saul.S01E01.srt" from another show in the same folder.
// Without an episode code, names must match word-for-word at the start.
function belongsTo(subName, videoBase) {
  const vc = epCode(videoBase);
  if (vc) {
    const sm = subName.match(EP_CODE);
    if (!sm || epCode(subName) !== vc) return false;
    const subShow = stem(subName.slice(0, sm.index));
    if (!subShow) return true; // "S01E01.English.srt": no show name to compare
    const vm = videoBase.match(EP_CODE);
    const vidShow = stem(videoBase.slice(0, vm.index));
    return !vidShow || sameStart(vidShow, subShow);
  }
  const v = stem(videoBase), s = stem(subName).replace(LANG_WORDS, '');
  return !!s && sameStart(v, s);
}

// Release-group adverts ("Downloaded from YTS.MX") are a handful of lines with a link. Short forced
// subtitles (a few lines of foreign dialogue) are kept.
const AD = /\b(yts|yify|opensubtitles|subscene|downloaded from|provided by|www\.|https?:\/\/)/i;
function isAdvert(raw) {
  const cues = parse(decode(raw));
  if (!cues.length) return true;
  return cues.length <= 8 && cues.filter(c => AD.test(c.text)).length >= Math.ceil(cues.length / 2);
}

// Find subtitles for one video. dir = folder holding the video.
// For a movie in its own folder we take every subtitle in it (and one level of subfolders, e.g. "Subs").
// For episodes / movies sharing a folder we only keep subtitles that belong to this video.
// Series downloads often use "Subs/<Episode name>/2_English.srt": a "Subs" folder is searched one
// level deeper, and there the episode folder's name decides which video the files belong to.
const SUBS_DIR = /^(subs?|subtitles?|subtitle files)$/i;
function findSubtitles(videoPath, { sharedFolder = false } = {}) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  const found = [];
  const walk = (d, depth, folderMatches) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(d, it.name);
      if (it.isDirectory()) {
        if (depth < 1) walk(full, depth + 1, false);
        else if (depth < 2 && SUBS_DIR.test(path.basename(d))) walk(full, depth + 1, belongsTo(it.name, base));
        continue;
      }
      if (SUB_EXT.test(it.name)) {
        if (!sharedFolder || folderMatches || belongsTo(it.name, base)) found.push({ kind: 'file', file: full, name: it.name });
      } else if (/\.zip$/i.test(it.name)) {
        try {
          const subs = zip.list(full).filter(e => SUB_EXT.test(e));
          for (const e of subs) {
            // Check the .srt inside the zip; a zip holding one file may be named after the episode instead.
            const ok = !sharedFolder || folderMatches || belongsTo(path.basename(e), base) || (subs.length === 1 && belongsTo(it.name, base));
            if (ok) found.push({ kind: 'zip', file: full, entry: e, name: path.basename(e) });
          }
        } catch { /* broken zip: ignore */ }
      }
    }
  };
  walk(dir, 0, false);

  // De-duplicate identical files (e.g. the same .srt inside a zip and extracted next to it).
  const seen = new Set();
  const out = [];
  for (const s of found) {
    let key;
    try {
      const raw = readRaw(s);
      if (isAdvert(raw)) continue;
      key = require('crypto').createHash('md5').update(raw).digest('hex');
    } catch { continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    const lang = guessLang(s.name) || guessLang(s.kind === 'zip' ? path.basename(s.file) : '') || guessFromText(s);
    out.push({ ...s, lang });
  }
  // Labels: language, numbered when several share one.
  const counts = {};
  for (const s of out) { const l = s.lang || 'Unknown'; counts[l] = (counts[l] || 0) + 1; }
  const idx = {};
  for (const s of out) {
    const l = s.lang || 'Unknown';
    idx[l] = (idx[l] || 0) + 1;
    s.label = counts[l] > 1 ? `${l} ${idx[l]}` : l;
  }
  return out;
}

// Look at the words in the subtitle itself when the file name says nothing.
function guessFromText(s) {
  try {
    const t = decode(readRaw(s)).slice(0, 20000).toLowerCase();
    if ((t.match(/[؀-ۿ]/g) || []).length > 200) return 'Arabic';
    if ((t.match(/[぀-ヿ]/g) || []).length > 100) return 'Japanese';
    if ((t.match(/[가-힯]/g) || []).length > 100) return 'Korean';
    const count = words => words.reduce((n, w) => n + (t.match(new RegExp(`\\b${w}\\b`, 'g')) || []).length, 0);
    const scores = {
      English: count(['the', 'you', 'and', 'what', 'is', 'it']),
      French: count(['le', 'la', 'les', 'est', 'vous', 'pas', 'je']),
      Spanish: count(['el', 'los', 'que', 'usted', 'por', 'qué']),
      German: count(['der', 'die', 'und', 'nicht', 'ich', 'sie']),
    };
    const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    return best[1] > 30 ? best[0] : null;
  } catch { return null; }
}

function readRaw(s) {
  return s.kind === 'zip' ? zip.extract(s.file, s.entry) : fs.readFileSync(s.file);
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  // Not valid UTF-8: guess Arabic (cp1256) when there are many high bytes in its range, else Western (cp1252).
  try {
    let arabicish = 0, high = 0;
    for (const b of buf) if (b >= 0xc1) { high++; if (b >= 0xc1 && b <= 0xda || b >= 0xe1 && b <= 0xed) arabicish++; }
    const enc = high > 50 && arabicish / high > 0.8 ? 'windows-1256' : 'windows-1252';
    return new TextDecoder(enc).decode(buf);
  } catch { return utf8; }
}

function toSeconds(t) {
  const m = t.trim().match(/(?:(\d+):)?(\d+):(\d+)[,.](\d+)/);
  if (!m) return NaN;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0').slice(0, 3)) / 1000;
}

// Advanced SubStation Alpha (.ass/.ssa): "Dialogue: 0,0:01:02.50,0:01:04.00,Default,,0,0,0,,Text"
function parseAss(text) {
  const cues = [];
  let fields = null;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^format:/i.test(line) && fields === null && /\btext\b/i.test(line)) {
      const f = line.slice(7).split(',').map(s => s.trim().toLowerCase());
      if (f.includes('start')) fields = f;
      continue;
    }
    if (!/^dialogue:/i.test(line)) continue;
    const f = fields || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const parts = line.slice(9).split(',');
    const textAt = f.indexOf('text');
    const val = k => (parts[f.indexOf(k)] || '').trim();
    const start = toSeconds(val('start')), end = toSeconds(val('end'));
    if (isNaN(start) || isNaN(end)) continue;
    let body = parts.slice(textAt).join(',');
    if (/\\p[1-9]/.test(body)) continue; // vector drawing, not text
    body = body.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    if (body) cues.push({ start, end, text: body });
  }
  cues.sort((x, y) => x.start - y.start);
  // Animated signs repeat the same text frame by frame ({\pos} changes, which we drop): join
  // back-to-back or overlapping copies of the same line into one cue instead of stacking them.
  const out = [], last = new Map();
  for (const c of cues) {
    const prev = last.get(c.text);
    if (prev && c.start <= prev.end + 0.1) { prev.end = Math.max(prev.end, c.end); continue; }
    out.push(c); last.set(c.text, c);
  }
  return out;
}

function parse(text) {
  if (/^\s*\[script info\]/i.test(text) || /^dialogue:/im.test(text) && !text.includes('-->')) return parseAss(text);
  const cues = [];
  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split('\n').filter(l => l.trim() !== '');
    const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const start = toSeconds(a), end = toSeconds(z);
    if (isNaN(start) || isNaN(end)) continue;
    const body = lines.slice(i + 1).join('\n')
      .replace(/\{\\[^}]*\}/g, '')            // ASS override tags
      .replace(/<(?!\/?(i|b|u)>)[^>]*>/g, ''); // keep only <i>, <b>, <u>
    if (body.trim()) cues.push({ start, end, text: body });
  }
  return cues.sort((x, y) => x.start - y.start);
}

function load(s) { return parse(decode(readRaw(s))); }

module.exports = { findSubtitles, load, parse, decode, guessLang, belongsTo, isAdvert };
