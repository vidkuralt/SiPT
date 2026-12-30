// Views, routing and refresh loops.
import * as api from './api.js';
import * as M from './map.js';
import { combo, locate } from './combo.js';
import { t as tr, lang, translatePage } from './i18n.js';
import {
  $, esc, time, day, sameDay, duration, relative, delayOf, delayBadge, category, kindLabel, plate,
  destination, lineName, lineColors, decodePolyline, track, pointAt, projectStops, store, alertsHtml, metres, fold, fixDot, sameStopName,
} from './util.js';

translatePage();

const state = { from: null, to: null, stop: null, side: '', board: null, mapOn: false, arrivals: false, results: null, journey: null, fleet: [] };
let viewCtl = new AbortController();
let timers = [];

/* ---------- small helpers ---------- */
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 5000);
}
/** Runs now and then repeatedly, but only while the page is visible and the view is open. */
function poll(fn, ms) {
  fn();
  timers.push(setInterval(() => { if (!document.hidden) fn(); }, ms));
}
const problem = (what) => `<div class="empty"><p><strong>${what}</strong></p><p>${navigator.onLine ? tr('serviceDown') : tr('offline')}</p><button class="ghost" data-act="retry">${tr('retry')}</button></div>`;
const loading = (text) => `<p class="loading" role="status">${text}</p>`;
const savedNote = (at) => (at ? `<p class="stale">${tr('saved', { time: time(at) })}</p>` : '');
const packPlace = (p) => [p.lat.toFixed(5), p.lon.toFixed(5), p.name, p.id || ''].join('~');
function unpackPlace(s) {
  const [lat, lon, name, id] = (s || '').split('~');
  return name && Number.isFinite(+lat) && Number.isFinite(+lon) ? { lat: +lat, lon: +lon, name, id: id || undefined, type: id ? 'STOP' : 'PLACE', area: '', modes: [] } : null;
}
const localInput = (d) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/* ---------- routing ---------- */
function go(view, params = {}) {
  const q = new URLSearchParams(params).toString();
  const hash = `#${view}${q ? `?${q}` : ''}`;
  if (location.hash === hash) route(); else location.hash = hash;
}
let visited = 0;
function back(fallback) {
  // Opened from a shared link: there is nothing of ours to go back to.
  if (visited > 1) { visited -= 2; history.back(); } else go(fallback);
}
function route() {
  visited++;
  $('#toast').classList.remove('on');
  const [name, q = ''] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(q);
  const views = { pot: openSearch, potovanje: openJourney, odhodi: openStops, zivo: openLive, voznja: openTrip };
  const view = views[name] ? name : 'pot';
  viewCtl.abort();
  viewCtl = new AbortController();
  timers.forEach(clearInterval);
  timers = [];
  document.body.dataset.view = view;
  document.body.classList.remove('low');
  document.body.classList.toggle('mapon', view === 'odhodi' && state.mapOn && params.has('p'));
  $('#grip').setAttribute('aria-expanded', 'true');
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `v-${view}`;
  const tab = { potovanje: 'pot', voznja: params.get('z') || 'zivo' }[view] || view;
  for (const a of document.querySelectorAll('[data-tab]')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  $('#panel').scrollTop = 0;
  M.clearLines();
  M.showFleet(view === 'zivo');
  views[view](params, viewCtl.signal);
}

/* ---------- journey search ---------- */
const catsOf = (id) => new Set([...document.querySelectorAll(`#${id} input:checked`)].map((i) => i.value));
const picker = {};
picker.from = combo($('[data-end=from]'), { onPick: (p) => { state.from = p; if (!state.to) picker.to.focus(); else submit(); }, onError: toast });
picker.to = combo($('[data-end=to]'), { onPick: (p) => { state.to = p; if (state.from) submit(); else picker.from.focus(); }, onError: toast });
picker.stop = combo($('[data-end=stop]'), { stopsOnly: true, onPick: openStop, onError: toast });

function openStop(p) { go('odhodi', { p: packPlace(p) }); }

async function submit() {
  try {
    state.from = await picker.from.resolve();
    state.to = await picker.to.resolve();
  } catch { return toast(tr('placesDown')); }
  if (!state.from || !state.to) return toast(state.from ? tr('needTo') : tr('needFrom'));
  if (metres([state.from.lat, state.from.lon], [state.to.lat, state.to.lon]) < 30) return toast(tr('samePlace'));
  document.activeElement?.blur();
  const mode = $('[name=mode]:checked').value;
  const cats = catsOf('cats');
  go('pot', {
    od: packPlace(state.from), do: packPlace(state.to),
    ...(mode !== 'now' && $('#when').value ? { [mode === 'arr' ? 'prihod' : 'odhod']: $('#when').value } : {}),
    ...(cats.size < 3 ? { vrste: [...cats].join() } : {}),
  });
}

function setMode(mode, value) {
  $(`[name=mode][value=${mode}]`).checked = true;
  $('#when').hidden = mode === 'now';
  if (mode !== 'now') $('#when').value = value || $('#when').value || localInput(new Date());
}

async function openSearch(params, signal) {
  const from = unpackPlace(params.get('od')), to = unpackPlace(params.get('do'));
  if (!from || !to) { state.results = null; return showShortcuts(); }
  state.from = from; state.to = to;
  picker.from.set(from); picker.to.set(to);
  M.drawLines([from, to].map((p) => ({ points: [[p.lat, p.lon]], stops: [{ ...p, big: true }] })));
  const arr = params.get('prihod'), dep = params.get('odhod');
  setMode(arr ? 'arr' : dep ? 'dep' : 'now', arr || dep);
  const wanted = new Set((params.get('vrste') || 'rail,intercity,city').split(','));
  for (const i of document.querySelectorAll('#cats input')) i.checked = wanted.has(i.value);

  const key = location.hash;
  const fresh = state.results?.key === key && Date.now() - state.results.at < 60000;
  if (fresh) return showResults();
  const when = arr || dep ? new Date(arr || dep) : null;
  const ask = { from, to, when: when && !Number.isNaN(+when) ? when : null, arriveBy: !!arr, cats: catsOf('cats') };
  $('#results').innerHTML = loading(tr('searching'));
  try {
    const r = await api.plan(ask, signal);
    state.results = { ...r, key, ask, at: Date.now() };
    showResults();
  } catch { if (!signal.aborted) $('#results').innerHTML = problem(tr('journeysFailed')); }
}

const routeKey = (r) => `${r.from.name}|${r.to.name}`;
function showShortcuts() {
  const favs = store.get('routes', []);
  $('#results').innerHTML = favs.length
    ? `<h2>${tr('savedRoutes')}</h2><ul class="rows">${favs.map((r, i) => `<li class="fav"><button data-act="fav" data-i="${i}"><b>${esc(r.from.name)}</b><span>${esc(tr('toPlace', { place: r.to.name }))}</span></button><button class="icon" data-act="unfav" data-i="${i}" aria-label="${esc(tr('removeRoute', { from: r.from.name, to: r.to.name }))}">✕</button></li>`).join('')}</ul>`
    : `<div class="empty"><p>${tr('intro1')}</p><p>${tr('intro2')}</p></div>`;
}

const OFF = `<span class="delay late">${tr('cancelled')}</span>`;
const rides = (it) => it.legs.filter((l) => l.tripId);

function journeyRow(it, i) {
  const legs = rides(it);
  const first = legs[0], last = legs[legs.length - 1];
  const dDep = delayOf(first.scheduledStartTime, first.startTime, first.realTime);
  const dArr = delayOf(last.scheduledEndTime, last.endTime, last.realTime);
  const cancelled = legs.some((l) => l.cancelled);
  const walk = it.legs[0].tripId ? 0 : it.legs[0].duration;
  const n = legs.length - 1;
  const soon = sameDay(first.startTime, Date.now()) ? relative(first.startTime) : '';
  return `<li><button class="journey${cancelled ? ' off' : ''}" data-act="journey" data-i="${i}">
    <span class="times"><b>${time(first.scheduledStartTime)}</b><i aria-hidden="true"></i><b>${time(last.scheduledEndTime)}</b><small>${duration((new Date(last.endTime) - new Date(first.startTime)) / 1000)}</small></span>
    <span class="lines">${legs.map(plate).join(`<span class="then" aria-label="${tr('then')}"></span>`)}</span>
    <span class="facts">${cancelled ? OFF : delayBadge(dDep ?? dArr)}${soon ? `<span>${soon}</span>` : ''}<span>${n ? tr('transfers', { n }) : tr('direct')}</span></span>
    <span class="origin">${esc(first.from.name)}${walk >= 120 ? `, ${tr('walk', { time: duration(walk) })}` : ''}</span>
  </button></li>`;
}

function showResults() {
  const r = state.results;
  const { from, to, cats } = r.ask;
  const saved = store.get('routes', []).some((f) => routeKey(f) === routeKey(r.ask));
  let html = `<div class="head"><h2>${esc(from.name)} – ${esc(to.name)}</h2><button class="icon star" data-act="star" aria-pressed="${saved}" aria-label="${tr('saveRoute')}">${saved ? '★' : '☆'}</button></div>${savedNote(r.savedAt)}`;
  const walk = r.direct.find((d) => d.duration <= 1800);
  if (walk) html += `<p class="note">${tr('walkAll', { time: duration(walk.duration) })}</p>`;
  if (!r.itineraries.length) {
    html += `<div class="empty"><p><strong>${tr('noJourneys')}</strong></p><p>${cats.size < 3 ? tr('tryModes') : tr('tryTime')}</p></div>`;
  }
  if (r.prev) html += `<button class="ghost wide" data-act="page" data-dir="prev">${tr('earlier')}</button>`;
  let last = new Date();
  html += '<ol class="rows">';
  r.itineraries.forEach((it, i) => {
    const start = rides(it)[0].scheduledStartTime;
    if (!sameDay(start, last)) html += `<li class="day">${day(start)}</li>`;
    last = start;
    html += journeyRow(it, i);
  });
  html += '</ol>';
  if (r.next) html += `<button class="ghost wide" data-act="page" data-dir="next">${tr('later')}</button>`;
  $('#results').innerHTML = html;
}

async function page(dir, button) {
  const r = state.results;
  button.disabled = true;
  button.textContent = tr('loadingMore');
  try {
    const more = await api.plan({ ...r.ask, cursor: r[dir] }, viewCtl.signal);
    const id = (it) => rides(it).map((l) => l.tripId).join();
    const known = new Set(r.itineraries.map(id));
    const add = more.itineraries.filter((it) => !known.has(id(it)));
    r.itineraries = dir === 'next' ? [...r.itineraries, ...add] : [...add, ...r.itineraries];
    r[dir] = more[dir];
    showResults();
    if (!add.length) toast(tr('noMore'));
  } catch { if (!viewCtl.signal.aborted) { showResults(); toast(tr('journeysFailed')); } }
}

/* ---------- one journey ---------- */
const RISK = `<strong class="risk">${tr('risk')}</strong>`;
const at = (s) => s.scheduledDeparture || s.scheduledArrival;
function stopTime(sched, act, live) {
  const d = delayOf(sched, act, live);
  return `<span class="t">${time(sched)}${d ? `<em class="${d >= 5 ? 'late' : 'slight'}">${time(act)}</em>` : ''}</span>`;
}

function openJourney(_, signal) {
  const it = state.journey;
  if (!it) return location.replace('#pot');
  M.drawLines(it.legs.map((l) => ({
    points: decodePolyline(l.legGeometry.points, l.legGeometry.precision ?? 6),
    color: l.tripId ? lineColors(l).bg : '#101b30', walk: !l.tripId,
    stops: l.tripId ? [{ ...l.from, big: true }, { ...l.to, big: true }] : [],
  })));
  renderJourney();
  if (new Date(it.startTime) - Date.now() < 3 * 3600e3 && new Date(it.endTime) > Date.now() - 600e3) poll(() => refreshJourney(signal), 30000);
}

/** Pulls fresh times for each ride and copies them onto the planned legs. */
async function refreshJourney(signal) {
  const legs = rides(state.journey);
  const trips = await Promise.allSettled(legs.map((l) => api.trip(l.tripId, signal)));
  if (signal.aborted) return;
  trips.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const leg = legs[i], t = r.value;
    const a = t.stops.find((s) => s.stopId === leg.from.stopId && s.scheduledDeparture === leg.scheduledStartTime);
    const b = t.stops.find((s) => s.stopId === leg.to.stopId && s.scheduledArrival === leg.scheduledEndTime);
    if (!a || !b) return;
    Object.assign(leg, { startTime: a.departure, endTime: b.arrival, realTime: t.realTime, cancelled: t.cancelled || a.cancelled || b.cancelled });
    leg.intermediateStops = (leg.intermediateStops || []).map((s) => t.stops.find((x) => x.stopId === s.stopId && at(x) === at(s)) || s);
  });
  renderJourney();
}

