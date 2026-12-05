// TMDB lookups: posters, backdrops, descriptions, cast, episode names. Images are cached on disk.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';

function makeClient(key, imgDir) {
  const bearer = key && key.length > 40; // v4 "read access token" vs 32-char v3 key
  async function get(p, params = {}) {
    const u = new URL(API + p);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
    if (!bearer) u.searchParams.set('api_key', key);
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: bearer ? { Authorization: 'Bearer ' + key, accept: 'application/json' } : { accept: 'application/json' } });
      if (r.status === 429) { await new Promise(res => setTimeout(res, 1500 * (attempt + 1))); continue; }
      if (r.status === 401) throw new Error('TMDB rejected the API key (401). Check it in Settings.');
      if (!r.ok) throw new Error(`TMDB ${r.status} for ${p}`);
      return r.json();
    }
    throw new Error('TMDB rate limit');
  }

  async function image(p, size) {
    if (!p) return null;
    const name = crypto.createHash('sha1').update(size + p).digest('hex').slice(0, 16) + path.extname(p);
    const dest = path.join(imgDir, name);
    if (fs.existsSync(dest)) return name;
    try {
      const r = await fetch(IMG + size + p, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) return null;
      fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
      return name;
    } catch { return null; }
  }

  async function test() { await get('/configuration'); return true; }

  async function search(kind, query, year) {
    const isTv = kind === 'series';
    const run = y => get(isTv ? '/search/tv' : '/search/movie', { query, include_adult: 'false', ...(y ? (isTv ? { first_air_date_year: y } : { year: y }) : {}) });
    // Exact year first, then ±1 (festival vs. release date), and only then any year,
    // so a remake from another decade doesn't win over the right film.
    let res = await run(year);
    if (!res.results.length && year) {
      for (const y of [year - 1, year + 1]) { res = await run(y); if (res.results.length) break; }
    }
    if (!res.results.length && year) res = await run(null);
    return res.results.slice(0, 12).map(r => ({
      tmdbId: r.id, title: r.title || r.name,
      year: (r.release_date || r.first_air_date || '').slice(0, 4),
      overview: r.overview, poster: r.poster_path ? IMG + 'w185' + r.poster_path : null,
    }));
  }

  // Search every movie and show on TMDB (for My List).
  async function searchAll(query) {
    const res = await get('/search/multi', { query, include_adult: 'false' });
    return res.results
      .filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && (r.poster_path || r.vote_count > 20))
      .slice(0, 30)
      .map(r => ({
        key: `${r.media_type}:${r.id}`, tmdbId: r.id, kind: r.media_type,
        title: r.title || r.name, year: +((r.release_date || r.first_air_date || '').slice(0, 4)) || null,
        overview: r.overview, rating: r.vote_average ? +r.vote_average.toFixed(1) : null,
        posterUrl: r.poster_path ? IMG + 'w342' + r.poster_path : null,
      }));
  }

  // Full info for any movie/show (kind 'movie' | 'tv'), images saved locally so My List works offline.
  async function entry(kind, tmdbId) {
    const m = await details({ kind: kind === 'tv' ? 'series' : 'movie', episodes: [], year: null }, tmdbId);
    delete m.seasons;
    return { key: `${kind}:${tmdbId}`, kind, ...m };
  }

  // Returns the metadata record for one library item.
  async function details(item, tmdbId) {
    const isTv = item.kind === 'series';
    if (!tmdbId) {
      const hits = await search(item.kind, item.title, item.year);
      if (!hits.length) return { notFound: true, fetchedAt: Date.now() }; // retried once a day
      tmdbId = hits[0].tmdbId;
    }
    const d = await get(`/${isTv ? 'tv' : 'movie'}/${tmdbId}`, { append_to_response: 'credits,content_ratings,release_dates' });
    const genres = (d.genres || []).map(g => g.name);
    const isAnime = genres.includes('Animation') && (d.original_language === 'ja' || (d.origin_country || []).includes('JP'));
    const [poster, backdrop] = await Promise.all([image(d.poster_path, 'w500'), image(d.backdrop_path, 'w1280')]);
    const meta = {
      tmdbId, title: d.title || d.name, originalTitle: d.original_title || d.original_name,
      year: +((d.release_date || d.first_air_date || '').slice(0, 4)) || item.year,
      overview: d.overview, tagline: d.tagline, genres, rating: d.vote_average ? +d.vote_average.toFixed(1) : null,
      runtime: d.runtime || (d.episode_run_time || [])[0] || null,
      language: d.original_language, isAnime, poster, backdrop,
      cast: (d.credits?.cast || []).slice(0, 8).map(c => c.name),
      director: (d.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name).slice(0, 2),
      creators: (d.created_by || []).map(c => c.name),
      certification: certification(d, isTv),
      fetchedAt: Date.now(),
    };
    if (isTv) {
      meta.seasons = {};
      const seasonNums = [...new Set(item.episodes.map(e => e.season))];
      meta.triedSeasons = seasonNums; // a season asked for but missing on TMDB isn't asked again every scan
      for (const n of seasonNums) {
        try {
          const s = await get(`/tv/${tmdbId}/season/${n}`);
          const eps = {};
          for (const e of s.episodes || []) {
            const have = item.episodes.some(x => x.season === n && x.episode === e.episode_number);
            // fetched: the still was looked for (only done for episodes on disk, to save downloads).
            eps[e.episode_number] = { title: e.name, overview: e.overview, runtime: e.runtime, still: have ? await image(e.still_path, 'w300') : null, fetched: have };
          }
          meta.seasons[n] = { name: s.name, episodes: eps };
        } catch { /* season missing on TMDB */ }
      }
    }
    return meta;
  }

  return { test, search, details, searchAll, entry };
}

function certification(d, isTv) {
  try {
    if (isTv) {
      const r = d.content_ratings.results;
      return (r.find(x => x.iso_3166_1 === 'US') || r[0])?.rating || null;
    }
    const r = d.release_dates.results;
    const us = r.find(x => x.iso_3166_1 === 'US') || r[0];
    return us?.release_dates.find(x => x.certification)?.certification || null;
  } catch { return null; }
}

module.exports = { makeClient };
