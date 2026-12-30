// Data access. Everything runs in the browser; there is no backend and no key.
import { feedOf, lineName, category, metres, sameStopName, groupSides, nameSides } from './util.js';
import { lang } from './i18n.js';

const API = 'https://api.transitous.org/api';
const GPS = 'https://api.beta.brezavta.si';
export const SLOVENIA = { min: [45.42, 13.37], max: [46.88, 16.61] };
const CACHE = 'sipt-data';

async function getJson(url, { signal, cacheKey } = {}) {
  try {
    const timeout = AbortSignal.timeout(20000);
    const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const data = await res.json();
    if (cacheKey && 'caches' in window) {
      const body = JSON.stringify({ savedAt: Date.now(), data });
      caches.open(CACHE).then((c) => c.put(cacheKey, new Response(body))).catch(() => {});
    }
    return data;
  } catch (err) {
    if (signal?.aborted) throw err;
    // Offline: fall back to the last saved answer for the same question.
    if (cacheKey && 'caches' in window) {
      const hit = await caches.open(CACHE).then((c) => c.match(cacheKey)).catch(() => null);
      if (hit) { const { savedAt, data } = await hit.json(); return { ...data, savedAt }; }
    }
    throw err;
  }
}

const query = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();
const cacheUrl = (name, params) => `./__data/${name}?${query(params)}`;

export async function geocode(text, { stopsOnly = false, signal } = {}) {
  const list = await getJson(`${API}/v1/geocode?${query({
    text, language: lang, type: stopsOnly ? 'STOP' : undefined, place: '46.12,14.82', placeBias: 4,
    min: SLOVENIA.min.join(), max: SLOVENIA.max.join(),
  })}`, { signal });
  const out = [];
  for (const m of list) {
    const area = m.areas?.find((a) => a.default)?.name || '';
    const p = { type: m.type, id: m.type === 'STOP' ? m.id : undefined, name: m.name, area, lat: m.lat, lon: m.lon, modes: m.modes || [] };
    // The same station can come from several national feeds; keep one, preferring the Slovenian id.
    // The city feed calls it "Tivoli", the national one "Ljubljana Tivoli".
    const twin = out.find((o) => {
      const d = metres([o.lat, o.lon], [p.lat, p.lon]);
      return o.type === p.type && (o.name === p.name ? d < 300 : p.type === 'STOP' && d < 80 && sameStopName(o.name, p.name));
    });
    if (!twin) out.push(p);
    else if (p.id?.startsWith('si-') && !twin.id?.startsWith('si-')) Object.assign(twin, p, { modes: [...new Set([...twin.modes, ...p.modes])] });
  }
  return out.slice(0, 8);
}

const transit = (it) => it.legs.filter((l) => l.tripId);

/** The same international train is often listed by two railways, a few minutes apart. Keep the domestic entry. */
function dedupeItineraries(list) {
  const out = [];
  for (const it of list) {
    const key = trainKey(it);
    const i = out.findIndex((o) => key && trainKey(o) === key
      && Math.abs(new Date(o.startTime) - new Date(it.startTime)) < 11 * 60000);
    if (i < 0) out.push(it);
    else if (foreign(out[i]) > foreign(it)) out[i] = it;
  }
  return out;
}
/** Train numbers of a rail-only journey; empty for anything with a bus line, where repeats are real departures. */
const trainNo = (t) => (category(t) === 'rail' && /(\d+)$/.exec(lineName(t))?.[1]) || '';
const trainKey = (it) => { const n = transit(it).map(trainNo); return n.every(Boolean) ? n.join('|') : ''; };
const foreign = (it) => transit(it).filter((l) => feedOf(l.tripId) !== 'si-nap' || l.tripId.includes('INTL-')).length;

/**
 * Journey search. `cats` is a Set of rail | intercity | city.
 * The service filters by vehicle type only, so bus categories are filtered here.
 */
export async function plan({ from, to, when, arriveBy, cats, cursor }, signal) {
  const all = cats.size === 3;
  const base = {
    fromPlace: `${from.lat},${from.lon}`, toPlace: `${to.lat},${to.lon}`, arriveBy: arriveBy || undefined,
    maxPreTransitTime: 1500, maxPostTransitTime: 1500, maxTransfers: 5, language: lang, pageCursor: cursor,
  };
  const ask = (transitModes, numItineraries) => getJson(
    `${API}/v6/plan?${query({ ...base, transitModes, numItineraries, time: (when || new Date()).toISOString() })}`,
    { signal, cacheKey: cursor ? undefined : cacheUrl('plan', { ...base, transitModes, time: when?.toISOString() }) },
  );
  const jobs = all ? [ask('RAIL,BUS,COACH', 6)]
    : cats.has('rail') ? [ask('RAIL,BUS,COACH', 14), ask('RAIL', 6)]
    : [ask('BUS,COACH', 14)];
  // Only the first answer drives paging; the train-only one just fills gaps.
  const [main, extra] = await Promise.all(cursor ? jobs.slice(0, 1) : jobs);
  const seen = new Set();
  const list = [...main.itineraries, ...(extra?.itineraries || [])]
    .filter((it) => transit(it).length && transit(it).every((l) => cats.has(category(l))))
    .filter((it) => { const k = transit(it).map((l) => l.tripId).join(); return !seen.has(k) && seen.add(k); })
    .sort((a, b) => new Date(transit(a)[0].scheduledStartTime) - new Date(transit(b)[0].scheduledStartTime));
  return { itineraries: dedupeItineraries(list), direct: main.direct || [], prev: main.previousPageCursor, next: main.nextPageCursor, savedAt: main.savedAt };
}

