'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const img = name => name ? `media://img/${encodeURIComponent(name)}` : '';
const fmt = s => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const hue = s => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
// Only Windows draws the window buttons over the page (see createWindow); elsewhere the desktop's title bar is used.
if (!navigator.userAgent.includes('Windows')) document.documentElement.classList.add('native-frame');
const gradient = t =>`linear-gradient(160deg,hsl(${hue(t)},45%,30%),hsl(${(hue(t) + 40) % 360},50%,10%))`;

const ICON = {
  play: '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M7 4.2v15.6L20 12z" fill="currentColor"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9.5"/><path d="M12 10.8v6.2" stroke-linecap="round"/><circle cx="12" cy="7.4" r="1.25" fill="currentColor" stroke="none"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  eye: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOn: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="currentColor"/><circle cx="12" cy="12" r="3.2" fill="#181818"/></svg>',
};

let settings, items = [], state, tab = 'home', query = '', isFull = false;
const byId = id => items.find(i => i.id === id);

// ---------- helpers on items ----------
const T = it => it.meta?.title || it.title;
const Y = it => it.meta?.year || it.year || '';
const videoIds = it => it.kind === 'movie' ? [it.id] : it.episodes.map(e => e.id);
// My List keys: 'movie:<tmdbId>', 'tv:<tmdbId>', or 'local:<itemId>' for files TMDB doesn't know.
const keyOf = it => it.meta?.tmdbId ? `${it.kind === 'series' ? 'tv' : 'movie'}:${it.meta.tmdbId}` : `local:${it.id}`;
const entryOf = it => state.mylist[keyOf(it)];
const inList = it => !!entryOf(it)?.want;
const filesWatched = it => videoIds(it).every(v => state.watched[v]);
const isWatched = it => filesWatched(it) || !!entryOf(it)?.seenAt;
const ownedByKey = () => new Map(items.map(i => [keyOf(i), i]));
function entryFromItem(it) {
  const m = it.meta || {};
  return { ...m, key: keyOf(it), kind: it.kind === 'series' ? 'tv' : 'movie', tmdbId: m.tmdbId || null, title: T(it), year: Y(it) || null };
}
// Add/update a My List entry; entries that are neither "want" nor "watched" are removed.
async function updateEntry(base, patch) {
  const cur = state.mylist[base.key] || { ...base, want: false, seenAt: null, addedAt: Date.now() };
  const e = { ...cur, ...patch };
  if (patch.want) e.addedAt = Date.now();
  state.mylist = (!e.want && !e.seenAt) ? await window.api.mylistRemove(e.key) : await window.api.mylistPut(e);
}
function quality(it) {
  const f = (it.file || it.episodes?.[0]?.file || '') + ' ' + (it.folder || '');
  const q = [];
  if (/2160p|\b4k\b|uhd/i.test(f)) q.push('4K'); else if (/1080p/i.test(f)) q.push('HD'); else if (/720p/i.test(f)) q.push('HD');
  if (/\bhdr(?:10\+?)?(?![a-z])|dolby[ ._-]?vision/i.test(f)) q.push('HDR'); // HDR, HDR10, HDR10+, DV
  if (/7\.1/.test(f)) q.push('7.1'); else if (/5\.1/.test(f)) q.push('5.1');
  return q;
}
function epLabel(e) { return `S${e.season}:E${e.episode}`; }
function epMeta(it, e) { return it.meta?.seasons?.[e.season]?.episodes?.[e.episode] || {}; }

// Where to continue: { videoId, ep, t, d, pct }
function resumeInfo(it) {
  if (it.kind === 'movie') {
    const p = state.progress[it.id];
    return { videoId: it.id, t: p?.t || 0, d: p?.d || 0, pct: p?.d ? p.t / p.d : 0, at: p?.at || 0 };
  }
  // Series: most recently touched episode; if finished, the next one.
  let last = null, lastAt = 0;
  for (const e of it.episodes) {
    const at = Math.max(state.progress[e.id]?.at || 0, state.watched[e.id] || 0);
    if (at > lastAt) { lastAt = at; last = e; }
  }
  let ep = last || it.episodes[0];
  if (last && state.watched[last.id] && !(state.progress[last.id]?.t > 0)) {
    const i = it.episodes.indexOf(last);
    ep = it.episodes.slice(i + 1).find(e => !state.watched[e.id]) || it.episodes.find(e => !state.watched[e.id]) || last;
  }
  const p = state.progress[ep.id];
  return { videoId: ep.id, ep, t: p?.t || 0, d: p?.d || 0, pct: p?.d ? p.t / p.d : 0, at: lastAt };
}
function inProgress(it) {
  const r = resumeInfo(it);
  if (it.kind === 'movie') return r.t > 30 && !state.watched[it.id];
  // A series counts once you've really watched something: 30 s of an episode, or a whole one.
  const started = it.episodes.some(e => state.watched[e.id] || state.progress[e.id]?.t > 30);
  return started && !isWatched(it);
}
// Where playback starts: the saved spot (a few seconds back), or the beginning.
// Finishing a video resets its saved spot to 0, so a re-watch that was stopped half-way resumes too.
function resumePoint(videoId) {
  const t = state.progress[videoId]?.t || 0;
  return t > 30 ? t - 3 : 0;
}

// ---------- rendering ----------
function card(it, wide = false, extra = '') {
  const m = it.meta;
  const r = resumeInfo(it);
  if (wide) {
    const pic = (r.ep && epMeta(it, r.ep).still) || m?.backdrop;
    const sub = r.ep ? `${epLabel(r.ep)} · ${esc(epMeta(it, r.ep).title || 'Episode ' + r.ep.episode)}` : (r.d ? `${fmt(r.d - r.t)} left` : '');
    return `<div class="card wide" data-open="${it.id}" data-resume="1" style="background-image:url('${img(pic)}');${pic ? '' : 'background:' + gradient(T(it))}">
      <div class="playico">${ICON.play.replace(/24/g, '48')}</div>
      <div class="label">${esc(T(it))}<small>${sub}</small></div>
      <div class="bar"><i style="width:${Math.round(r.pct * 100)}%"></i></div></div>`;
  }
  const poster = m?.poster;
  const bar = inProgress(it) && r.pct > 0 ? `<div class="bar"><i style="width:${Math.round(r.pct * 100)}%"></i></div>` : '';
  return `<div class="card" data-open="${it.id}" style="${poster ? `background-image:url('${img(poster)}')` : 'background:' + gradient(T(it))}">
    ${poster ? '' : `<div class="ph">${esc(T(it))}</div>`}
    ${isWatched(it) ? '<span class="tick">✓ Watched</span>' : ''}
    <div class="hover"><b>${esc(T(it))}</b>${m?.rating ? `<span>★ ${m.rating}</span> · ` : ''}${Y(it)}${it.kind === 'series' ? ` · ${it.episodes.length} ep` : ''}<br>${esc((m?.genres || []).slice(0, 3).join(' · '))}</div>
    ${extra}${bar}</div>`;
}

function row(title, list, wide = false) {
  if (!list.length) return '';
  return `<section class="row"><h2>${esc(title)}</h2>
    <button class="arrow l" data-scroll="-1">‹</button><button class="arrow r" data-scroll="1">›</button>
    <div class="track">${list.map(it => card(it, wide)).join('')}</div></section>`;
}

// ---------- rotating hero banner ----------
const HERO_COUNT = 7, HERO_MS = 9000;
const heroOrder = {};   // per tab: shuffled item ids, kept for the whole session
const heroIdx = {};     // per tab: current slide
let heroTimer = null, heroPaused = false;

function heroPicks(pool) {
  const withArt = pool.filter(i => i.meta?.backdrop);
  const unwatched = withArt.filter(i => !isWatched(i));
  const from = unwatched.length >= 3 ? unwatched : withArt.length ? withArt : pool.slice(0, 1);
  const ids = new Set(from.map(i => i.id));
  // Shuffle once per tab per session; drop titles that are no longer eligible, add new ones.
  let order = (heroOrder[tab] || []).filter(id => ids.has(id));
  const fresh = from.filter(i => !order.includes(i.id)).map(i => i.id).sort(() => Math.random() - 0.5);
  order = [...order, ...fresh];
  heroOrder[tab] = order;
  return order.slice(0, HERO_COUNT).map(byId);
}

function hero(pool) {
  const picks = heroPicks(pool);
  if (!picks.length) return '';
  const cur = (heroIdx[tab] || 0) % picks.length;
  const slides = picks.map((f, i) => {
    const m = f.meta || {};
    const r = resumeInfo(f);
    return `<div class="slide ${i === cur ? 'on' : ''}">
      <div class="bg" style="${m.backdrop ? `background-image:url('${img(m.backdrop)}')` : 'background:' + gradient(T(f))}"></div>
      <div class="in"><h1>${esc(T(f))}</h1>
        <div class="meta">${m.rating ? `<span class="match">★ ${m.rating}</span>` : ''}<span>${Y(f)}</span>${m.certification ? `<span class="badge">${esc(m.certification)}</span>` : ''}${quality(f).map(q => `<span class="badge">${q}</span>`).join('')}<span>${esc((m.genres || []).slice(0, 3).join(' · '))}</span></div>
        <p>${esc(m.overview || '')}</p>
        <div class="btns"><button class="btn play" data-play="${f.id}">${ICON.play} ${r.t > 30 ? 'Resume' : 'Play'}</button><button class="btn grey" data-open="${f.id}">${ICON.info} More Info</button></div>
      </div></div>`;
  }).join('');
  const dots = picks.length > 1 ? `<div class="dots">${picks.map((_, i) => `<button data-hero="${i}" class="${i === cur ? 'on' : ''}" title="${esc(T(picks[i]))}"><i></i></button>`).join('')}</div>` : '';
  return `<div class="hero" id="hero">${slides}${dots}</div>`;
}

