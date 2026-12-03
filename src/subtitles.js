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

const SUB_EXT = /\.(srt|vtt)$/i;

// Find subtitles for one video. dir = folder holding the video.
// For a movie folder we take every subtitle in it (and one level of subfolders, e.g. "Subs").
// For series episodes (shared folders) we only keep subtitles whose name starts like the video.
function findSubtitles(videoPath, { sharedFolder = false } = {}) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
  const found = [];
  const consider = (full, rel) => {
    if (sharedFolder && !path.basename(rel).toLowerCase().startsWith(base.slice(0, Math.max(6, base.length - 4)))) return;
    found.push(full);
  };
  const walk = (d, depth) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(d, it.name);
      if (it.isDirectory()) { if (depth < 1) walk(full, depth + 1); continue; }
      if (SUB_EXT.test(it.name)) consider({ kind: 'file', file: full, name: it.name }, it.name);
      else if (/\.zip$/i.test(it.name)) {
        try {
          for (const e of zip.list(full)) if (SUB_EXT.test(e)) consider({ kind: 'zip', file: full, entry: e, name: path.basename(e) }, it.name);
        } catch { /* broken zip: ignore */ }
      }
    }
  };
  walk(dir, 0);

  // De-duplicate identical files (e.g. the same .srt inside a zip and extracted next to it).
  const seen = new Set();
  const out = [];
  for (const s of found) {
    let key;
    try {
      const raw = readRaw(s);
      if (raw.length < 3000) continue; // release-group advert files, not real subtitles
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

function parse(text) {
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

module.exports = { findSubtitles, load, parse, decode, guessLang };