function renderJourney() {
  const it = state.journey;
  const root = $('#v-potovanje');
  const opened = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.k));
  const legs = rides(it);
  const first = legs[0], last = legs[legs.length - 1];
  let html = `<div class="crumb"><button class="ghost" data-act="back" data-to="pot">${tr('back')}</button><button class="ghost" data-act="share">${tr('share')}</button></div>
    <h1>${esc(first.from.name)} – ${esc(last.to.name)}</h1>
    <p class="note">${day(first.scheduledStartTime)}, ${duration((new Date(last.endTime) - new Date(first.startTime)) / 1000)}</p><ol class="legs">`;
  it.legs.forEach((l, i) => {
    if (!l.tripId) {
      const prev = it.legs[i - 1], next = it.legs[i + 1];
      const transfer = prev?.tripId && next?.tripId;
      if (!transfer && l.duration < 90) return;
      const slack = transfer ? (new Date(next.startTime) - new Date(prev.endTime)) / 1000 : 0;
      html += `<li class="walk">${tr(!prev ? 'walkToStop' : !next ? 'walkToEnd' : transfer ? 'walkTransfer' : 'walk', { time: duration(l.duration), slack: duration(slack) })}${transfer && slack < l.duration ? RISK : ''}</li>`;
      return;
    }
    const before = it.legs[i - 1];
    if (before?.tripId && new Date(l.startTime) < new Date(before.endTime)) html += `<li class="walk">${RISK}</li>`;
    const mid = l.intermediateStops || [];
    html += `<li class="ride" style="--line:${lineColors(l).bg}">
      <div class="stop"><b>${stopTime(l.scheduledStartTime, l.startTime, l.realTime)}</b><b>${esc(l.from.name)}${l.from.track ? `<small>${esc(tr('platform', { n: l.from.track }))}</small>` : ''}</b></div>
      <div class="ridebody">
        <button class="linebtn" data-act="trip" data-id="${esc(l.tripId)}" data-tab="pot">${plate(l)}<span>${esc(tr('towards', { place: destination(l) }))}</span></button>
        <p class="note">${kindLabel(l)}, ${esc(l.agencyName)}</p>
        ${l.cancelled ? OFF : delayBadge(delayOf(l.scheduledStartTime, l.startTime, l.realTime))}
        ${mid.length ? `<details data-k="s${i}"${opened.has(`s${i}`) ? ' open' : ''}><summary>${tr('midStops', { n: mid.length })}</summary><ul class="mid">${mid.map((s) => `<li>${stopTime(at(s), s.departure || s.arrival, l.realTime)}<span>${esc(s.name)}</span></li>`).join('')}</ul></details>` : ''}
        ${alertsHtml(l.alerts).replace('<details', `<details data-k="a${i}"${opened.has(`a${i}`) ? ' open' : ''}`)}
      </div>
      <div class="stop"><b>${stopTime(l.scheduledEndTime, l.endTime, l.realTime)}</b><b>${esc(l.to.name)}</b></div>
    </li>`;
  });
  root.innerHTML = `${html}</ol>`;
}

