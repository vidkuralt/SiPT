// Accessible place picker with recent places and "my location".
import { $, esc, store } from './util.js';
import { geocode } from './api.js';

const RAILISH = /RAIL|LONG_DISTANCE|SUBURBAN/;
export const placeKind = (p) => {
  if (p.type !== 'STOP') return p.type === 'ADDRESS' ? 'naslov' : 'kraj';
  const rail = p.modes.some((m) => RAILISH.test(m));
  const bus = p.modes.some((m) => /BUS|COACH/.test(m));
  return rail && bus ? 'vlak in avtobus' : rail ? 'vlak' : 'avtobus';
};

export function locate() {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error('no geolocation'));
    navigator.geolocation.getCurrentPosition((p) => ok([p.coords.latitude, p.coords.longitude]), fail, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  });
}

let uid = 0;

export function combo(root, { stopsOnly = false, onPick, onError }) {
  const input = $('input', root);
  const key = stopsOnly ? 'recentStops' : 'recentPlaces';
  const list = document.createElement('ul');
  list.id = `lb${++uid}`;
  list.className = 'options';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  root.append(list);
  Object.entries({ role: 'combobox', 'aria-expanded': 'false', 'aria-controls': list.id, 'aria-autocomplete': 'list' }).forEach(([k, v]) => input.setAttribute(k, v));

  let value = null, items = [], active = -1, ctl, timer;

  function render(next, message = '') {
    items = next;
    active = -1;
    list.innerHTML = items.map((p, i) => `<li role="option" id="${list.id}-${i}" data-i="${i}">${p.here ? '<b>Moja lokacija</b>' : `<b>${esc(p.name)}</b><small>${esc([p.area !== p.name && p.area, placeKind(p)].filter(Boolean).join(', '))}</small>`}</li>`).join('')
      + (message ? `<li class="msg">${esc(message)}</li>` : '');
    open(items.length > 0 || !!message);
  }
  function open(on) {
    list.hidden = !on;
    input.setAttribute('aria-expanded', on);
    if (!on) input.removeAttribute('aria-activedescendant');
  }
  function recents() {
    return [...(stopsOnly ? [] : [{ here: true }]), ...store.get(key, [])];
  }
  function mark(i) {
    active = (i + items.length) % items.length;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', n === active));
    input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    list.children[active].scrollIntoView({ block: 'nearest' });
  }
  async function choose(p) {
    open(false);
    if (p.here) {
      input.value = 'Iščem lokacijo …';
      try {
        const [lat, lon] = await locate();
        p = { type: 'PLACE', name: 'Moja lokacija', area: '', lat, lon, modes: [] };
      } catch {
        input.value = '';
        return onError('Lokacije ni bilo mogoče dobiti. V brskalniku dovoli dostop do nje ali vpiši kraj.');
      }
    } else {
      store.set(key, [p, ...store.get(key, []).filter((r) => r.name !== p.name || r.area !== p.area)].slice(0, 6));
    }
    set(p);
    onPick(p);
  }
  function set(p) {
    value = p;
    input.value = p ? p.name : '';
  }
  /** Resolves typed text that was never picked from the list. */
  async function resolve() {
    if (value) return value;
    const text = input.value.trim();
    if (text.length < 2) return null;
    clearTimeout(timer);
    const [first] = await geocode(text, { stopsOnly });
    if (first) set(first);
    open(false);
    return first || null;
  }

  input.addEventListener('focus', () => { input.select(); if (!input.value || value) render(recents()); });
  input.addEventListener('blur', () => setTimeout(() => open(false), 150));
  input.addEventListener('input', () => {
    value = null;
    clearTimeout(timer);
    ctl?.abort();
    const text = input.value.trim();
    if (text.length < 2) return render(recents());
    timer = setTimeout(async () => {
      ctl = new AbortController();
      const { signal } = ctl;
      try {
        const found = await geocode(text, { stopsOnly, signal });
        if (document.activeElement === input) render(found, found.length ? '' : 'Ni zadetkov. Preveri črkovanje.');
      } catch { if (!signal.aborted) render([], 'Iskanje krajev trenutno ne deluje. Preveri povezavo.'); }
    }, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active < 0 ? -1 : active - 1); }
    else if (e.key === 'Escape') open(false);
    else if (e.key === 'Enter' && (active >= 0 || (!value && items.length && !items[0].here))) { e.preventDefault(); choose(items[Math.max(0, active)]); }
  });
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) choose(items[li.dataset.i]); });

  return { set, resolve, get value() { return value; }, focus: () => input.focus() };
}