function showHero(i) {
  const h = $('#hero');
  if (!h) return;
  const slides = h.querySelectorAll('.slide');
  i = (i + slides.length) % slides.length;
  heroIdx[tab] = i;
  slides.forEach((s, k) => s.classList.toggle('on', k === i));
  h.querySelectorAll('.dots button').forEach((d, k) => {
    d.classList.toggle('on', k === i);
    // restart the dot's progress fill
    const bar = d.querySelector('i'); bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = '';
  });
  startHeroTimer();
}

function startHeroTimer() {
  clearInterval(heroTimer);
  const h = $('#hero');
  if (!h || h.querySelectorAll('.slide').length < 2) return;
  h.style.setProperty('--hero-ms', HERO_MS + 'ms');
  heroTimer = setInterval(() => {
    // Hold still while you're reading it, a popup is open, a movie is playing, or the app is in the background.
    if (heroPaused || document.hidden || window.scrollY > window.innerHeight * 0.6
      || $('#modal').classList.contains('open') || $('#smodal').classList.contains('open') || $('#player').classList.contains('open')) return;
    showHero((heroIdx[tab] || 0) + 1);
  }, HERO_MS);
}

function setupHero() {
  const h = $('#hero');
  if (!h) { clearInterval(heroTimer); return; }
  h.querySelectorAll('.in').forEach(el => {
    el.addEventListener('mouseenter', () => { heroPaused = true; h.classList.add('paused'); });
    el.addEventListener('mouseleave', () => { heroPaused = false; h.classList.remove('paused'); showHero(heroIdx[tab] || 0); });
  });
  heroPaused = false;
  startHeroTimer();
}

function genreRows(pool, max = 6) {
  const counts = {};
  for (const it of pool) for (const g of it.meta?.genres || []) counts[g] = (counts[g] || 0) + 1;
  return Object.entries(counts).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, max)
    .map(([g]) => row(g, pool.filter(i => i.meta?.genres?.includes(g)))).join('');
}

function matchesQuery(it, q) {
  const m = it.meta || {};
  const hay = [T(it), it.title, m.originalTitle, Y(it), ...(m.genres || []), ...(m.cast || []), ...(m.director || [])].join(' ').toLowerCase();
  return q.split(/\s+/).every(w => hay.includes(w));
}

function render() {
  const app = $('#app');
  const sorted = [...items].sort((a, b) => T(a).localeCompare(T(b)));
  if (tab === 'list') { renderMyList(); return; } // works without any local files
  if (!items.length) { app.innerHTML = emptyLibrary(); return; }

  const pool = tab === 'home' ? sorted : sorted.filter(i => i.category === tab);

  // Search in Home/Movies/Series/Anime only looks at titles you have on disk, in that section.
  if (query) {
    const res = pool.filter(it => matchesQuery(it, query.toLowerCase()));
    const where = { home: 'your library', movie: 'your movies', series: 'your series', anime: 'your anime' }[tab];
    app.innerHTML = `<div class="rows flat"><div class="pagesub">Results for “${esc(query)}” in ${where}</div>${res.length ? `<div class="grid">${res.map(it => card(it)).join('')}</div>` : `<div class="empty">Nothing in ${where} matches. To find any movie or show and save it for later, search in <b>My List</b>.</div>`}</div>`;
    return;
  }

  if (!pool.length) {
    const what = { movie: 'movies', series: 'series', anime: 'anime' }[tab];
    app.innerHTML = `<div class="empty"><h2>No ${what} yet</h2>
      Add a folder in <b>Settings ⚙</b> and set its type to <b>${tab === 'movie' ? 'Movies' : tab === 'series' ? 'Series' : 'Anime'}</b> (or Auto).<br><br>
      ${tab === 'movie' ? '' : `Episodes are recognised from names like <code>S01E05</code> or <code>1x05</code>, for example:<br>
      <code>${['Series', 'Breaking Bad', 'Season 1', 'Breaking.Bad.S01E01.mkv'].join(navigator.userAgent.includes('Windows') ? '\\' : '/')}</code><br>
      For anime folders, names like <code>[Group] Show - 05 [1080p].mkv</code> also work.<br><br>`}
      Anime films (e.g. Studio Ghibli) found in a movie folder appear here automatically.</div>`;
    return;
  }

  const cont = pool.filter(inProgress).sort((a, b) => resumeInfo(b).at - resumeInfo(a).at);
  const mylist = pool.filter(i => inList(i) && !isWatched(i)).sort((a, b) => entryOf(b).addedAt - entryOf(a).addedAt);
  const recent = [...pool].sort((a, b) => b.added - a.added).slice(0, 20);
  const top = pool.filter(i => i.meta?.rating).sort((a, b) => b.meta.rating - a.meta.rating).slice(0, 20);
  const again = pool.filter(isWatched);
  const unwatched = pool.filter(i => !isWatched(i) && !inProgress(i));

  let h = hero(pool) + `<div class="rows">`;
  h += row('Continue Watching', cont, true);
  h += row('My List', mylist);
  h += row('Recently Added', recent);
  if (tab === 'home') {
    h += row('Movies', pool.filter(i => i.category === 'movie'));
    h += row('Series', pool.filter(i => i.category === 'series'));
    h += row('Anime', pool.filter(i => i.category === 'anime'));
  }
  h += row('Top Rated', top);
  h += row("Haven't Watched Yet", unwatched);
  h += genreRows(pool);
  h += row('Watch It Again', again);
  if (tab !== 'home') h += row('All ' + ({ movie: 'Movies', series: 'Series', anime: 'Anime' }[tab]), pool);
  h += '</div>';
  app.innerHTML = h;
  setupHero();
}

// ---------- My List (Letterboxd-style: any movie or show, owned or not) ----------
let listView = 'want';
let remote = { query: '', results: null, error: null };

function entryCard(e, owned) {
  if (owned) return card(owned, false, '<span class="libtag">In library</span>');
  const poster = e.posterUrl || (e.poster ? img(e.poster) : '');
  const seen = !!e.seenAt, want = !!e.want;
  return `<div class="card" data-remote="${e.key}" style="${poster ? `background-image:url('${poster}')` : 'background:' + gradient(e.title)}">
    ${poster ? '' : `<div class="ph">${esc(e.title)}</div>`}
    ${seen ? '<span class="tick">✓ Watched</span>' : ''}
    <div class="hover"><b>${esc(e.title)}</b>${e.rating ? `<span>★ ${e.rating}</span> · ` : ''}${e.year || ''}${e.kind === 'tv' ? ' · Show' : ''}
      <div class="quick"><button data-qwant="${e.key}" class="${want ? 'on' : ''}" title="${want ? 'Remove from Want to Watch' : 'Want to watch'}">${want ? ICON.check : ICON.plus}</button>
      <button data-qseen="${e.key}" class="${seen ? 'on' : ''}" title="${seen ? 'Mark as not watched' : 'Mark as watched'}">${seen ? ICON.eyeOn : ICON.eye}</button></div></div></div>`;
}

function renderMyList() {
  const app = $('#app');
  const owned = ownedByKey();
  const entries = Object.values(state.mylist);
  // Want to watch: saved titles you haven't watched yet.
  const want = entries.filter(e => e.want && !(owned.get(e.key) ? isWatched(owned.get(e.key)) : e.seenAt))
    .sort((a, b) => b.addedAt - a.addedAt);
  // Watched: titles marked watched + library titles you've finished.
  const seenMap = new Map();
  for (const e of entries) if (e.seenAt) seenMap.set(e.key, { e, at: e.seenAt });
  for (const it of items) if (filesWatched(it)) {
    const k = keyOf(it);
    const at = Math.max(...videoIds(it).map(v => state.watched[v] || 0));
    if (!seenMap.has(k) || seenMap.get(k).at < at) seenMap.set(k, { e: state.mylist[k] || entryFromItem(it), at });
  }
  const seen = [...seenMap.values()].sort((a, b) => b.at - a.at).map(x => x.e);

  let h = `<div class="rows flat"><div class="listhead"><div class="pagetitle">My List</div>
    <div class="seg"><button data-lv="want" class="${listView === 'want' && !query ? 'on' : ''}">Want to Watch <span>${want.length}</span></button><button data-lv="seen" class="${listView === 'seen' && !query ? 'on' : ''}">Watched <span>${seen.length}</span></button></div></div>`;

  if (query) {
    if (!settings.apiKey) h += '<div class="empty">Add your TMDB key in Settings to search all movies and shows.</div>';
    else if (remote.query !== query) { h += '<div class="pagesub">Searching…</div>'; searchRemote(query); }
    else if (remote.error) h += `<div class="empty">${esc(remote.error)}</div>`;
    else if (!remote.results.length) h += `<div class="empty">No movies or shows found for “${esc(query)}”.</div>`;
    else h += `<div class="pagesub">All movies & shows matching “${esc(query)}” — press <b>+</b> to want to watch, <b>👁</b> if you've seen it</div>
      <div class="grid">${remote.results.map(r => entryCard({ ...r, ...(state.mylist[r.key] || {}), posterUrl: r.posterUrl }, owned.get(r.key))).join('')}</div>`;
  } else {
    const list = listView === 'want' ? want : seen;
    h += list.length ? `<div class="grid">${list.map(e => entryCard(e, owned.get(e.key))).join('')}</div>`
      : `<div class="empty">${listView === 'want'
        ? 'Nothing here yet. Use the search box above to find <b>any</b> movie or show — even ones you don\'t have — and press <b>+</b> to save it.'
        : 'Movies you finish in AnyFlix appear here automatically. You can also search for anything you\'ve watched elsewhere and mark it watched.'}</div>`;
  }
  app.innerHTML = h + '</div>';
}