/* ---------- departures ---------- */
function openStops(params, signal) {
  const stop = unpackPlace(params.get('p'));
  state.stop = stop;
  picker.stop.set(stop);
  if (!stop) return showStopShortcuts();
  M.drawLines([{ points: [[stop.lat, stop.lon]], color: '#000', stops: [{ ...stop, big: true }] }], false);
  M.centerOn([stop.lat, stop.lon], 15);
  state.arrivals = params.get('v') === 'prihodi';
  state.side = params.get('s') || '';
  $('#board').innerHTML = loading(tr('loadingBoard'));
  let shown = false;
  poll(async () => {
    try {
      state.board = await api.board(stop, { arrivals: state.arrivals }, signal);
      renderBoard();
      if (!shown) showStopOnMap();
      shown = true;
    }
    catch { if (!signal.aborted && !shown) $('#board').innerHTML = problem(tr('boardFailed')); }
  }, 30000);
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Where vehicles go from this side of the road. */
const sideLabel = (s) => (s.rail ? tr('liveRail') : s.towards ? capital(tr('towards', { place: s.towards })) : '');

function stopButtons(list) {
  return `<ul class="rows">${list.map((s) => `<li><button class="stopbtn" data-act="stop" data-p="${esc(packPlace(s))}"${s.ids ? ` data-s="${esc(s.id)}"` : ''}><b>${esc(s.name)}${s.ids && sideLabel(s) ? `<small>${esc(sideLabel(s))}</small>` : ''}</b><span>${s.distance !== undefined ? `${Math.max(10, Math.round(s.distance / 10) * 10)} m` : esc(s.area || '')}</span></button></li>`).join('')}</ul>`;
}

function showStopShortcuts() {
  const favs = store.get('stops', []);
  $('#board').innerHTML = `${favs.length ? `<h2>${tr('savedStops')}</h2>${stopButtons(favs)}` : ''}<div id="near"><button class="ghost wide" data-act="near">${tr('showNear')}</button></div>`;
}

async function showNear() {
  const box = $('#near');
  box.innerHTML = loading(tr('findingNear'));
  try {
    const pos = await locate();
    M.showMe(pos);
    const list = await api.stopsNear(...pos, viewCtl.signal);
    box.innerHTML = list.length ? `<h2>${tr('near')}</h2>${stopButtons(list)}` : `<div class="empty"><p>${tr('noNear')}</p></div>`;
  } catch (e) {
    box.innerHTML = `<button class="ghost wide" data-act="near">${tr('showNear')}</button>`;
    toast(e.code ? tr('noLocation') : tr('stopsFailed'));
  }
}

/** Centres the map between the sides of the stop, or on the stop itself. */
function showStopOnMap() {
  const sides = state.board?.sides || [];
  const middle = (k) => sides.reduce((n, s) => n + s[k], 0) / sides.length;
  if (sides.length > 1) M.centerOn([middle('lat'), middle('lon')], 17); else M.centerOn([state.stop.lat, state.stop.lon], 16);
}

/** Filters the board to one side of the road; the choice stays in the address, so it can be shared. */
function pickSide(id) {
  state.side = id;
  const params = new URLSearchParams(location.hash.split('?')[1]);
  if (id) params.set('s', id); else params.delete('s');
  history.replaceState(null, '', `#odhodi?${params}`);
  renderBoard();
}

function renderBoard() {
  const { stop, arrivals } = state;
  const { savedAt } = state.board;
  const sides = state.board.sides.map((s, i) => ({ ...s, letter: String.fromCharCode(65 + i), label: sideLabel(s) || s.name, on: s.ids.includes(state.side) }));
  const split = sides.length > 1;
  const chosen = split && sides.find((s) => s.on);
  const rows = chosen ? state.board.rows.filter((r) => chosen.ids.includes(r.place.stopId)) : state.board.rows;
  const sideOf = (r) => sides.find((s) => s.ids.includes(r.place.stopId));
  const letterOf = (r) => (split && !chosen ? `<i class="side">${sideOf(r).letter}</i>` : '');
  // The second name of the same pole would only look like another stop.
  const otherStop = (r) => !sideOf(r).names.some((n) => sameStopName(n, stop.name)) && r.place.name;
  if (split) M.drawSides(sides, (i) => pickSide(sides[i].on ? '' : sides[i].ids[0]));
  const open = $('#board .alerts')?.open;
  const saved = store.get('stops', []).some((s) => s.name === stop.name);
  const F = arrivals ? ['scheduledArrival', 'arrival'] : ['scheduledDeparture', 'departure'];
  let last = new Date();
  const alerts = [...new Map(rows.flatMap((r) => r.place.alerts || []).map((a) => [a.headerText, a])).values()];
  $('#board').innerHTML = `<div class="head"><h2>${esc(stop.name)}</h2><button id="mapbtn" data-act="map" aria-pressed="${state.mapOn}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-11.3A7 7 0 0 0 5 9.7C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.7" r="2.5"/></svg>${tr('map')}</button><button class="icon star" data-act="starstop" aria-pressed="${saved}" aria-label="${tr('saveStop')}">${saved ? '★' : '☆'}</button></div>
    ${savedNote(savedAt)}
    <div class="seg plain" role="group" aria-label="${tr('board')}"><button data-act="side" data-v="odhodi" aria-pressed="${!arrivals}">${tr('departures')}</button><button data-act="side" data-v="prihodi" aria-pressed="${arrivals}">${tr('arrivals')}</button></div>
    ${split ? `<div class="sides" role="group" aria-label="${tr('allSides')}"><button data-act="pole" data-id="" aria-pressed="${!chosen}">${tr('allSides')}</button>${sides.map((s) => `<button data-act="pole" data-id="${esc(s.ids[0])}" aria-pressed="${s.on}"><i class="side">${s.letter}</i><span>${esc(s.label)}</span></button>`).join('')}</div>` : ''}
    ${alertsHtml(alerts).replace('<details', `<details${open ? ' open' : ''}`)}
    ${rows.length ? `<ol class="rows board">${rows.map((r) => {
      const sched = r.place[F[0]], act = r.place[F[1]];
      const head = sameDay(sched, last) ? '' : `<li class="day">${day(sched)}</li>`;
      last = sched;
      const off = r.cancelled || r.tripCancelled;
      const place = arrivals ? r.tripFrom?.name : destination(r);
      return `${head}<li><button data-act="trip" data-id="${esc(r.tripId)}" data-tab="odhodi" class="${off ? 'off' : ''}">
        <b class="clock">${time(sched)}</b>${plate(r)}<span class="dest"><b>${esc(place)}</b>${otherStop(r) || r.place.track || letterOf(r) ? `<small>${letterOf(r)}${esc([otherStop(r), r.place.track && tr('platform', { n: r.place.track })].filter(Boolean).join(', '))}</small>` : ''}</span>
        <span class="right">${off ? OFF : `${delayBadge(delayOf(sched, act, r.realTime), { quiet: true })}<small>${relative(act)}</small>`}</span></button></li>`;
    }).join('')}</ol>` : `<div class="empty"><p>${tr('noServices')}</p></div>`}`;
}

/* ---------- live map ---------- */
let detailSegments = [];
function toVehicle(s, precision, now) {
  const info = s.trips[0];
  return {
    tripId: info.tripId, displayName: info.displayName || info.routeShortName, mode: s.mode, routeColor: s.routeColor, polyline: s.polyline, precision,
    dep: +new Date(s.departure), arr: +new Date(s.arrival), from: s.from, to: s.to, live: s.realTime,
    delay: delayOf(s.scheduledArrival, s.arrival, s.realTime), active: +new Date(s.departure) <= now,
  };
}
/** One vehicle can appear with several segments; keep the one it is on at the moment. */
function mergeSegments(segments) {
  const now = Date.now();
  const best = new Map();
  for (const v of segments) {
    const o = best.get(v.tripId);
    const score = (x) => (x.dep <= now && now <= x.arr ? 0 : Math.min(Math.abs(now - x.dep), Math.abs(now - x.arr)) + 1);
    if (!o || score(v) < score(o) || (score(v) === score(o) && v.precision > o.precision)) best.set(v.tripId, v);
  }
  return [...best.values()];
}

let baseSegments = [];
let fixes = new Map();
function publishFleet() {
  state.fleet = mergeSegments([...baseSegments, ...detailSegments]);
  for (const v of state.fleet) v.gps = fixes.get(api.tripKey(v.tripId)) || null;
  renderFleet();
}
async function loadDetail(signal) {
  const box = M.detailBox();
  if (!box) return;
  try {
    const list = await api.vehicles({ box, precision: 5 }, signal);
    detailSegments = list.map((s) => toVehicle(s, 5, Date.now()));
    publishFleet();
  } catch { /* the coarse picture is still on screen */ }
}
let moveTimer;
M.initMap($('#map'), (id) => go('voznja', { id }));
M.onMove(() => {
  if (document.body.dataset.view !== 'zivo') return;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => { if (document.body.dataset.view === 'zivo') loadDetail(viewCtl.signal); }, 500);
});

