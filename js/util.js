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