let searchSeq = 0;
async function searchRemote(q) {
  const seq = ++searchSeq;
  try {
    const results = await window.api.remoteSearch(q);
    if (seq !== searchSeq) return;
    remote = { query: q, results, error: null };
  } catch (e) {
    if (seq !== searchSeq) return;
    remote = { query: q, results: [], error: e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
  }
  if (tab === 'list' && query === q) renderMyList();
}

// Full entry for a TMDB title: saved one, or fetched (and cached) on demand.
async function fullEntry(key) {
  const saved = state.mylist[key];
  if (saved && (saved.poster !== undefined || key.startsWith('local:'))) return saved;
  const [kind, id] = key.split(':');
  return window.api.remoteDetails(kind, +id);
}

let openRemoteKey = null;
async function openRemote(key) {
  const owned = ownedByKey().get(key);
  if (owned) { openDetails(owned.id); return; }
  openRemoteKey = key;
  const hit = remote.results?.find(r => r.key === key);
  if (!state.mylist[key]) {
    $('#box').innerHTML = `<button class="x" data-close>✕</button><div class="top" style="${hit?.posterUrl ? '' : 'background:' + gradient(hit?.title || key)}"><div><h1>${esc(hit?.title || '')}</h1></div></div><div class="dbody"><div class="hint">Loading…</div></div>`;
    $('#modal').classList.add('open');
    document.body.classList.add('noscroll');
  }
  let e;
  try { e = { ...(await fullEntry(key)), ...(state.mylist[key] || {}) }; }
  catch (err) { $('#box .dbody').innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (openRemoteKey !== key) return;
  const want = !!state.mylist[key]?.want, seen = !!state.mylist[key]?.seenAt;
  $('#box').innerHTML = `<button class="x" data-close>✕</button>
    <div class="top" style="background-image:url('${img(e.backdrop)}');${e.backdrop ? '' : 'background:' + gradient(e.title)}">
      <div><h1>${esc(e.title)}</h1>
      <div class="btns"><button class="btn ${want ? 'grey' : 'play'}" data-rwant="${key}">${want ? ICON.check + ' In Want to Watch' : ICON.plus + ' Want to Watch'}</button>
        <button class="btn grey" data-rseen="${key}">${seen ? ICON.eyeOn + ' Watched' : ICON.eye + ' Mark as Watched'}</button></div></div></div>
    <div class="dbody"><div>
      <div class="meta">${e.rating ? `<span class="match">★ ${e.rating}</span>` : ''}<span>${e.year || ''}</span>${e.certification ? `<span class="badge">${esc(e.certification)}</span>` : ''}${e.kind === 'movie' && e.runtime ? `<span>${Math.floor(e.runtime / 60)}h ${e.runtime % 60}m</span>` : ''}${e.kind === 'tv' ? '<span class="badge">Show</span>' : ''}<span class="badge dim">Not in your library</span></div>
      ${e.tagline ? `<div class="tagline" style="margin-top:14px">${esc(e.tagline)}</div>` : ''}
      <p style="margin-top:${e.tagline ? 0 : 14}px">${esc(e.overview || '')}</p>
      ${seen ? `<div class="hint" style="margin-top:14px">Watched ${new Date(e.seenAt).toLocaleDateString()}</div>` : ''}
    </div>
    <div class="side">
      ${e.cast?.length ? `Cast: <span>${esc(e.cast.slice(0, 5).join(', '))}</span><br>` : ''}
      ${e.director?.length ? `Director: <span>${esc(e.director.join(', '))}</span><br>` : ''}
      ${e.creators?.length ? `Created by: <span>${esc(e.creators.join(', '))}</span><br>` : ''}
      ${e.genres?.length ? `Genres: <span>${esc(e.genres.join(', '))}</span>` : ''}
    </div></div>`;
  $('#modal').classList.add('open');
  document.body.classList.add('noscroll');
}

// Toggle want/watched for any key (owned or not).
async function toggleWant(key) {
  const owned = ownedByKey().get(key);
  const base = owned ? entryFromItem(owned) : await fullEntry(key);
  await updateEntry(base, { want: !state.mylist[key]?.want });
}
async function toggleSeen(key) {
  const owned = ownedByKey().get(key);
  if (owned) {
    const on = !isWatched(owned);
    state = { ...(await window.api.setWatched(videoIds(owned), on)), mylist: state.mylist };
    if (on && state.mylist[key]) await updateEntry(state.mylist[key], { seenAt: Date.now(), want: false });
    else if (!on && state.mylist[key]) await updateEntry(state.mylist[key], { seenAt: null });
    return;
  }
  const base = await fullEntry(key);
  const seen = !!state.mylist[key]?.seenAt;
  await updateEntry(base, seen ? { seenAt: null } : { seenAt: Date.now(), want: false });
}

function emptyLibrary() {
  return `<div class="empty"><h2>Welcome to AnyFlix</h2>
    Open <b>Settings ⚙</b> to add your movie folders and your free TMDB key (for posters and descriptions), then press <b>Scan library</b>.</div>`;
}

// ---------- details modal ----------
let openId = null, openSeason = null;
async function openDetails(id) {
  const it = byId(id);
  if (!it) return;
  if (openId !== id) openSeason = null;
  openId = id;
  const m = it.meta || {};
  const r = resumeInfo(it);
  const listed = inList(it);
  const watched = isWatched(it);
  const key = keyOf(it);
  let playLabel = r.t > 30 ? 'Resume' : 'Play';
  if (r.ep) playLabel += ` ${epLabel(r.ep)}`;

  // Subtitle choice for movies (series pick per episode in the player).
  let subHtml = '';
  if (it.kind === 'movie') {
    const subs = await window.api.subsList(it.id);
    if (openId !== id) return; // closed (or another title opened) while we were looking
    const pref = currentSubPref(it, subs);
    subHtml = `<div class="subpick">💬 Subtitles
      <select id="dSub" data-item="${id}"><option value="Off">Off</option>${subs.map(s => `<option ${s.label === pref ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}<option value="__add">+ Add subtitle file…</option></select>
      ${subs.length ? '' : '<span style="color:#777">No subtitle files found next to this movie</span>'}</div>`;
  }

  let eps = '';
  if (it.kind === 'series') {
    const seasons = [...new Set(it.episodes.map(e => e.season))];
    openSeason ??= r.ep?.season ?? seasons[0];
    eps = `<div class="eps"><div class="epshead"><h3>Episodes</h3>
      ${seasons.length > 1 ? `<select id="dSeason">${seasons.map(s => `<option value="${s}" ${s === openSeason ? 'selected' : ''}>${esc(m.seasons?.[s]?.name || 'Season ' + s)}</option>`).join('')}</select>` : `<span style="color:#bbb">${esc(m.seasons?.[openSeason]?.name || 'Season ' + openSeason)}</span>`}</div>
      ${it.episodes.filter(e => e.season === openSeason).map(e => episodeRow(it, e, r.ep?.id === e.id)).join('')}</div>`;
  }

  $('#box').innerHTML = `<button class="x" data-close>✕</button>
    <div class="top" style="background-image:url('${img(m.backdrop)}');${m.backdrop ? '' : 'background:' + gradient(T(it))}">
      <div><h1>${esc(T(it))}</h1>
      <div class="btns"><button class="btn play" data-play="${id}">${ICON.play} ${playLabel}</button>
        <button class="btn round" data-list="${key}" data-item="${id}" title="${listed ? 'Remove from Want to Watch' : 'Add to Want to Watch'}">${listed ? ICON.check : ICON.plus}</button>
        <button class="btn round ${watched ? 'on' : ''}" data-watched="${key}" data-item="${id}" title="${watched ? 'Mark as not watched' : 'Mark as watched'}">${watched ? ICON.eyeOn : ICON.eye}</button></div></div></div>
    <div class="dbody"><div>
      <div class="meta">${m.rating ? `<span class="match">★ ${m.rating}</span>` : ''}<span>${Y(it)}</span>${m.certification ? `<span class="badge">${esc(m.certification)}</span>` : ''}${it.kind === 'movie' && m.runtime ? `<span>${Math.floor(m.runtime / 60)}h ${m.runtime % 60}m</span>` : ''}${it.kind === 'series' ? `<span>${it.episodes.length} episodes</span>` : ''}${quality(it).map(q => `<span class="badge">${q}</span>`).join('')}${watched ? '<span class="badge" style="border-color:var(--green);color:var(--green)">Watched</span>' : ''}</div>
      ${m.tagline ? `<div class="tagline" style="margin-top:14px">${esc(m.tagline)}</div>` : ''}
      <p style="margin-top:${m.tagline ? 0 : 14}px">${esc(m.overview || (it.meta ? '' : 'No description yet. Add your TMDB key in Settings, or use “Fix info” below.'))}</p>
      ${subHtml}
      <div class="tools"><button class="linkbtn" data-fix="${id}">✎ Fix info / wrong movie?</button><button class="linkbtn" data-folder="${r.videoId}">📁 Show file</button></div>
    </div>
    <div class="side">
      ${m.cast?.length ? `Cast: <span>${esc(m.cast.slice(0, 5).join(', '))}</span><br>` : ''}
      ${m.director?.length ? `Director: <span>${esc(m.director.join(', '))}</span><br>` : ''}
      ${m.creators?.length ? `Created by: <span>${esc(m.creators.join(', '))}</span><br>` : ''}
      ${m.genres?.length ? `Genres: <span>${esc(m.genres.join(', '))}</span><br>` : ''}
      Section: <span>${{ movie: 'Movies', series: 'Series', anime: 'Anime' }[it.category]}</span>
    </div>${eps}</div>`;
  $('#modal').classList.add('open');
  document.body.classList.add('noscroll');
}

function episodeRow(it, e, current) {
  const em = epMeta(it, e);
  const p = state.progress[e.id];
  const pct = state.watched[e.id] ? 1 : p?.d ? p.t / p.d : 0;
  const mins = em.runtime || (p?.d ? Math.round(p.d / 60) : null);
  return `<div class="ep ${current ? 'current' : ''}" data-playep="${it.id}" data-ep="${e.id}">
    <div class="n">${e.episode}</div>
    <div class="t" style="background-image:url('${img(em.still || it.meta?.backdrop)}')">${pct ? `<div class="bar"><i style="width:${Math.round(pct * 100)}%"></i></div>` : ''}</div>
    <div><b><span>${esc(em.title || 'Episode ' + e.episode)}${state.watched[e.id] ? ' ✓' : ''}</span><em>${mins ? mins + 'm' : ''}</em></b><p>${esc(em.overview || '')}</p></div></div>`;
}

function closeModal() {
  $('#modal').classList.remove('open');
  document.body.classList.remove('noscroll');
  openId = null;
  openRemoteKey = null; // a slow TMDB reply must not reopen it
}

// ---------- fix match ----------
async function openFix(id) {
  const it = byId(id);
  if (!settings.apiKey) { openSettings('Add your TMDB key first to look up titles.'); return; }
  $('#sbox').innerHTML = `<button class="x" data-sclose>✕</button><h2>Find the right ${it.kind === 'series' ? 'show' : 'movie'}</h2>
    <div class="hint">File: ${esc(it.file || it.folder)}</div>
    <div class="field" style="margin-top:14px"><input class="input" id="fixQ" value="${esc(it.title)}"><button class="btn red" id="fixGo">Search</button></div>
    <div class="match-list" id="fixList"></div>`;
  $('#smodal').classList.add('open');
  const go = async () => {
    $('#fixList').innerHTML = '<div class="hint">Searching…</div>';
    try {
      const res = await window.api.tmdbSearch(it.kind, $('#fixQ').value);
      $('#fixList').innerHTML = res.length ? res.map(r => `<div class="match-item" data-apply="${r.tmdbId}">${r.poster ? `<img src="${r.poster}">` : '<div class="noimg"></div>'}<div><b>${esc(r.title)}</b> <span style="color:#999">${r.year}</span><p>${esc(r.overview)}</p></div></div>`).join('') : '<div class="hint">Nothing found. Try a different spelling.</div>';
    } catch (e) { $('#fixList').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  };
  $('#fixGo').onclick = go;
  $('#fixQ').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#fixList').onclick = async e => {
    const el = e.target.closest('[data-apply]');
    if (!el) return;
    const list = $('#fixList');
    list.innerHTML = '<div class="hint">Downloading info…</div>';
    // Closed (or replaced by Settings) while TMDB was answering: apply quietly, don't pop windows up.
    const stillOpen = () => $('#smodal').classList.contains('open') && $('#fixList') === list;
    try {
      const r = await window.api.tmdbApply(id, +el.dataset.apply);
      items = r.library; state.mylist = r.mylist;
    } catch (err) { if (stillOpen()) list.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
    const show = stillOpen();
    if (show) $('#smodal').classList.remove('open');
    render();
    if (show && !$('#player').classList.contains('open')) openDetails(id);
  };
  go();
}

// ---------- settings ----------
function openSettings(msg) {
  const folders = settings.folders.map(f => ({ ...f }));
  const draw = () => {
    $('#sbox').innerHTML = `<button class="x" data-sclose>✕</button><h2>Settings</h2>
      ${msg ? `<div class="err" style="margin-bottom:12px">${esc(msg)}</div>` : ''}
      <h3>TMDB API key</h3>
      <div class="field"><input class="input" id="sKey" type="password" placeholder="Paste your API key (v3) or Read Access Token" value="${esc(settings.apiKey)}" spellcheck="false"><button class="btn grey" id="sShow" style="padding:8px 14px;font-size:14px">Show</button></div>
      <div class="hint">Free key for posters, descriptions and cast:<ol>
        <li>Create an account at themoviedb.org and confirm your email.</li>
        <li>Avatar → Settings → API → Create → Developer, accept the terms.</li>
        <li>Fill in the form (app name “AnyFlix”, URL http://localhost, personal use).</li>
        <li>Copy the <b>API Key</b> and paste it above.</li></ol></div>
      <h3>Library folders</h3>
      <div id="sFolders">${folders.map((f, i) => `<div class="folder"><div class="path" title="${esc(f.path)}">${esc(f.path)}</div>
        <select data-ftype="${i}">${[['auto', 'Auto'], ['movie', 'Movies'], ['series', 'Series'], ['anime', 'Anime']].map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button data-fdel="${i}" title="Remove">✕</button></div>`).join('') || '<div class="hint">No folders yet.</div>'}</div>
      <button class="btn grey" id="sAdd" style="font-size:14px;padding:8px 16px">+ Add folder</button>
      <div class="hint"><b>Auto</b> detects movies and episodes (S01E01) by itself and puts Japanese animation in Anime. Pick <b>Anime</b> for a folder of anime series so episodes like “Show - 05” are grouped.</div>
      <h3>Updates</h3>
      <div class="uprow"><span style="color:#ccc">AnyFlix version <b id="sVer">${esc(appVersion)}</b></span>
        <button class="btn grey" id="sUpd" style="font-size:14px;padding:0 16px;height:36px">Check for updates</button><span class="hint" id="sUpdMsg" style="margin:0"></span></div>
      <label class="check"><input type="checkbox" id="sAuto" ${settings.autoUpdate === false ? '' : 'checked'}> Check for updates when AnyFlix starts</label>
      <div id="sMsg"></div>
      <div class="btns" style="margin-top:26px"><button class="btn red" id="sSave">Save & scan library</button><button class="btn grey" id="sRefetch" title="Download posters and descriptions again for everything">Refresh all info</button></div>`;
  };
  draw();
  $('#smodal').classList.add('open');
  const sbox = $('#sbox');
  sbox.onclick = async e => {
    const t = e.target;
    if (t.id === 'sShow') { const k = $('#sKey'); k.type = k.type === 'password' ? 'text' : 'password'; t.textContent = k.type === 'password' ? 'Show' : 'Hide'; }
    if (t.id === 'sUpd') {
      t.disabled = true;
      $('#sUpdMsg').textContent = 'Checking…';
      const r = await window.api.checkUpdate();
      t.disabled = false;
      if (r.status === 'available') { $('#sUpdMsg').textContent = `Version ${r.version} is available`; showUpdate(r); }
      else if (r.status === 'latest') $('#sUpdMsg').textContent = '✓ You have the latest version';
      else if (r.status === 'dev') $('#sUpdMsg').textContent = 'Updates only work in the installed app';
      else $('#sUpdMsg').innerHTML = `<span class="err" style="margin:0">Couldn't check: ${esc(r.message)}</span>`;
    }
    // Only the checkbox's own setting is sent, so it can't overwrite folders with an old copy.
    if (t.id === 'sAuto') { settings.autoUpdate = t.checked; window.api.saveSettings({ autoUpdate: t.checked }); }
    if (t.id === 'sAdd') { const p = await window.api.pickFolder(); if (p) { const key = $('#sKey').value; folders.push({ path: p, type: 'auto' }); draw(); $('#sKey').value = key; } }
    if (t.dataset.fdel) { const key = $('#sKey').value; folders.splice(+t.dataset.fdel, 1); draw(); $('#sKey').value = key; }
    if (t.id === 'sSave' || t.id === 'sRefetch') {
      // Testing the key takes a moment: block a second click from saving/scanning twice.
      const btns = [$('#sSave'), $('#sRefetch')];
      if (btns.some(b => b.disabled)) return;
      btns.forEach(b => { b.disabled = true; });
      $('#sMsg').innerHTML = '<div class="hint">Checking…</div>';
      let r;
      try { r = await window.api.saveSettings({ apiKey: $('#sKey').value.trim(), folders }); }
      finally { btns.forEach(b => { b.disabled = false; }); }
      if (r.settings) settings = r.settings; // folders are saved even when the key is rejected
      if (!r.ok) { $('#sMsg').innerHTML = `<div class="err">${esc(r.error)}</div>`; return; }
      settings = r.settings;
      $('#smodal').classList.remove('open');
      scan({ refetch: t.id === 'sRefetch' });
    }
  };
  sbox.onchange = e => { if (e.target.dataset.ftype) folders[+e.target.dataset.ftype].type = e.target.value; };
}

// ---------- updates ----------
let appVersion = '';
let pendingUpdate = null;

// Release notes come from GitHub as HTML; keep only harmless formatting.
function cleanNotes(html) {
  if (!/<[a-z][\s\S]*>/i.test(html)) return mdLite(html);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,form,input,button,link,meta,video,audio').forEach(n => n.remove());
  doc.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'style' || ((n === 'href' || n === 'src') && !/^https:\/\//i.test(a.value))) el.removeAttribute(a.name);
    }
  });
  return doc.body.innerHTML;
}
// Minimal Markdown for plain-text notes: headings, bullets, **bold**, `code`.
function mdLite(text) {
  const inline = s => esc(s)
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
  let out = '', inList = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    const li = line.match(/^\s*[-*]\s+(.*)/), h = line.match(/^(#{1,3})\s+(.*)/);
    if (li) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${inline(li[1])}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    if (h) out += `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`;
    else if (line.trim()) out += `<p>${inline(line)}</p>`;
  }
  return out + (inList ? '</ul>' : '');
}

function showUpdate(u) {
  pendingUpdate = u;
  $('#uTitle').textContent = `AnyFlix ${u.version} is available for download (you have ${u.current}).`;
  $('#uLink').onclick = e => { e.preventDefault(); window.api.openExternal(u.url); };
  const notes = u.notes?.length ? u.notes : [{ version: u.version, note: 'No release notes.' }];
  $('#uNotes').innerHTML = `<h2>Changes since ${esc(u.current)}</h2>` +
    notes.map(n => (notes.length > 1 ? `<div class="ver">Version ${esc(n.version)}</div>` : '') + cleanNotes(n.note)).join('');
  $('#uNotes').querySelectorAll('a').forEach(a => a.onclick = e => { e.preventDefault(); if (a.href) window.api.openExternal(a.href); });
  $('#uFoot').innerHTML = `<div class="q">Would you like to download this update?</div>
    <div class="ubtns"><button class="ubtn primary" id="uYes">Yes</button><button class="ubtn" id="uLater">Remind Me Later</button><button class="ubtn" id="uSkip">Skip This Version</button></div>`;
  $('#umodal').classList.add('open');
}
function closeUpdate() { $('#umodal').classList.remove('open'); }

$('#umodal').addEventListener('click', async e => {
  const t = e.target;
  if (t.closest('[data-uclose]') || t.id === 'uLater' || t.id === 'umodal') {
    // While downloading, closing just hides the window; the download continues.
    closeUpdate(); return;
  }
  if (t.id === 'uSkip') { await window.api.skipUpdate(pendingUpdate.version); closeUpdate(); toast(`Version ${esc(pendingUpdate.version)} skipped. You can still update from Settings.`, null, 5000); return; }
  if (t.id === 'uYes') {
    $('#uFoot').innerHTML = `<div class="q">Downloading AnyFlix ${esc(pendingUpdate.version)}…</div><div class="uprog"><i id="uBar"></i></div>
      <div class="ubtns" style="justify-content:space-between;align-items:center"><span class="ustat" id="uStat">Starting…</span><button class="ubtn" data-uclose>Hide</button></div>`;
    window.api.downloadUpdate().catch(() => {});
    return;
  }
  if (t.id === 'uInstall') { $('#uFoot').innerHTML = '<div class="q">Restarting to install…</div>'; window.api.installUpdate(); }
});
const mb = b => (b / 1048576).toFixed(1);
window.api.onUpdateProgress(p => {
  const bar = $('#uBar'); if (!bar) return;
  bar.style.width = p.percent.toFixed(1) + '%';
  $('#uStat').textContent = `${Math.floor(p.percent)}% · ${mb(p.transferred)} / ${mb(p.total)} MB · ${mb(p.bytesPerSecond)} MB/s`;
});
window.api.onUpdateDownloaded(d => {
  $('#uFoot').innerHTML = `<div class="q">AnyFlix ${esc(d.version)} is ready. Restart now to install it? (Otherwise it installs when you close AnyFlix.)</div>
    <div class="ubtns"><button class="ubtn primary" id="uInstall">Restart now</button><button class="ubtn" data-uclose>Later</button></div>`;
  if (!$('#umodal').classList.contains('open')) toast(`Update ${esc(d.version)} downloaded — it will install when you close AnyFlix.`, null, 8000);
});
window.api.onUpdateError(err => {
  if (!$('#uBar')) return; // not a download we started (checks report their own errors)
  $('#uFoot').innerHTML = `<div class="q err">Download failed: ${esc(err.message)}</div><div class="ubtns"><button class="ubtn primary" id="uYes">Try again</button><button class="ubtn" data-uclose>Close</button></div>`;
  // The window may be hidden ("Hide" during the download): say so where it can be seen.
  if (!$('#umodal').classList.contains('open')) toast(`Update download failed: ${esc(err.message)}. Try again from Settings.`, null, 8000);
});
window.api.onUpdateAvailable(u => {
  // Don't interrupt a movie: wait until the player is closed.
  const tryShow = () => { if ($('#player').classList.contains('open')) setTimeout(tryShow, 5000); else showUpdate(u); };
  tryShow();
});

// ---------- scanning ----------
let scanError = null;
async function scan(opts = {}) {
  scanError = null;
  toast('Scanning your folders…', 0);
  items = await window.api.scan(opts);
  render();
  if (scanError) { toast(esc(scanError), null, 10000); return; } // e.g. TMDB rejected the key: don't hide that
  const missing = items.filter(i => !i.meta).length;
  toast(settings.apiKey ? `Library ready: ${items.length} titles${missing ? ` (${missing} without info — use “Fix info”)` : ''}` : `Found ${items.length} titles. Add a TMDB key in Settings for posters.`, null, 6000);
}
window.api.onScan(p => {
  if (p.phase === 'meta') { toast(`Getting posters & info… ${p.done}/${p.total}<br><small style="color:#aaa">${esc(p.title)}</small>`, p.done / p.total); scanToast = true; }
  if (p.phase === 'error') { scanError = p.message; toast(esc(p.message), null, 10000); }
});

let toastTimer, scanToast = false; // scanToast: the toast on screen is scan progress
function toast(html, progress = null, hideAfter = 0) {
  scanToast = false;
  const t = $('#toast');
  t.innerHTML = html + (progress !== null ? `<div class="pbar"><i style="width:${Math.round(progress * 100)}%"></i></div>` : '');
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (hideAfter) toastTimer = setTimeout(() => t.classList.remove('show'), hideAfter);
}

// ---------- subtitles preference ----------
function currentSubPref(it, subs) {
  const saved = state.subPref[it.id];
  if (saved === 'Off') return 'Off';
  if (saved && subs.some(s => s.label === saved)) return saved;
  const lastLang = state.lastSubLang;
  if (lastLang === 'Off') return 'Off';
  const byLang = subs.find(s => s.lang && s.lang === lastLang);
  return (byLang || subs[0])?.label || 'Off';
}

// ---------- player ----------
const video = $('#video');
const P = {
  item: null, ep: null, videoId: null,
  mode: 'direct', offset: 0, duration: 0,   // transcode mode: stream starts at `offset`
  cues: [], subs: [], subLabel: 'Off', lastCue: -1,
  saveTimer: null, idleTimer: null, nextTimer: null,
};
const pos = () => P.mode === 'direct' ? video.currentTime : P.offset + video.currentTime;
// video.duration can be NaN (not loaded yet) or Infinity (some streams): fall back to ffmpeg's number.
const dur = () => {
  const d = P.mode === 'direct' && isFinite(video.duration) && video.duration > 0 ? video.duration : P.duration;
  return isFinite(d) ? d : 0;
};

async function play(itemId, episodeId) {
  const it = byId(itemId);
  if (!it) return;
  let ep = null, videoId = it.id;
  if (it.kind === 'series') {
    // The episode may have vanished in a background rescan while the details window was open.
    ep = (episodeId && it.episodes.find(e => e.id === episodeId)) || resumeInfo(it).ep;
    if (!ep) { toast('This episode is no longer in your library.', null, 4000); return; }
    videoId = ep.id;
  }
  cancelNextUp();
  closeModal();
  Object.assign(P, { item: it, ep, videoId, mode: 'direct', offset: 0, duration: 0, cues: [], lastCue: -1, tracks: null, audio: 0, directFailed: false });
  $('#pTitle').innerHTML = esc(T(it)) + (ep ? `<small>${epLabel(ep)} “${esc(epMeta(it, ep).title || 'Episode ' + ep.episode)}”</small>` : '');
  $('#pNext').hidden = !nextEpisode();
  $('#pEps').hidden = it.kind !== 'series';
  $('#nextUp').classList.remove('on');
  $('#pMenu').classList.remove('open');
  $('#subs').innerHTML = '';
  $('#player').classList.add('open');
  document.body.classList.add('noscroll');
  window.api.setFullscreen(true);
  spinner(true);
  wake();

  const startAt = resumePoint(videoId); // same rule as the "Resume" button
  video.volume = state.volume ?? 1;
  video.muted = !!state.muted;
  setSource('direct', startAt);

  // Duration + the file's audio tracks. Chromium plays H.264/HEVC video fine but has no decoder for
  // AC-3 / E-AC-3 / DTS / TrueHD audio: such tracks would play silently, so syncAudio converts them.
  window.api.probe(videoId).then(info => {
    if (!info || P.videoId !== videoId) return;
    P.duration = info.duration;
    P.tracks = info.audio;
    P.audio = preferredAudio(it, info.audio);
    // Already converting (the video failed before the track list arrived): that stream has the
    // first track, so restart it with the chosen one.
    if (P.mode === 'transcode' && P.srcAudio !== P.audio) { spinner(true); setSource('transcode', pos()); }
    syncAudio();
    refreshMenu();
  });

  // Started before any await, so closing the player while subtitles load can't leave it running.
  clearInterval(P.saveTimer);
  P.saveTimer = setInterval(saveProgress, 5000);

  // Subtitles
  P.subs = await window.api.subsList(videoId);
  if (P.videoId !== videoId) return; // closed, or switched to another video meanwhile
  await selectSub(currentSubPref(it, P.subs), false);
}

// Audio codecs Chromium decodes itself (no ALAC, AC-3, DTS, TrueHD).
const PLAYABLE_AUDIO = /^(aac|mp3|mp2|opus|vorbis|flac|pcm_\w+)$/;
const audioPlayable = t => !t || PLAYABLE_AUDIO.test(t.codec);
const defaultAudio = tracks => Math.max(0, tracks.findIndex(t => t.default));

// The track picked last time for this title (matched by language too, since another episode
// may list its tracks in a different order), else the file's default track.
function preferredAudio(it, tracks) {
  const saved = state.audioPref?.[it.id];
  if (saved) {
    if (tracks[saved.i] && (tracks[saved.i].lang || null) === saved.lang) return saved.i;
    const byLang = saved.lang ? tracks.findIndex(t => t.lang === saved.lang) : -1;
    if (byLang >= 0) return byLang;
  }
  return defaultAudio(tracks);
}

// Direct play: turn on the chosen track through video.audioTracks. Returns false when the
// browser doesn't list the file's tracks (then only ffmpeg can pick another track).
// Chromium leaves out tracks it can't decode (AC-3, DTS…), so its list holds only the playable ones, in file order.
function applyAudioDirect(i) {
  const list = video.audioTracks;
  if (!list || !audioPlayable(P.tracks[i])) return false;
  let k;
  if (list.length === P.tracks.length) k = i;
  else if (list.length === P.tracks.filter(audioPlayable).length) k = P.tracks.slice(0, i).filter(audioPlayable).length;
  else return false;
  for (let j = 0; j < list.length; j++) if (j !== k) list[j].enabled = false;
  list[k].enabled = true;
  return true;
}

// Make what's playing match P.audio. Called once both the file and its track list are known.
function syncAudio() {
  if (P.mode !== 'direct' || !P.tracks?.length || video.readyState < 1) return;
  const t = P.tracks[P.audio];
  if (!audioPlayable(t)) { fallbackToTranscode(`its ${t.codec.toUpperCase()} audio can't play directly`, false); return; }
  if (!applyAudioDirect(P.audio) && P.audio !== defaultAudio(P.tracks)) fallbackToTranscode('this audio track has to be converted', false);
}

function selectAudio(i) {
  if (!P.tracks?.[i] || i === P.audio) return;
  P.audio = i;
  state.audioPref ||= {};
  state.audioPref[P.item.id] = { i, lang: P.tracks[i].lang || null };
  window.api.setPref('audioPref', state.audioPref);
  showMsg('Audio: ' + trackName(P.tracks[i], i), 1500);
  const t = P.tracks[i];
  if (P.mode === 'direct') {
    if (audioPlayable(t) && applyAudioDirect(i)) return;
    fallbackToTranscode(audioPlayable(t) ? 'this audio track has to be converted' : `its ${t.codec.toUpperCase()} audio can't play directly`, false);
    return;
  }
  // Converting only because of the old track's audio: this one may play directly again (full quality).
  const at = pos();
  spinner(true);
  setSource(!P.directFailed && audioPlayable(t) ? 'direct' : 'transcode', at);
}

const langNames = new Intl.DisplayNames(['en'], { type: 'language' });
const langName = code => { try { return code ? langNames.of(code) : null; } catch { return code; } };
function trackName(t, i) {
  const lang = langName(t.lang);
  if (t.title && lang && !t.title.toLowerCase().includes(lang.toLowerCase())) return `${lang} – ${t.title}`;
  return t.title || lang || (P.tracks?.length === 1 ? 'Original' : `Track ${i + 1}`);
}
function trackDetail(t) {
  const ch = { mono: 'Mono', stereo: 'Stereo' }[t.channels] || t.channels.replace(/\(.*\)/, '');
  return [t.codec.toUpperCase().replace(/^PCM_.*/, 'PCM'), ch].filter(Boolean).join(' ');
}

let sourceToken = 0;
function setSource(mode, at) {
  P.mode = mode;
  const token = ++sourceToken; // stale "jump to resume point" handlers check this
  P.pendingStart = null;
  if (mode === 'direct') {
    // Until the jump to the resume point happens, currentTime is near 0: remember where we meant to be.
    if (at) P.pendingStart = at;
    video.src = `media://video/${P.videoId}`;
    video.addEventListener('loadedmetadata', () => {
      if (!at || token !== sourceToken || P.mode !== 'direct') return;
      video.currentTime = at;
      P.pendingStart = null;
    }, { once: true });
  } else {
    P.offset = Math.max(0, at);
    P.srcAudio = P.audio || 0;
    video.src = `media://transcode/${P.videoId}?start=${P.offset.toFixed(2)}&audio=${P.srcAudio}`;
  }
  video.play().catch(() => {});
}

// If Chromium can't decode the file (no picture, an error, or audio it can't play), switch to ffmpeg conversion.
// videoProblem false: only the audio track needs converting, so a playable track can go back to direct play.
function fallbackToTranscode(reason = 'it can’t play directly', videoProblem = true) {
  if (P.mode !== 'direct' || !P.videoId) return;
  if (videoProblem) P.directFailed = true;
  const at = P.pendingStart ?? video.currentTime;
  showMsg(`Converting this file on the fly because ${reason} (seeking may take a second).`, 6000);
  setSource('transcode', at);
}
video.addEventListener('error', () => {
  if (!P.videoId) return;
  if (P.mode === 'direct') fallbackToTranscode();
  else { spinner(false); showMsg('Sorry, this file could not be played.', 0); }
});
video.addEventListener('loadedmetadata', () => {
  if (P.mode === 'direct' && video.videoWidth === 0) fallbackToTranscode();
  else syncAudio();
});
video.addEventListener('waiting', () => spinner(true));
video.addEventListener('playing', () => { spinner(false); updatePlayBtn(); });
video.addEventListener('canplay', () => spinner(false));
video.addEventListener('pause', () => { updatePlayBtn(); wake(); saveProgress(); });
video.addEventListener('play', updatePlayBtn);
video.addEventListener('ended', onEnded);
video.addEventListener('volumechange', () => {
  $('#pVol').value = video.muted ? 0 : video.volume;
  $('#pMute').textContent = video.muted || video.volume === 0 ? '🔇' : video.volume < .5 ? '🔉' : '🔊';
  if (!P.videoId) return; // ignore the reset when the player closes
  state.volume = video.volume; state.muted = video.muted;
  window.api.setPref('volume', video.volume); window.api.setPref('muted', video.muted);
});

function seekTo(t) {
  t = Math.max(0, Math.min(t, (dur() || 1e9) - 1));
  if (P.mode === 'direct') video.currentTime = t;
  else {
    // Within what's already been converted we can seek inside the stream; otherwise restart ffmpeg there.
    // Chromium drops old parts of a long stream, so check the actual buffered ranges, not just the end.
    const rel = t - P.offset;
    const b = video.buffered;
    let inBuffer = false;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= rel && rel <= b.end(i)) inBuffer = true;
    if (inBuffer) video.currentTime = rel;
    else { spinner(true); setSource('transcode', t); }
  }
  P.lastCue = -1;
  wake();
}