function openLive(_, signal) {
  if (state.fleet.length) renderFleet(); else $('#vsum').textContent = tr('loadingVehicles');
  poll(async () => {
    try {
      baseSegments = (await api.vehicles({}, signal)).map((s) => toVehicle(s, 3, Date.now()));
      detailSegments = detailSegments.filter((v) => v.arr > Date.now());
      publishFleet();
      loadDetail(signal);
    } catch { if (!signal.aborted) $('#vsum').textContent = navigator.onLine ? tr('liveDown') : tr('offline'); }
  }, 60000);
  poll(async () => {
    // Without fixes the map still works, with estimated positions.
    try { fixes = await api.gpsFixes(signal); } catch { if (!signal.aborted) fixes = new Map(); }
    if (!signal.aborted && baseSegments.length) publishFleet();
  }, 20000);
}

function renderFleet() {
  const cats = catsOf('vcats');
  const q = fold($('#vsearch').value.trim()).replace(/\s+/g, '');
  const list = state.fleet.filter((v) => cats.has(category(v)) && (!q || fold(lineName(v)).replace(/\s+/g, '').includes(q)));
  M.setVehicles(list);
  $('#vlegend').innerHTML = list.length ? `<span>${fixDot(true)}${tr('posGps')}</span><span>${fixDot(false)}${tr('posEst')}</span>` : '';
  const late = list.filter((v) => v.delay >= 5).length;
  const located = list.filter((v) => v.gps).length;
  $('#vsum').textContent = list.length
    ? `${tr('fleet', { n: list.length })}, ${tr('fleetRest', { gps: located, late })}.`
    : q ? tr('noVehicleMatch') : tr('noVehicles');
  const top = [...list].sort((a, b) => (b.delay ?? -99) - (a.delay ?? -99) || lineName(a).localeCompare(lineName(b), lang, { numeric: true })).slice(0, 80);
  $('#vlist').innerHTML = top.map((v) => `<li><button data-act="trip" data-id="${esc(v.tripId)}" data-tab="zivo">${fixDot(v.gps)}${plate(v)}<span class="dest"><b>${esc(v.to.name)}</b><small>${esc(Date.now() < v.dep ? tr('startsAt', { place: v.from.name }) : tr('nextAt', { time: time(v.arr) }))}</small></span><span class="right">${delayBadge(v.delay)}</span></button></li>`).join('');
}