export async function board(stop, { arrivals = false } = {}, signal) {
  const params = { stopId: stop.id, center: `${stop.lat},${stop.lon}`, radius: 150, n: 60, language: lang, arriveBy: arrivals, direction: 'LATER' };
  const data = await getJson(`${API}/v6/stoptimes?${query(params)}`, { signal, cacheKey: cacheUrl('board', params) });
  const field = arrivals ? 'scheduledArrival' : 'scheduledDeparture';
  const rows = [];
  for (const r of data.stopTimes) {
    if (r.pickupDropoffType === 'NOT_ALLOWED' && !r.cancelled) continue;
    // The opposite side of a wide road can be over 100 m away; other stops count only when they are next to this one.
    if (metres([stop.lat, stop.lon], [r.place.lat, r.place.lon]) > 80 && !sameStopName(r.place.name, stop.name)) continue;
    const i = rows.findIndex((o) => trainNo(r) && trainNo(o) === trainNo(r)
      && Math.abs(new Date(o.place[field]) - new Date(r.place[field])) < 11 * 60000);
    if (i < 0) rows.push(r);
    else if (feedOf(rows[i].tripId) !== 'si-nap' && feedOf(r.tripId) === 'si-nap') rows[i] = r;
  }
  return { rows, sides: nameSides(groupSides(rows.map((r) => r.place), rows), rows), savedAt: data.savedAt };
}

export async function trip(id, signal) {
  const data = await getJson(`${API}/v6/trip?${query({ tripId: id, language: lang })}`, { signal });
  const leg = data.legs[0];
  return { ...leg, stops: [leg.from, ...(leg.intermediateStops || []), leg.to] };
}

/**
 * Slovenian services running now, one entry per stop-to-stop segment.
 * Coarse geometry (precision 3) keeps the country-wide refresh near 200 kB; pass a box for street-level detail.
 */
export async function vehicles({ box = SLOVENIA, precision = 3 } = {}, signal) {
  const now = Date.now();
  const list = await getJson(`${API}/v6/map/trips?${query({
    min: box.min.join(), max: box.max.join(), zoom: 13, precision,
    startTime: new Date(now).toISOString(), endTime: new Date(now + 90000).toISOString(),
  })}`, { signal });
  return list.filter((s) => feedOf(s.trips[0].tripId).startsWith('si-'));
}

/** Stops around a point, one entry per side of the road, nearest first. */
export async function stopsNear(lat, lon, signal) {
  const [dLat, dLon] = [0.009, 0.013];
  const [list, next] = await Promise.all([
    getJson(`${API}/v6/map/stops?${query({
      min: `${lat - dLat},${lon - dLon}`, max: `${lat + dLat},${lon + dLon}`, language: lang,
    })}`, { signal }),
    // Upcoming departures tell where each side leads; without them the list still works.
    getJson(`${API}/v6/stoptimes?${query({ center: `${lat},${lon}`, radius: 600, n: 150, language: lang, direction: 'LATER' })}`, { signal })
      .then((d) => d.stopTimes, () => []),
  ]);
  const sides = groupSides(list.filter((s) => s.stopId.startsWith('si-')), next)
    .map((s) => ({ ...s, distance: metres([lat, lon], [s.lat, s.lon]) }))
    .sort((a, b) => a.distance - b.distance).slice(0, 12);
  return nameSides(sides, next).map((s) => ({ ...s, type: 'STOP', id: s.ids[0], area: '', modes: [] }));
}

const FEEDS = { IJPP: 'si-nap', LPP: 'si-lpp', MARPROM: 'si-maribor' };
/** Trip id without its service day, e.g. si-nap_497162. */
export const tripKey = (tripId) => tripId.split('_').slice(2).join('_');

/**
 * GPS fixes of vehicles on the road, keyed by tripKey. brezavta.si names trips FEED:id,
 * Transitous names them date_time_feed_id; the id itself is the same in both.
 */
export async function gpsFixes(signal) {
  const list = await getJson(`${GPS}/vehicles/locations`, { signal });
  const out = new Map();
  for (const v of list) {
    const i = String(v.trip_id).indexOf(':');
    const prefix = String(v.trip_id).slice(0, i);
    const at = v.timestamp * 1000;
    if (i < 0 || !v.lat || !v.lon || Date.now() - at > 180000) continue;
    const key = `${FEEDS[prefix] || `si-${prefix.toLowerCase()}`}_${v.trip_id.slice(i + 1)}`;
    if (!out.has(key) || out.get(key).at < at) out.set(key, { lat: v.lat, lon: v.lon, at });
  }
  return out;
}