// Capture the video and times now: by the time the reply arrives the player may be closed
// or already on the next episode.
function progressNow() {
  const videoId = P.videoId, d = dur(), t = pos();
  return videoId && d && isFinite(d) && t >= 5 ? { videoId, t, d } : null;
}
function saveProgress() {
  const p = progressNow();
  if (!p) return;
  if (p.t / p.d > 0.92) state.watched[p.videoId] = Date.now();
  window.api.saveProgress(p.videoId, p.t, p.d).then(r => { state.progress[p.videoId] = r; });
}
// Closing the window mid-movie: save synchronously so it isn't lost.
window.addEventListener('beforeunload', () => {
  const p = progressNow();
  if (p) window.api.saveProgressSync(p.videoId, p.t, p.d);
});

function closePlayer() {
  saveProgress();
  clearInterval(P.saveTimer);
  clearInterval(P.nextTimer);
  video.pause();
  video.removeAttribute('src');
  video.load();
  window.api.stopTranscode();
  window.api.setFullscreen(false);
  const id = P.item?.id;
  P.videoId = null;
  $('#player').classList.remove('open');
  document.body.classList.remove('noscroll');
  showMsg('', 0);
  // Back to the title's details, unless something else was opened in the meantime.
  setTimeout(() => {
    render();
    const busy = ['#player', '#modal', '#smodal', '#umodal'].some(s => $(s).classList.contains('open'));
    if (id && !busy) openDetails(id);
  }, 150);
}

