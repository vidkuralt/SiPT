// Shared helpers: formatting, categories, geometry.
import { t as tr, lang, locale } from './i18n.js';

const TZ = 'Europe/Ljubljana';
const timeFmt = new Intl.DateTimeFormat(locale, { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat(locale, { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });

export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const time = (iso) => (iso ? timeFmt.format(new Date(iso)) : '');
export const day = (iso) => dayFmt.format(new Date(iso));
export const sameDay = (a, b) => dayKey.format(new Date(a)) === dayKey.format(new Date(b));

export function duration(seconds) {
  const m = Math.max(0, Math.round(seconds / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

export function relative(iso, now = Date.now()) {
  const m = Math.round((new Date(iso) - now) / 60000);
  if (m < 0) return tr('departed');
  if (m === 0) return tr('nowShort');
  return m < 60 ? tr('inMin', { n: m }) : '';
}

/** Delay in whole minutes, or null when the source has no live data. */
export function delayOf(scheduled, actual, live = true) {
  if (!live || !scheduled || !actual) return null;
  return Math.round((new Date(actual) - new Date(scheduled)) / 60000);
}

export function delayBadge(min, { quiet = false } = {}) {
  if (min === null) return quiet ? '' : `<span class="delay none">${tr('scheduled')}</span>`;
  if (min >= 1) return `<span class="delay ${min >= 5 ? 'late' : 'slight'}">+${min} min</span>`;
  if (min <= -1) return `<span class="delay slight">${tr('early', { n: -min })}</span>`;
  return `<span class="delay ok">${tr('onTime')}</span>`;
}

const RAIL = new Set(['RAIL', 'HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_FAST_RAIL', 'REGIONAL_RAIL', 'SUBURBAN']);

/** Trip ids look like 20261228_08:05_si-nap_497260; the third part names the feed. */
export const feedOf = (tripId = '') => tripId.split('_')[2] || '';
export const isReplacementBus = (t) => t.mode === 'BUS' && /^BUS \d+/.test(t.displayName || '');

/** rail | intercity | city. Rail replacement buses count as rail, because they run on train tickets. */
export function category(t) {
  if (RAIL.has(t.mode) || isReplacementBus(t)) return 'rail';
  const feed = feedOf(t.tripId);
  return feed.startsWith('si-') && feed !== 'si-nap' ? 'city' : 'intercity';
}

export function kindLabel(t) {
  if (isReplacementBus(t)) return tr('kindReplacement');
  return tr({ rail: 'train', intercity: 'kindIntercity', city: 'kindCity' }[category(t)]);
}

export const lineName = (t) => String(t.displayName || t.routeShortName || '?').replace(/^0+(?=\d)/, '');

function inkFor(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.19 ? '#101b30' : '#fff';
}

export function lineColors(t) {
  const raw = /^[0-9a-f]{6}$/i.test(t.routeColor || '') ? t.routeColor : { rail: '29ace2', intercity: '5b6b86', city: '2f7d4f' }[category(t)];
  return { bg: `#${raw}`, ink: inkFor(raw) };
}

/** Position source at a glance: a pulsing dot for a GPS fix, a hollow ring for an estimate. */
export const fixDot = (gps) => `<span class="fix ${gps ? 'gps' : 'est'}" title="${tr(gps ? 'posGps' : 'posEst')}"><span class="sr">${tr(gps ? 'posGps' : 'posEst')}</span></span>`;

export function plate(t) {
  const { bg, ink } = lineColors(t);
  return `<span class="plate ${category(t)}" style="background:${bg};color:${ink}">${esc(lineName(t))}</span>`;
}

/** "Ljubljana - Maribor" -> "Maribor"; falls back to the last stop of the trip. */
export const destination = (t) => t.tripTo?.name || (t.headsign || '').split(' - ').pop();

export function metres(a, b) {
  const k = Math.PI / 180;
  const x = (b[1] - a[1]) * k * Math.cos(((a[0] + b[0]) / 2) * k);
  const y = (b[0] - a[0]) * k;
  return Math.hypot(x, y) * 6371000;
}

export const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** City feeds say "Tivoli" where the national one says "Ljubljana Tivoli". */
export function sameStopName(a, b) {
  const [x, y] = [fold(a), fold(b)];
  return x === y || x.endsWith(` ${y}`) || y.endsWith(` ${x}`);
}

const TOWN = /^(ljub|mari|celj|kran|kope|novo|mest)/;
const words = (name) => (fold(name).match(/[a-z0-9]{4,}/g) || []).map((w) => w.slice(0, 4)).filter((w) => !TOWN.test(w));
/** Looser than sameStopName, for feeds that abbreviate: "Ul. Pariške komune" and "Maribor Ul.Pariške komune". */
const alike = (a, b) => sameStopName(a, b) || words(a).some((w) => words(b).includes(w));

/** Average travel direction at each stop, from where its trips start to where they end: Map stopId -> [x, y]. */
function headings(rows) {
  const unit = (a, b) => {
    const x = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180), y = b.lat - a.lat, h = Math.hypot(x, y);
    return h ? [x / h, y / h] : [0, 0];
  };
  const out = new Map();
  for (const { place, tripFrom, tripTo } of rows) {
    if (!tripFrom?.lat || !tripTo?.lat) continue;
    const a = unit(place, tripTo), b = unit(place, tripFrom), o = out.get(place.stopId) || [0, 0];
    out.set(place.stopId, [o[0] + a[0] - b[0], o[1] + a[1] - b[1]]);
  }
  for (const o of out.values()) { const h = Math.hypot(...o) || 1; o[0] /= h; o[1] /= h; }
  return out;
}

const stopFeed = (id) => id.split('_')[0];
/**
 * Groups stop records into physical sides of the road. City and national feeds list the same pole separately,
 * often under another name and some metres off, so records are matched by distance and travel direction.
 * Two records of the same feed are always different poles. All rail records form one group.
 * Takes [{stopId, name, lat, lon, modes}] and departures, returns [{ids, names, name, lat, lon, rail}] in a stable order.
 */
export function groupSides(stops, rows = []) {
  const dir = headings(rows);
  const groups = [...new Map(stops.map((s) => [s.stopId, s])).values()]
    .sort((a, b) => (a.stopId < b.stopId ? -1 : 1))
    .map((s) => ({ ids: [s.stopId], names: [s.name], name: s.name, lat: s.lat, lon: s.lon, rail: (s.modes || []).some((m) => RAIL.has(m)) }));
  const near = [], far = [];
  groups.forEach((a, i) => groups.slice(i + 1).forEach((b) => {
    if (a.rail !== b.rail) return;
    const d = metres([a.lat, a.lon], [b.lat, b.lon]);
    if (a.rail) { if (d < 400) near.push([d, a, b]); return; }
    if (stopFeed(a.ids[0]) === stopFeed(b.ids[0])) return;
    const u = dir.get(a.ids[0]), v = dir.get(b.ids[0]);
    const same = u && v ? u[0] * v[0] + u[1] * v[1] : 0; // 1 = same way, -1 = opposite, 0 = unknown
    const foreign = !a.ids[0].startsWith('si-') || !b.ids[0].startsWith('si-');
    const kin = alike(a.name, b.name);
    const cost = d + 30 * (1 - same);
    if (d < 15 || (d < 30 && foreign) || (d < 60 && kin && same > -0.5)) near.push([cost, a, b]);
    else if (d < 160 && same > 0.5 && sameStopName(a.name, b.name)) far.push([cost, a, b]);
  }));
  const home = new Map(groups.map((g) => [g, g]));
  const byCost = (p, q) => p[0] - q[0];
  // Close pairs first; the distant ones only join records that are still without a partner.
  for (const [, a, b] of [...near.sort(byCost), ...far.sort(byCost)]) {
    const [x, y] = [home.get(a), home.get(b)];
    if (x === y || (!x.rail && x.ids.some((m) => y.ids.some((n) => stopFeed(m) === stopFeed(n))))) continue;
    x.ids.push(...y.ids);
    x.names.push(...y.names);
    for (const [g, h] of home) if (h === y) home.set(g, x);
  }
  return [...new Set(home.values())];
}

/** "DOLGI MOST P+R" -> "Dolgi Most P+R"; short words stay, they are usually abbreviations. */
const calm = (s) => s.replace(/\p{Lu}{4,}/gu, (w) => w[0] + w.slice(1).toLowerCase());

/** Adds `towards` to every side: up to three destinations that tell it apart from the other sides of the same stop. */
export function nameSides(sides, rows) {
  const tallies = sides.map((side) => {
    const tally = new Map();
    for (const r of rows) {
      const name = side.ids.includes(r.place.stopId) && destination(r);
      if (!name || side.names.some((n) => sameStopName(name, n))) continue;
      const o = tally.get(fold(name)) || { name: calm(name), n: 0, city: category(r) === 'city' };
      o.n++;
      tally.set(fold(name), o);
    }
    return tally;
  });
  return sides.map((side, i) => {
    const elsewhere = (key) => sides.reduce((n, o, j) => n + (j !== i && o.names.some((n) => side.names.some((m) => sameStopName(n, m))) ? tallies[j].get(key)?.n || 0 : 0), 0);
    const all = [...tallies[i]].map(([key, o]) => ({ ...o, score: o.n - elsewhere(key) })).sort((a, b) => b.score - a.score);
    const own = all.filter((o) => o.score > 0);
    const list = own.length ? own : all;
    // The main regional and the main city destination first, so both kinds of passenger recognise the side.
    const lead = [list.find((o) => !o.city), list.find((o) => o.city)].filter(Boolean);
    return { ...side, towards: [...new Set([...lead, ...list])].slice(0, 3).map((o) => o.name).join(', ') };
  });
}

export function decodePolyline(str, precision) {
  const f = 10 ** precision;
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, res = 0, b;
    do { b = str.charCodeAt(i++) - 63; res += (b & 31) * 2 ** shift; shift += 5; } while (b >= 32);
    return res % 2 ? -(res + 1) / 2 : res / 2;
  };
  while (i < str.length) { lat += next(); lon += next(); out.push([lat / f, lon / f]); }
  return out;
}

/** Wraps a point list with cumulative distances so positions can be looked up quickly. */
export function track(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + metres(points[i - 1], points[i]));
  return { points, cum, length: cum[cum.length - 1] };
}

export function pointAt(tr, dist) {
  const { points, cum } = tr;
  if (points.length < 2 || dist <= 0) return points[0];
  if (dist >= tr.length) return points[points.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= dist) lo = mid; else hi = mid; }
  const t = (dist - cum[lo]) / (cum[hi] - cum[lo] || 1);
  return [points[lo][0] + (points[hi][0] - points[lo][0]) * t, points[lo][1] + (points[hi][1] - points[lo][1]) * t];
}

/** Distance along the track for each stop, always moving forward so loops do not jump ahead. */
export function projectStops(tr, stops) {
  const { points, cum } = tr;
  let from = 0, base = 0, prev = null;
  return stops.map((s) => {
    const p = [s.lat, s.lon];
    const limit = prev ? base + metres(prev, p) * 3 + 1500 : 1500;
    let best = Infinity, at = base, seg = from;
    const kx = Math.cos((p[0] * Math.PI) / 180);
    for (let i = from; i < points.length - 1 && cum[i] <= limit; i++) {
      const [a, b] = [points[i], points[i + 1]];
      const dx = (b[1] - a[1]) * kx, dy = b[0] - a[0];
      const t = Math.min(1, Math.max(0, ((p[1] - a[1]) * kx * dx + (p[0] - a[0]) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(a[1] * kx + dx * t - p[1] * kx, a[0] + dy * t - p[0]);
      const along = cum[i] + (cum[i + 1] - cum[i]) * t;
      if (d < best && along >= base) { best = d; at = along; seg = i; }
    }
    from = seg; base = at; prev = p;
    return at;
  });
}

export const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`sipt.${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`sipt.${key}`, JSON.stringify(value)); } catch { /* private mode */ } },
};

const inEnglish = (a) => /\/en\//.test(a.url || '');
const period = (a) => JSON.stringify(a.impactPeriod || []);

/**
 * Current alerts, each once. The railway feed repeats every alert in English: Slovenian readers get the
 * original, everyone else the English text, and the original only where no English one covers the same period.
 */
export function activeAlerts(list = [], now = Date.now()) {
  const seen = new Set();
  const english = new Set(list.filter(inEnglish).map(period));
  return list.filter((a) => {
    const hidden = lang === 'sl' ? inEnglish(a) : !inEnglish(a) && english.has(period(a));
    if (hidden || seen.has(a.headerText)) return false;
    seen.add(a.headerText);
    const p = a.impactPeriod;
    return !p?.length || p.some((r) => (!r.start || new Date(r.start) <= now) && (!r.end || new Date(r.end) >= now));
  });
}

export function alertsHtml(list) {
  const alerts = activeAlerts(list);
  if (!alerts.length) return '';
  return `<details class="alerts"><summary>${tr('notices', { n: alerts.length })}</summary>${alerts
    .map((a) => `<div><strong>${esc(a.headerText)}</strong><p>${esc(a.descriptionText)}</p>${/^https:\/\//.test(a.url || '') ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${tr('moreAt')}</a>` : ''}</div>`)
    .join('')}</details>`;
}