/* ---------- one vehicle ---------- */
function openTrip(params, signal) {
  const id = params.get('id');
  const root = $('#v-voznja');
  const nav = `<div class="crumb"><button class="ghost" data-act="back" data-to="${params.get('z') || 'zivo'}">${tr('back')}</button><button class="ghost" data-act="share">${tr('share')}</button></div>`;
  root.innerHTML = nav + loading(tr('loadingTrip'));
  let t = null, path = null, along = null, gps = null, centred = false;

  const estimate = () => {
    const now = Date.now();
    const S = t.stops;
    if (now <= new Date(S[0].departure)) return pointAt(path, 0);
    for (let i = 0; i < S.length - 1; i++) {
      const dep = +new Date(S[i].departure), arr = +new Date(S[i + 1].arrival);
      if (now < dep) return pointAt(path, along[i]);
      if (now <= arr) return pointAt(path, along[i] + (along[i + 1] - along[i]) * ((now - dep) / Math.max(1, arr - dep)));
    }
    return pointAt(path, path.length);
  };
  const running = () => new Date(t.stops[0].departure) - 120000 < Date.now() && Date.now() < +new Date(t.stops.at(-1).arrival) + 60000;
  const move = () => {
    if (!t) return;
    if (!running() || t.cancelled) return M.setFocus(null);
    const pos = gps ? [gps.lat, gps.lon] : estimate();
    M.setFocus(pos, t);
    if (!centred) { centred = true; M.centerOn(pos, 12); }
  };
  const render = () => {
    const now = Date.now();
    const S = t.stops;
    const next = S.findIndex((s) => new Date(s.arrival || s.departure) > now);
    const on = running();
    const ref = next < 0 ? S.at(-1) : S[next];
    const delay = delayOf(ref.scheduledArrival || ref.scheduledDeparture, ref.arrival || ref.departure, t.realTime);
    const opened = $('.alerts', root)?.open;
    const alerts = [...new Map([...(t.alerts || []), ...S.flatMap((s) => s.alerts || [])].map((a) => [a.headerText, a])).values()];
    const where = t.cancelled ? tr('tripCancelled')
      : !on ? (now < new Date(S[0].departure) ? tr(sameDay(S[0].departure, now) ? 'leavesAt' : 'leavesOn', { day: day(S[0].departure), time: time(S[0].departure) }) : tr('tripOver'))
      : next <= 0 ? tr('leavesAt', { time: time(S[0].departure) }) : tr('nextStop', { place: S[next].name, time: time(S[next].arrival) });
    const source = !on || t.cancelled ? '' : gps ? tr('srcGps', { time: time(gps.at) }) : tr(t.realTime ? 'srcLive' : 'srcPlan');
    root.innerHTML = `${nav}<div class="triphead">${plate(t)}<div><h1>${esc(S[0].name)} – ${esc(S.at(-1).name)}</h1><p class="note">${kindLabel(t)}, ${esc(t.agencyName)}</p></div></div>
      <div class="status ${t.cancelled || delay >= 5 ? 'late' : ''}"><div class="big">${t.cancelled ? tr('bigCancelled') : delay === null ? tr('bigScheduled') : delay >= 1 ? tr('bigLate', { n: delay }) : delay <= -1 ? tr('early', { n: -delay }) : tr('bigOnTime')}</div><p>${esc(where)}</p>${source ? `<p class="note">${fixDot(gps)} ${source}</p>` : ''}</div>
      ${alertsHtml(alerts).replace('<details', `<details${opened ? ' open' : ''}`)}
      <ol class="line" style="--line:${lineColors(t).bg}">${S.map((s, i) => `<li class="${next < 0 || i < next ? 'past' : i === next && on ? 'next' : ''}${s.cancelled ? ' off' : ''}">
        ${stopTime(i ? s.scheduledArrival || s.scheduledDeparture : s.scheduledDeparture, i ? s.arrival || s.departure : s.departure, t.realTime)}
        <button data-act="stop" data-p="${esc(packPlace({ ...s, id: s.stopId }))}">${esc(s.name)}</button>${s.cancelled ? `<span class="delay late">${tr('skipped')}</span>` : s.track ? `<small>${esc(tr('platform', { n: s.track }))}</small>` : ''}</li>`).join('')}</ol>`;
  };

  poll(async () => {
    try {
      const fresh = await api.trip(id, signal);
      const firstLoad = !t;
      t = fresh;
      if (firstLoad) {
        path = track(decodePolyline(t.legGeometry.points, t.legGeometry.precision ?? 6));
        along = projectStops(path, t.stops);
        M.drawLines([{ points: path.points, color: lineColors(t).bg, stops: t.stops.map((s, i) => ({ ...s, big: !i || i === t.stops.length - 1 })) }]);
      }
      gps = running() ? await api.gpsFixes(signal).then((m) => m.get(api.tripKey(t.tripId)) || null).catch(() => null) : null;
      if (signal.aborted) return;
      render();
      move();
    } catch (e) {
      if (signal.aborted || t) return;
      root.innerHTML = nav + (e.status === 404 || e.status === 400 ? `<div class="empty"><p><strong>${tr('tripGone')}</strong></p><p>${tr('tripGoneHelp')}</p></div>` : problem(tr('tripFailed')));
    }
  }, 20000);
  timers.push(setInterval(move, 1000));
}