// Rewinding, seeking or pressing play during the "Next episode in 10" countdown stays on this episode.
function cancelNextUp() {
  clearInterval(P.nextTimer);
  $('#nextUp').classList.remove('on');
}
video.addEventListener('seeking', () => { if ($('#nextUp').classList.contains('on')) cancelNextUp(); });
video.addEventListener('play', () => { if ($('#nextUp').classList.contains('on')) cancelNextUp(); });

function nextEpisode() {
  if (!P.ep) return null;
  const eps = P.item.episodes;
  return eps[eps.indexOf(P.ep) + 1] || null;
}

function onEnded() {
  saveProgress();
  const next = nextEpisode();
  if (!next) { closePlayer(); return; }
  let left = 10;
  const box = $('#nextUp');
  const draw = () => { box.innerHTML = `<button id="nextGo"><i style="width:${(10 - left) * 10}%"></i>▶ Next episode in ${left}</button>`; };
  draw();
  box.classList.add('on');
  clearInterval(P.nextTimer);
  P.nextTimer = setInterval(() => { left--; if (left <= 0) { clearInterval(P.nextTimer); play(P.item.id, next.id); } else draw(); }, 1000);
}

// subtitles
let subToken = 0;
async function selectSub(label, remember = true) {
  const token = ++subToken, videoId = P.videoId;
  P.subLabel = label;
  P.cues = []; P.lastCue = -1;
  $('#subs').innerHTML = '';
  if (label !== 'Off') {
    const s = P.subs.find(x => x.label === label);
    if (s) {
      const cues = await window.api.subsLoad(videoId, s.idx);
      // Another subtitle was picked (S pressed again) or another episode started meanwhile.
      if (token !== subToken || P.videoId !== videoId) return;
      P.cues = cues; P.lastCue = -1;
    } else P.subLabel = 'Off';
  }
  if (remember) {
    state.subPref[P.item.id] = P.subLabel;
    window.api.setSubPref(P.item.id, P.subLabel);
    const lang = P.subs.find(x => x.label === P.subLabel)?.lang || (P.subLabel === 'Off' ? 'Off' : null);
    if (lang) { state.lastSubLang = lang; window.api.setPref('lastSubLang', lang); }
  }
}

