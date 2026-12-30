// Leaflet map: vehicles, journey lines and stops.
import { esc, category, lineName, lineColors, decodePolyline, track, pointAt } from './util.js';
import { t as tr } from './i18n.js';
import { SLOVENIA } from './api.js';

const L = window.L;
let map, lines, fleet, focusMarker, me;
const markers = new Map();
let onPick = () => {};

export function initMap(el, pick) {
  onPick = pick;
  map = L.map(el, { zoomControl: false, attributionControl: true, minZoom: 7, maxBounds: [[44.2, 11.5], [48, 18.5]] });
  map.fitBounds([SLOVENIA.min, SLOVENIA.max]);
  L.control.zoom({ position: 'topright', zoomInTitle: tr('zoomIn'), zoomOutTitle: tr('zoomOut') }).addTo(map);
  map.attributionControl.setPrefix('');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, ' + `${tr('timetables')} <a href="https://transitous.org/sources/">Transitous</a>`,
  }).addTo(map);
  fleet = L.layerGroup();
  lines = L.layerGroup().addTo(map);
  const zoomClass = () => el.classList.toggle('far', map.getZoom() < 11);
  map.on('zoomend', zoomClass);
  zoomClass();
  // Unfolding or rotating the device changes the width: keep the same place in the middle. Moving the list only trims the map.
  let width = el.clientWidth;
  new ResizeObserver(() => { map.invalidateSize({ pan: el.clientWidth !== width, animate: false }); width = el.clientWidth; }).observe(el);
  setInterval(tick, 1000);
}

/** Visible box, when zoomed in far enough for street-level geometry to matter. */
export function detailBox() {
  if (map.getZoom() < 13) return null;
  const b = map.getBounds().pad(0.15);
  return { min: [b.getSouth(), b.getWest()], max: [b.getNorth(), b.getEast()] };
}
export const onMove = (fn) => map.on('moveend', fn);
const vehicleState = (v) => `${v.delay >= 5 ? 'late' : ''} ${v.gps ? '' : 'est'}`;
function vehicleIcon(t, extra = '') {
  const { bg, ink } = lineColors(t);
  return L.divIcon({ className: `veh ${category(t)} ${extra}`, iconSize: [0, 0], html: `<span style="background:${bg};color:${ink}">${esc(lineName(t))}</span>` });
}

/** GPS when there is a fix, otherwise a point between two stops estimated from the live (or scheduled) times of the segment. */
function vehiclePosition(v, now) {
  if (v.gps) return [v.gps.lat, v.gps.lon];
  const t = (now - v.dep) / Math.max(1, v.arr - v.dep);
  return pointAt(v.track, v.track.length * Math.min(1, Math.max(0, t)));
}

export function setVehicles(list) {
  const seen = new Set();
  for (const v of list) {
    seen.add(v.tripId);
    if (!v.track) v.track = track(decodePolyline(v.polyline, v.precision));
    let m = markers.get(v.tripId);
    if (!m) {
      m = L.marker(vehiclePosition(v, Date.now()), { icon: vehicleIcon(v, vehicleState(v)), keyboard: false });
      m.on('click', () => onPick(m.v.tripId));
      m.addTo(fleet);
      markers.set(v.tripId, m);
    } else if (m.look !== vehicleState(v)) m.setIcon(vehicleIcon(v, vehicleState(v)));
    m.look = vehicleState(v);
    m.v = v;
  }
  for (const [id, m] of markers) if (!seen.has(id)) { fleet.removeLayer(m); markers.delete(id); }
}

let fleetView = null;
/** The live view remembers where the person left the map; other views move it freely. */
export function showFleet(on) {
  const was = map.hasLayer(fleet);
  if (was && !on) fleetView = [map.getCenter(), map.getZoom()];
  map.invalidateSize({ animate: false, pan: false });
  if (on && !was) {
    fleet.addTo(map);
    if (fleetView) map.setView(...fleetView, { animate: false }); else map.fitBounds([SLOVENIA.min, SLOVENIA.max], { animate: false });
    tick();
  } else if (!on) fleet.remove();
}

function tick() {
  if (document.hidden || !map.hasLayer(fleet)) return;
  const now = Date.now();
  for (const m of markers.values()) m.setLatLng(vehiclePosition(m.v, now));
}

export function clearLines() {
  lines.clearLayers();
  focusMarker = null;
}

/** parts: [{points, color, walk, stops}] */
export function drawLines(parts, fit = true) {
  clearLines();
  const all = [];
  for (const p of parts) {
    if (p.points.length > 1) {
      if (!p.walk) L.polyline(p.points, { color: '#fff', weight: 9, opacity: 0.9, interactive: false }).addTo(lines);
      L.polyline(p.points, { color: p.color, weight: p.walk ? 4 : 5, dashArray: p.walk ? '1 8' : null, lineCap: 'round', interactive: false }).addTo(lines);
    }
    for (const s of p.stops || []) {
      L.circleMarker([s.lat, s.lon], { radius: s.big ? 7 : 4, color: '#101b30', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(esc(s.name)).addTo(lines);
    }
    all.push(...p.points);
  }
  if (fit && all.length) map.fitBounds(L.latLngBounds(all), { padding: [36, 36], maxZoom: 15, animate: false });
}

/** Sides of one stop: [{lat, lon, letter, label, on}]. Labels point away from each other. */
export function drawSides(sides, pick) {
  clearLines();
  const mid = sides.reduce((n, s) => n + s.lon, 0) / sides.length;
  sides.forEach((s, i) => {
    L.marker([s.lat, s.lon], { keyboard: false, icon: L.divIcon({ className: `pole${s.on ? ' on' : ''}`, iconSize: [28, 28], html: s.letter }) })
      .bindTooltip(esc(s.label), { className: 'poletip', permanent: sides.length < 4, direction: s.lon < mid ? 'left' : 'right', offset: [s.lon < mid ? -14 : 14, 0] })
      .on('click', () => pick(i)).addTo(lines);
  });
}

export function setFocus(pos, t) {
  if (!pos) { if (focusMarker) lines.removeLayer(focusMarker); focusMarker = null; return; }
  if (!focusMarker) focusMarker = L.marker(pos, { icon: vehicleIcon(t, 'focus'), keyboard: false, zIndexOffset: 1000 }).addTo(lines);
  else focusMarker.setLatLng(pos);
}

// Jumps rather than glides: a running zoom animation would override the next view's position.
export const centerOn = (pos, zoom = 14) => {
  map.invalidateSize({ animate: false, pan: false });
  map.setView(pos, Math.max(map.getZoom(), zoom), { animate: false });
};

export function showMe(pos) {
  if (me) me.setLatLng(pos);
  else me = L.circleMarker(pos, { radius: 8, color: '#fff', weight: 3, fillColor: '#0b63b0', fillOpacity: 1, interactive: false }).addTo(map);
}