/* ---------- events ---------- */
function toggleSaved(key, item, same) {
  const list = store.get(key, []);
  const i = list.findIndex(same);
  if (i >= 0) list.splice(i, 1); else list.unshift(item);
  store.set(key, list.slice(0, 20));
  return i < 0;
}

const actions = {
  retry: route,
  back: (b) => back(b.dataset.to),
  fav: (b) => { const r = store.get('routes', [])[b.dataset.i]; state.from = r.from; state.to = r.to; picker.from.set(r.from); picker.to.set(r.to); submit(); },
  unfav: (b) => { const l = store.get('routes', []); l.splice(b.dataset.i, 1); store.set('routes', l); showShortcuts(); },
  star: () => { const { from, to } = state.results.ask; toast(toggleSaved('routes', { from, to }, (f) => routeKey(f) === routeKey({ from, to })) ? tr('routeSaved') : tr('routeRemoved')); showResults(); },
  starstop: (b) => { const on = toggleSaved('stops', state.stop, (s) => s.name === state.stop.name); b.textContent = on ? '★' : '☆'; b.setAttribute('aria-pressed', on); toast(on ? tr('stopSaved') : tr('stopRemoved')); },
  journey: (b) => { state.journey = state.results.itineraries[b.dataset.i]; go('potovanje'); },
  page: (b) => page(b.dataset.dir, b),
  trip: (b) => go('voznja', { id: b.dataset.id, z: b.dataset.tab }),
  stop: (b) => go('odhodi', { p: b.dataset.p, ...(b.dataset.s ? { s: b.dataset.s } : {}) }),
  pole: (b) => pickSide(b.dataset.id),
  side: (b) => go('odhodi', { p: packPlace(state.stop), ...(state.side ? { s: state.side } : {}), ...(b.dataset.v === 'prihodi' ? { v: 'prihodi' } : {}) }),
  near: showNear,
  map: (b) => {
    state.mapOn = !state.mapOn;
    b.setAttribute('aria-pressed', state.mapOn);
    document.body.classList.remove('low');
    document.body.classList.toggle('mapon', state.mapOn);
    $('#panel').scrollTop = 0;
    if (state.mapOn) showStopOnMap();
  },
  share: async () => {
    // A journey lives in memory only, so share the search that produced it.
    const url = document.body.dataset.view === 'potovanje' ? `${location.origin}${location.pathname}${state.results?.key || '#pot'}` : location.href;
    try { if (navigator.share) await navigator.share({ title: document.title, url }); else { await navigator.clipboard.writeText(url); toast(tr('copied')); } } catch { /* cancelled */ }
  },
};
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) actions[b.dataset.act](b); });
$('#search').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
$('#swap').addEventListener('click', () => {
  [state.from, state.to] = [picker.to.value, picker.from.value];
  picker.from.set(state.from); picker.to.set(state.to);
  if (state.from && state.to && state.results) submit();
});
for (const r of document.querySelectorAll('[name=mode]')) r.addEventListener('change', () => setMode(r.value));
function guardCats(id, then) {
  $(`#${id}`).addEventListener('change', (e) => { if (!catsOf(id).size) { e.target.checked = true; toast(tr('oneMode')); } then(); });
}
guardCats('cats', () => { if (state.results && picker.from.value && picker.to.value) submit(); });
guardCats('vcats', renderFleet);
$('#vsearch').addEventListener('input', renderFleet);
$('#grip').addEventListener('click', () => { const low = document.body.classList.toggle('low'); $('#grip').setAttribute('aria-expanded', !low); });
$('#locate').addEventListener('click', async () => {
  try { const pos = await locate(); M.showMe(pos); M.centerOn(pos, 15); } catch { toast(tr('noLocation')); }
});
$('#about-open').addEventListener('click', () => $('#about').showModal());
window.addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