function cueAt(t) {
  const c = P.cues;
  let lo = 0, hi = c.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (c[mid].start <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  // Overlapping cues: also show earlier ones still on screen. Look back as far as the longest cue
  // could reach (a dialogue line can outlast many short karaoke/sign cues), with a hard cap.
  if (P.cues !== cueAt.cues) { cueAt.cues = P.cues; cueAt.maxLen = Math.min(600, c.reduce((m, x) => Math.max(m, x.end - x.start), 0)); }
  const out = [];
  for (let i = found, n = 0; i >= 0 && n < 500 && c[i].start >= t - cueAt.maxLen; i--, n++) if (c[i].end > t) out.unshift(i);
  return out.slice(-6); // never a wall of text
}
const safeCue = text => esc(text).replace(/&lt;(\/?)(i|b|u)&gt;/g, '<$1$2>');

function tick() {
  requestAnimationFrame(tick);
  if (!P.videoId) return;
  const t = pos(), d = dur();
  // subtitles
  if (P.cues.length) {
    const idx = cueAt(t + (state.subDelay || 0));
    const key = idx.join(',');
    if (key !== P.lastCue) { P.lastCue = key; $('#subs').innerHTML = idx.map(i => `<span dir="auto">${safeCue(P.cues[i].text)}</span>`).join('<br>'); }
  }
  // seek bar (left alone while you drag it)
  const pct = d ? t / d : 0;
  if (!seekDragging) {
    $('#seekFill').style.width = pct * 100 + '%';
    $('#seekKnob').style.left = pct * 100 + '%';
  }
  const b = video.buffered;
  if (b.length && d) $('#seekBuf').style.width = Math.min(100, (P.mode === 'direct' ? b.end(b.length - 1) : P.offset + b.end(b.length - 1)) / d * 100) + '%';
  $('#pTime').textContent = `${fmt(t)} / ${fmt(d)}`;
}
requestAnimationFrame(tick);

function updatePlayBtn() { $('#pPlay').textContent = video.paused ? '▶' : '❚❚'; }
function togglePlay() { video.paused ? video.play() : video.pause(); }
function spinner(on) { $('#spinner').classList.toggle('on', on); }
let msgTimer;
function showMsg(text, ms) {
  const m = $('#pmsg');
  m.textContent = text;
  m.classList.toggle('on', !!text);
  clearTimeout(msgTimer);
  if (ms) msgTimer = setTimeout(() => m.classList.remove('on'), ms);
}
function wake() {
  const p = $('#player');
  p.classList.remove('idle');
  clearTimeout(P.idleTimer);
  P.idleTimer = setTimeout(() => { if (!video.paused && !$('#pMenu').classList.contains('open')) p.classList.add('idle'); }, 3000);
}

function subMenu() {
  const sizes = [['Small', .8], ['Medium', 1], ['Large', 1.3]];
  const cur = state.subSize || 1;
  // The movie file's own audio tracks (read from the file when it opens).
  const audio = !P.tracks ? `<div class="col"><h4>Audio</h4><div class="o dim">Reading tracks…</div></div>`
    : P.tracks.length ? `<div class="col"><h4>Audio</h4>${P.tracks.map((t, i) => `<div class="o ${i === P.audio ? 'on' : ''}" data-audio="${i}">${esc(trackName(t, i))}<small>${esc(trackDetail(t))}</small></div>`).join('')}</div>`
    : '';
  return `${audio}<div class="col"><h4>Subtitles</h4>
      <div class="o ${P.subLabel === 'Off' ? 'on' : ''}" data-sub="Off">Off</div>
      ${P.subs.map(s => `<div class="o ${s.label === P.subLabel ? 'on' : ''}" data-sub="${esc(s.label)}">${esc(s.label)}</div>`).join('')}
      <div class="o" data-subadd>+ Load from file…</div></div>
    <div class="col"><h4>Size</h4>${sizes.map(([l, v]) => `<div class="o ${v === cur ? 'on' : ''}" data-subsize="${v}">${l}</div>`).join('')}
      <h4 style="margin-top:10px">Style</h4>
      <div class="o ${!state.subBox ? 'on' : ''}" data-subbox="0">Outline</div>
      <div class="o ${state.subBox ? 'on' : ''}" data-subbox="1">Dark box</div>
      <h4 style="margin-top:10px">Timing</h4>
      <div class="o" data-subdelay="-0.5">Earlier (−0.5s)</div>
      <div class="o" data-subdelay="0.5">Later (+0.5s)</div>
      <div class="o ${!state.subDelay ? 'on' : ''}" data-subdelay="0">Reset${state.subDelay ? ` (now ${state.subDelay > 0 ? '+' : ''}${state.subDelay}s)` : ''}</div></div>`;
}
function epMenu() {
  const it = P.item;
  const seasons = [...new Set(it.episodes.map(e => e.season))];
  // One header per season (episode numbers restart in each), only when there's more than one.
  const body = seasons.map(s => (seasons.length > 1 ? `<h4 class="epseason">${esc(it.meta?.seasons?.[s]?.name || 'Season ' + s)}</h4>` : '')
    + it.episodes.filter(e => e.season === s).map(e => episodeRow(it, e, e.id === P.videoId)).join('')).join('');
  return `<div class="col" style="width:520px"><h4>${esc(T(it))}</h4>${body}</div>`;
}
// Picture size: Original keeps the movie's shape (black bars), Fill crops to cover the screen,
// Stretch and the fixed ratios pull the picture to that shape.
const ASPECTS = [['original', 'Original'], ['fill', 'Fill screen (crop)'], ['stretch', 'Stretch to screen'], ['16:9', '16:9'], ['4:3', '4:3'], ['21:9', '21:9 (cinema)']];
function aspectMenu() {
  const cur = state.aspect || 'original';
  return `<div class="col"><h4>Picture size</h4>${ASPECTS.map(([v, l]) => `<div class="o ${v === cur ? 'on' : ''}" data-aspect="${v}">${l}</div>`).join('')}</div>`;
}
function applyAspect() {
  const a = state.aspect || 'original';
  const s = video.style;
  const ratio = a.match(/^(\d+):(\d+)$/);
  s.objectFit = a === 'fill' ? 'cover' : a === 'original' ? 'contain' : 'fill';
  if (ratio) {
    const r = ratio[1] / ratio[2];
    Object.assign(s, { width: `min(100vw, ${100 * r}vh)`, height: `min(100vh, ${100 / r}vw)`, margin: 'auto' });
  } else Object.assign(s, { width: '', height: '', margin: '' });
}
function setAspect(a) {
  state.aspect = a;
  window.api.setPref('aspect', a);
  applyAspect();
  showMsg('Picture: ' + ASPECTS.find(x => x[0] === a)[1], 1500);
}
function renderMenu(kind) { return kind === 'subs' ? subMenu() : kind === 'aspect' ? aspectMenu() : epMenu(); }
// Redraw an open menu after a change made elsewhere (keyboard shortcut, track list arriving).
function refreshMenu() {
  const m = $('#pMenu');
  if (m.classList.contains('open') && m.dataset.kind !== 'eps') m.innerHTML = renderMenu(m.dataset.kind);
}
function toggleMenu(kind) {
  const m = $('#pMenu');
  if (m.classList.contains('open') && m.dataset.kind === kind) { m.classList.remove('open'); return; }
  m.dataset.kind = kind;
  m.innerHTML = renderMenu(kind);
  m.classList.add('open');
  wake();
}
function applySubStyle() {
  $('#subs').style.setProperty('--subsize', state.subSize || 1);
  $('#subs').classList.toggle('boxed', !!state.subBox);
}
window.api.onFullscreen(on => { isFull = on; });
function toggleFullscreen() {
  window.api.setFullscreen(!isFull);
}

$('#pMenu').addEventListener('click', async e => {
  const t = e.target.closest('[data-sub],[data-subadd],[data-subsize],[data-subbox],[data-subdelay],[data-playep],[data-audio],[data-aspect]');
  if (!t) return;
  if (t.dataset.audio) selectAudio(+t.dataset.audio);
  if (t.dataset.aspect) setAspect(t.dataset.aspect);
  if (t.dataset.sub) await selectSub(t.dataset.sub);
  if (t.hasAttribute('data-subadd')) {
    const r = await window.api.subsAdd(P.videoId);
    if (r) { P.subs = r.list; if (r.idx >= 0) await selectSub(r.list[r.idx].label); else showMsg('That subtitle is already in the list.', 2500); }
  }
  if (t.dataset.subsize) { state.subSize = +t.dataset.subsize; window.api.setPref('subSize', state.subSize); applySubStyle(); }
  if (t.dataset.subbox) { state.subBox = t.dataset.subbox === '1'; window.api.setPref('subBox', state.subBox); applySubStyle(); P.lastCue = -1; }
  if (t.dataset.subdelay) {
    const d = +t.dataset.subdelay;
    state.subDelay = d === 0 ? 0 : Math.round(((state.subDelay || 0) + d) * 10) / 10;
    window.api.setPref('subDelay', state.subDelay);
    showMsg(`Subtitle timing: ${state.subDelay > 0 ? '+' : ''}${state.subDelay}s`, 1500);
  }
  if (t.dataset.playep) { saveProgress(); play(t.dataset.playep, t.dataset.ep); return; }
  $('#pMenu').innerHTML = renderMenu($('#pMenu').dataset.kind);
});

// seek bar interactions
const seekEl = $('#seek');
const seekPct = e => { const r = seekEl.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
seekEl.addEventListener('mousemove', e => { const p = seekPct(e); const tip = $('#seekTip'); tip.style.left = p * 100 + '%'; tip.textContent = fmt(p * dur()); });
let seekDragging = false;
seekEl.addEventListener('mousedown', e => {
  seekDragging = true;
  const show = ev => { const p = seekPct(ev); $('#seekFill').style.width = p * 100 + '%'; $('#seekKnob').style.left = p * 100 + '%'; };
  const up = ev => { document.removeEventListener('mousemove', show); document.removeEventListener('mouseup', up); seekDragging = false; seekTo(seekPct(ev) * dur()); };
  show(e);
  document.addEventListener('mousemove', show);
  document.addEventListener('mouseup', up);
});

$('#pPlay').onclick = togglePlay;
$('#pBackward').onclick = () => seekTo(pos() - 10);
$('#pForward').onclick = () => seekTo(pos() + 10);
$('#pMute').onclick = () => { video.muted = !video.muted; };
$('#pVol').oninput = e => { video.volume = +e.target.value; video.muted = false; };
$('#pSubs').onclick = () => toggleMenu('subs');
$('#pEps').onclick = () => toggleMenu('eps');
$('#pAspect').onclick = () => toggleMenu('aspect');
$('#pNext').onclick = () => { const n = nextEpisode(); if (n) { saveProgress(); play(P.item.id, n.id); } };
$('#pFull').onclick = toggleFullscreen;
$('#pBack').onclick = closePlayer;
$('#nextUp').onclick = () => { const n = nextEpisode(); clearInterval(P.nextTimer); if (n) play(P.item.id, n.id); };
// Clicks on the picture or on the black bars around it (4:3 / 21:9 make the video smaller than the player).
const onPicture = e => e.target === video || e.target === $('#player') || e.target === $('#subs');
$('#player').addEventListener('click', e => { if (!onPicture(e)) return; if ($('#pMenu').classList.contains('open')) $('#pMenu').classList.remove('open'); else togglePlay(); });
$('#player').addEventListener('dblclick', e => { if (onPicture(e)) toggleFullscreen(); });
$('#player').addEventListener('mousemove', wake);

document.addEventListener('keydown', e => {
  if (!$('#player').classList.contains('open')) {
    if (e.key === 'Escape') {
      if ($('#umodal').classList.contains('open')) closeUpdate(); // same as "Remind Me Later"
      else if ($('#smodal').classList.contains('open')) $('#smodal').classList.remove('open');
      else closeModal();
    }
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); $('#q').focus(); }
    return;
  }
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'k') { e.preventDefault(); togglePlay(); }
  else if (k === 'arrowleft' || k === 'j') seekTo(pos() - 10);
  else if (k === 'arrowright' || k === 'l') seekTo(pos() + 10);
  else if (k === 'arrowup') { e.preventDefault(); video.muted = false; video.volume = Math.min(1, video.volume + .05); }
  else if (k === 'arrowdown') { e.preventDefault(); video.muted = false; video.volume = Math.max(0, video.volume - .05); }
  else if (k === 'f') toggleFullscreen();
  else if (k === 'm') video.muted = !video.muted;
  else if (k === 's') {
    const labels = ['Off', ...P.subs.map(s => s.label)];
    const next = labels[(labels.indexOf(P.subLabel) + 1) % labels.length];
    selectSub(next).then(refreshMenu); showMsg('Subtitles: ' + next, 1500);
  }
  else if (k === 'a' && P.tracks?.length > 1) { selectAudio((P.audio + 1) % P.tracks.length); refreshMenu(); }
  else if (k === 'z') { const i = ASPECTS.findIndex(x => x[0] === (state.aspect || 'original')); setAspect(ASPECTS[(i + 1) % ASPECTS.length][0]); refreshMenu(); }
  else if (k === 'n') $('#pNext').click();
  else if (k === 'escape') { if ($('#pMenu').classList.contains('open')) $('#pMenu').classList.remove('open'); else if (isFull) window.api.setFullscreen(false); else closePlayer(); }
  else return;
  wake();
});

// ---------- global clicks ----------
document.addEventListener('click', async e => {
  const t = e.target;
  const tabEl = t.closest('[data-tab]');
  if (tabEl) {
    tab = tabEl.dataset.tab; query = ''; $('#q').value = '';
    $('#q').placeholder = { home: 'Search your library', movie: 'Search your movies', series: 'Search your series', anime: 'Search your anime', list: 'Search any movie or show to add' }[tab];
    document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a === tabEl));
    render(); window.scrollTo(0, 0); return;
  }
  const scrollBtn = t.closest('[data-scroll]');
  if (scrollBtn) { const tr = scrollBtn.parentElement.querySelector('.track'); tr.scrollBy({ left: +scrollBtn.dataset.scroll * tr.clientWidth * 0.85 }); return; }
  const pl = t.closest('[data-play]'); if (pl) { play(pl.dataset.play); return; }
  const pe = t.closest('#box [data-playep]'); if (pe) { play(pe.dataset.playep, pe.dataset.ep); return; }
  const hd = t.closest('[data-hero]'); if (hd) { showHero(+hd.dataset.hero); return; }
  const lv = t.closest('[data-lv]');
  if (lv) { listView = lv.dataset.lv; query = ''; $('#q').value = ''; render(); return; }
  const busy = async (el, fn) => { el.disabled = true; try { await fn(); } catch (err) { toast(esc(err.message), null, 5000); } el.disabled = false; };
  // quick buttons on My List / search cards
  const qw = t.closest('[data-qwant]'); if (qw) { await busy(qw, () => toggleWant(qw.dataset.qwant)); render(); return; }
  const qs = t.closest('[data-qseen]'); if (qs) { await busy(qs, () => toggleSeen(qs.dataset.qseen)); render(); return; }
  // buttons in the details of a title you don't own
  // After the await, redraw the window only if it's still open on that title (closing it meanwhile must stick).
  const rw = t.closest('[data-rwant]'); if (rw) { const k = rw.dataset.rwant; await busy(rw, () => toggleWant(k)); if (openRemoteKey === k) openRemote(k); render(); return; }
  const rs = t.closest('[data-rseen]'); if (rs) { const k = rs.dataset.rseen; await busy(rs, () => toggleSeen(k)); if (openRemoteKey === k) openRemote(k); render(); return; }
  const rc = t.closest('[data-remote]'); if (rc) { openRemote(rc.dataset.remote); return; }
  // buttons in the details of a title you own
  const li = t.closest('[data-list]');
  if (li) { const id = li.dataset.item; await busy(li, () => toggleWant(li.dataset.list)); if (openId === id) openDetails(id); render(); return; }
  const w = t.closest('[data-watched]');
  if (w) { const id = w.dataset.item; await busy(w, () => toggleSeen(w.dataset.watched)); if (openId === id) openDetails(id); render(); return; }
  const fx = t.closest('[data-fix]'); if (fx) { openFix(fx.dataset.fix); return; }
  const fo = t.closest('[data-folder]'); if (fo) { window.api.showInFolder(fo.dataset.folder); return; }
  const op = t.closest('[data-open]');
  if (op) { if (op.dataset.resume) play(op.dataset.open); else openDetails(op.dataset.open); return; }
  if (t.closest('[data-close]') || t.id === 'modal') { closeModal(); return; }
  if (t.closest('[data-sclose]') || t.id === 'smodal') { $('#smodal').classList.remove('open'); return; }
  if (t.closest('#settingsBtn')) openSettings();
});

document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'dSeason') { openSeason = +t.value; openDetails(openId); }
  if (t.id === 'dSub') {
    const id = t.dataset.item;
    if (t.value === '__add') {
      const r = await window.api.subsAdd(id);
      if (r && r.idx >= 0) { state.subPref[id] = r.list[r.idx].label; window.api.setSubPref(id, state.subPref[id]); }
      openDetails(id); return;
    }
    state.subPref[id] = t.value;
    window.api.setSubPref(id, t.value);
    const subs = await window.api.subsList(id);
    const lang = t.value === 'Off' ? 'Off' : subs.find(s => s.label === t.value)?.lang;
    if (lang) { state.lastSubLang = lang; window.api.setPref('lastSubLang', lang); }
  }
});

let qTimer;
$('#q').addEventListener('input', e => { clearTimeout(qTimer); qTimer = setTimeout(() => { query = e.target.value.trim(); render(); window.scrollTo(0, 0); }, tab === 'list' ? 350 : 150); });
window.addEventListener('scroll', () => $('#nav').classList.toggle('solid', window.scrollY > 30));

// ---------- start ----------
(async () => {
  const d = await window.api.init();
  settings = d.settings; items = d.library; state = d.state;
  appVersion = await window.api.version();
  applySubStyle();
  applyAspect();
  render();
  if (!settings.apiKey) {
    openSettings();
    if (d.needsScan) scan();
  } else if (d.needsScan) {
    scan();
  } else {
    // Pick up newly added files quietly in the background.
    // Only the scan's own progress toast is hidden; an update notice or an error stays.
    scanError = null;
    window.api.scan().then(lib => {
      items = lib; render();
      if (scanToast) $('#toast').classList.remove('show');
    });
  }
})();
