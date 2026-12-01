// Directions mode: a route by car, bike or on foot (Valhalla, from
// OpenStreetMap), turn-by-turn steps, and places along the route
// (restaurants, toilets, gas and more) read from OpenFreeMap's map tiles.

import { readPoints } from './mvt.js';

const L = window.L;
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const POI_TILES = 'https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf';
const POI_ZOOM = 14;
const MAX_TILES = 220;
const MODES = {
  auto: { label: 'Car', how: 'by car', buffer: 0.4 },
  bicycle: { label: 'Bike', how: 'by bike', buffer: 0.25 },
  pedestrian: { label: 'Walk', how: 'on foot', buffer: 0.2 },
};
// Place categories, matched on the OpenMapTiles poi class or subclass.
const CATEGORIES = [
  { id: 'food', label: 'Restaurants and fast food', colour: '#e8590c', on: true, match: (c) => c === 'restaurant' || c === 'fast_food' },
  { id: 'cafe', label: 'Cafés and bakeries', colour: '#a0522d', match: (c) => c === 'cafe' || c === 'bakery' || c === 'ice_cream' },
  { id: 'toilets', label: 'Toilets (restrooms)', colour: '#1c7ed6', on: true, match: (c) => c === 'toilets' },
  { id: 'fuel', label: 'Gas stations and EV charging', colour: '#2b8a3e', on: true, match: (c, s) => c === 'fuel' || s === 'charging_station' },
  { id: 'grocery', label: 'Groceries and convenience stores', colour: '#5c940d', match: (c, s) => c === 'grocery' || s === 'convenience' || s === 'supermarket' },
  { id: 'water', label: 'Drinking water', colour: '#15aabf', match: (c) => c === 'drinking_water' },
  { id: 'pharmacy', label: 'Pharmacies', colour: '#c2255c', match: (c) => c === 'pharmacy' },
  { id: 'atm', label: 'ATMs and banks', colour: '#495057', match: (c) => c === 'atm' || c === 'bank' },
  { id: 'lodging', label: 'Hotels', colour: '#7048e8', match: (c) => c === 'lodging' },
  { id: 'parking', label: 'Parking', colour: '#364fc7', match: (c) => c === 'parking' },
];

const MILES = /^en-(US|GB|LR|MM)/.test(navigator.language || '');
function fmtDist(km) {
  if (MILES) {
    const mi = km / 1.609344;
    return mi < 0.2 ? `${Math.round(km * 3280.84 / 10) * 10} ft` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  return km < 1 ? `${Math.round(km * 100) * 10} m` : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}
function fmtTime(s) {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Valhalla's encoded polyline, 6 decimal places.
function decodePolyline(str) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lon += d;
    }
    pts.push([lat / 1e6, lon / 1e6]);
  }
  return pts;
}

function tileXY(lat, lon, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n);
  return [Math.min(Math.max(x, 0), n - 1), Math.min(Math.max(y, 0), n - 1)];
}

// Distance from points to the route, and how far along it, on a local flat
// projection (fine at the scale of a route buffer).
function routeIndex(pts) {
  const lat0 = pts[0][0], kx = 111.32 * Math.cos((lat0 * Math.PI) / 180), ky = 110.574;
  const P = pts.map(([la, lo]) => [lo * kx, la * ky]);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const cell = 1; // km grid of segments
  const grid = new Map();
  for (let i = 0; i + 1 < P.length; i++) {
    const [ax, ay] = P[i], [bx, by] = P[i + 1];
    for (let gx = Math.floor(Math.min(ax, bx) / cell); gx <= Math.floor(Math.max(ax, bx) / cell); gx++) {
      for (let gy = Math.floor(Math.min(ay, by) / cell); gy <= Math.floor(Math.max(ay, by) / cell); gy++) {
        const k = `${gx},${gy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  }
  return {
    total: cum[cum.length - 1],
    // { off, along } in km, or null if further than maxKm.
    nearest(lat, lon, maxKm) {
      const x = lon * kx, y = lat * ky;
      let best = null;
      const r = Math.ceil(maxKm / cell);
      const gx0 = Math.floor(x / cell), gy0 = Math.floor(y / cell);
      const seen = new Set();
      for (let gx = gx0 - r; gx <= gx0 + r; gx++) {
        for (let gy = gy0 - r; gy <= gy0 + r; gy++) {
          for (const i of grid.get(`${gx},${gy}`) || []) {
            if (seen.has(i)) continue;
            seen.add(i);
            const [ax, ay] = P[i], [bx, by] = P[i + 1];
            const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
            const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
            const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
            if (d <= maxKm && (!best || d < best.off)) best = { off: d, along: cum[i] + t * Math.sqrt(len2) };
          }
        }
      }
      return best;
    },
  };
}

async function fetchTile(z, x, y) {
  const res = await fetch(POI_TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  if (!res.ok) return [];
  let bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return readPoints(bytes, 'poi', z, x, y);
}

export function setupDirections({ map, panel }) {
  const section = document.createElement('section');
  section.className = 'directions-panel';
  section.id = 'directions-section';
  section.innerHTML = `
    <h2>Directions</h2>
    <p class="hint small">Type places or addresses, or click the map: the first click sets the start and the next sets the end. Drag the pins to change the route.</p>
    <form id="dir-form" class="dir-form">
      <label>From <input type="text" id="dir-from" placeholder="Start: a place, address or click the map" autocomplete="off"></label>
      <label>To <input type="text" id="dir-to" placeholder="End: a place, address or click the map" autocomplete="off"></label>
      <div class="dir-row">
        <div class="dir-modes" role="radiogroup" aria-label="Travel by">
          ${Object.entries(MODES).map(([k, m], i) => `<label><input type="radio" name="dir-mode" value="${k}" ${i === 0 ? 'checked' : ''}> ${m.label}</label>`).join('')}
        </div>
        <button type="button" class="secondary" id="dir-swap" title="Swap start and end" aria-label="Swap start and end">⇅</button>
      </div>
      <div class="dir-row">
        <button type="submit" id="dir-go">Get directions</button>
        <button type="button" class="secondary" id="dir-clear">Clear</button>
      </div>
    </form>
    <p class="dir-status" id="dir-status" aria-live="polite"></p>
    <div id="dir-result" hidden>
      <p class="dir-summary" id="dir-summary"></p>
      <h3>Places along the route</h3>
      <div class="dir-cats" id="dir-cats"></div>
      <p class="hint small" id="dir-places-note"></p>
      <ol class="dir-places" id="dir-places"></ol>
      <h3>Steps</h3>
      <ol class="dir-steps" id="dir-steps"></ol>
    </div>`;
  panel.append(section);
  const $ = (id) => section.querySelector(`#${id}`);

  const pinIcon = (cls, text) => L.divIcon({ className: '', html: `<div class="dir-pin ${cls}">${text}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
  const routeLayer = L.layerGroup();
  const placesLayer = L.layerGroup();
  const renderer = L.canvas({ padding: 0.3 });
  let on = false, start = null, end = null, startMarker = null, endMarker = null;
  let route = null, places = [], routeToken = 0;
  const catOn = Object.fromEntries(CATEGORIES.map((c) => [c.id, !!c.on]));

  const mode = () => section.querySelector('input[name="dir-mode"]:checked').value;
  const status = (t) => { $('dir-status').textContent = t; };

  async function geocode(text) {
    const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) return { lat: Number(m[1]), lon: Number(m[2]), label: text.trim() };
    const vb = map.getBounds().pad(2);
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(text)}`
      + `&viewbox=${vb.getWest()},${vb.getNorth()},${vb.getEast()},${vb.getSouth()}`;
    const res = await (await fetch(url, { headers: { Accept: 'application/json' } })).json();
    if (!res.length) throw new Error(`No match for "${text}"`);
    return { lat: Number(res[0].lat), lon: Number(res[0].lon), label: res[0].display_name.split(',').slice(0, 3).join(',') };
  }
  async function reverseName(p, input) {
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&zoom=17&lat=${p.lat}&lon=${p.lon}`;
      const r = await (await fetch(url, { headers: { Accept: 'application/json' } })).json();
      if (r && r.display_name && input.dataset.lat === String(p.lat)) {
        p.label = r.display_name.split(',').slice(0, 3).join(',');
        input.value = p.label;
        input.dataset.value = p.label;
      }
    } catch (e) { /* keep the coordinates */ }
  }

  function setPoint(which, p, { lookup = false } = {}) {
    const input = $(which === 'start' ? 'dir-from' : 'dir-to');
    if (which === 'start') start = p; else end = p;
    input.value = p.label || `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    input.dataset.lat = String(p.lat);
    input.dataset.value = input.value;
    let marker = which === 'start' ? startMarker : endMarker;
    if (!marker) {
      marker = L.marker([p.lat, p.lon], { draggable: true, icon: pinIcon(which === 'start' ? 'dir-a' : 'dir-b', which === 'start' ? 'A' : 'B'), keyboard: false });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        setPoint(which, { lat: ll.lat, lon: ll.lng }, { lookup: true });
        if (start && end) getRoute();
      });
      marker.addTo(routeLayer);
      if (which === 'start') startMarker = marker; else endMarker = marker;
    } else marker.setLatLng([p.lat, p.lon]);
    if (lookup) reverseName(p, input);
  }

  async function resolveInputs() {
    // Look up whatever was typed since a point was set.
    for (const [which, id, cur] of [['start', 'dir-from', start], ['end', 'dir-to', end]]) {
      const input = $(id), text = input.value.trim();
      if (text && (!cur || input.value !== input.dataset.value)) setPoint(which, await geocode(text));
    }
  }

  async function getRoute() {
    if (!start || !end) { status('Set a start and an end.'); return; }
    const t = ++routeToken;
    status('Finding a route…');
    $('dir-result').hidden = true;
    let trip;
    try {
      const body = {
        locations: [{ lat: start.lat, lon: start.lon }, { lat: end.lat, lon: end.lon }],
        costing: mode(),
        directions_options: { units: 'kilometers' },
      };
      const res = await fetch(VALHALLA, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok || !json.trip) throw new Error(json.error || `routing failed (${res.status})`);
      trip = json.trip;
    } catch (err) {
      if (t === routeToken) status(`Could not find a route: ${err.message}.`);
      return;
    }
    if (t !== routeToken || !on) return;
    const pts = [];
    const steps = [];
    for (const leg of trip.legs) {
      const shape = decodePolyline(leg.shape);
      const offset = pts.length;
      pts.push(...shape);
      for (const m of leg.maneuvers) steps.push({ ...m, at: shape[m.begin_shape_index], index: offset + m.begin_shape_index });
    }
    route = { pts, steps, summary: trip.summary, mode: mode() };
    drawRoute();
    map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });
    const s = trip.summary;
    $('dir-summary').innerHTML = `<strong>${fmtDist(s.length)}</strong>, about <strong>${fmtTime(s.time)}</strong> ${MODES[route.mode].how}.`;
    const ol = $('dir-steps');
    ol.textContent = '';
    for (const m of steps) {
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="link-button">${esc(m.instruction)}</button>${m.length > 0 ? ` <span class="dir-dist">${fmtDist(m.length)}</span>` : ''}`;
      li.querySelector('button').addEventListener('click', () => map.setView(m.at, Math.max(map.getZoom(), 16)));
      ol.append(li);
    }
    $('dir-result').hidden = false;
    status('');
    loadPlaces(t);
  }

  function drawRoute() {
    for (const l of routeLayer.getLayers()) if (l !== startMarker && l !== endMarker) routeLayer.removeLayer(l);
    if (!route) return;
    L.polyline(route.pts, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(routeLayer);
    L.polyline(route.pts, { color: '#1c64f2', weight: 5, opacity: 0.95, interactive: false }).addTo(routeLayer);
    if (startMarker) startMarker.bringToFront?.();
  }

  // ---- Places along the route ---------------------------------------------
  function catFor(props) {
    const c = props.class, s = props.subclass;
    return CATEGORIES.find((k) => k.match(c, s));
  }

  async function loadPlaces(t) {
    places = [];
    renderPlaces();
    const buffer = MODES[route.mode].buffer;
    const idx = routeIndex(route.pts);
    // Tiles that the route passes through, plus neighbours within the buffer.
    const tiles = new Map();
    const dLat = buffer / 110.574;
    const addTile = (lat, lon) => {
      const [x, y] = tileXY(lat, lon, POI_ZOOM);
      tiles.set(`${x}/${y}`, [x, y]);
    };
    let prev = null;
    for (const p of route.pts) {
      // Step along long segments so no tile in between is missed.
      if (prev) {
        const n = Math.ceil(Math.hypot(p[0] - prev[0], p[1] - prev[1]) / 0.005);
        for (let k = 1; k < n; k++) {
          const la = prev[0] + ((p[0] - prev[0]) * k) / n, lo = prev[1] + ((p[1] - prev[1]) * k) / n;
          const dLon = dLat / Math.cos((la * Math.PI) / 180);
          for (const [a, b] of [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]]) addTile(la + a, lo + b);
        }
      }
      const dLon = dLat / Math.cos((p[0] * Math.PI) / 180);
      for (const [a, b] of [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]]) addTile(p[0] + a, p[1] + b);
      prev = p;
    }
    let list = [...tiles.values()];
    let note = '';
    if (list.length > MAX_TILES) {
      // A long trip: keep an even spread of tiles along the route.
      const keep = [];
      const stepN = list.length / MAX_TILES;
      for (let i = 0; i < MAX_TILES; i++) keep.push(list[Math.floor(i * stepN)]);
      list = keep;
      note = 'This is a long route, so places are shown for a sample of stretches along it. Zoom in on a stretch and click "Get directions" for a shorter leg to see everything.';
    }
    $('dir-places-note').textContent = `Loading places along the route (0 of ${list.length} map tiles)…`;
    const seen = new Set();
    let done = 0;
    const queue = list.slice();
    async function worker() {
      while (queue.length) {
        const [x, y] = queue.shift();
        let pts = [];
        try { pts = await fetchTile(POI_ZOOM, x, y); } catch (e) { /* skip this tile */ }
        if (t !== routeToken) return;
        for (const p of pts) {
          const cat = catFor(p.props);
          if (!cat) continue;
          const near = idx.nearest(p.lat, p.lon, buffer);
          if (!near) continue;
          const name = p.props.name || p.props.name_en || '';
          const key = `${cat.id}|${name}|${p.lat.toFixed(5)}|${p.lon.toFixed(5)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          places.push({ ...p, cat, name, off: near.off, along: near.along });
        }
        done++;
        if (done % 10 === 0 || !queue.length) {
          $('dir-places-note').textContent = `Loading places along the route (${done} of ${list.length} map tiles)…`;
          renderPlaces();
        }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    if (t !== routeToken) return;
    places.sort((a, b) => a.along - b.along);
    $('dir-places-note').textContent = `${note ? `${note} ` : ''}Within ${fmtDist(buffer)} of the route, from OpenStreetMap. Places can be missing or out of date.`;
    renderPlaces();
  }

  function renderPlaces() {
    placesLayer.clearLayers();
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
    for (const p of places) counts[p.cat.id]++;
    const cats = $('dir-cats');
    cats.textContent = '';
    for (const c of CATEGORIES) {
      const lab = document.createElement('label');
      lab.className = 'dir-cat';
      lab.innerHTML = `<input type="checkbox" ${catOn[c.id] ? 'checked' : ''}> <span class="dir-dot" style="background:${c.colour}"></span>${esc(c.label)} <span class="dir-count">${counts[c.id]}</span>`;
      lab.querySelector('input').addEventListener('change', (ev) => { catOn[c.id] = ev.target.checked; renderPlaces(); });
      cats.append(lab);
    }
    const shown = places.filter((p) => catOn[p.cat.id]);
    const ol = $('dir-places');
    ol.textContent = '';
    const markers = new Map();
    for (const p of shown) {
      const label = p.name || p.cat.label.replace(/s(?= and|$)/, '');
      const m = L.circleMarker([p.lat, p.lon], {
        renderer, radius: 6, bubblingMouseEvents: false, color: '#ffffff', weight: 1.5, fillColor: p.cat.colour, fillOpacity: 1,
      }).bindPopup(`<strong>${esc(label)}</strong><br>${esc(p.cat.label)}<br>${fmtDist(p.along)} along the route, ${fmtDist(p.off)} off it`);
      m.bindTooltip(esc(label), { direction: 'top', offset: [0, -6] });
      m.addTo(placesLayer);
      markers.set(p, m);
    }
    for (const p of shown.slice(0, 150)) {
      const li = document.createElement('li');
      const label = p.name || p.cat.label;
      li.innerHTML = `<span class="dir-dot" style="background:${p.cat.colour}"></span><button type="button" class="link-button">${esc(label)}</button> <span class="dir-dist">at ${fmtDist(p.along)}</span>`;
      li.querySelector('button').addEventListener('click', () => {
        map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16));
        markers.get(p).openPopup();
      });
      ol.append(li);
    }
    if (shown.length > 150) {
      const li = document.createElement('li');
      li.className = 'hint small';
      li.textContent = `…and ${shown.length - 150} more on the map.`;
      ol.append(li);
    }
  }

  function clearAll() {
    routeToken++;
    start = end = null;
    route = null;
    places = [];
    routeLayer.clearLayers();
    placesLayer.clearLayers();
    startMarker = endMarker = null;
    $('dir-from').value = '';
    $('dir-to').value = '';
    $('dir-result').hidden = true;
    status('');
  }

  $('dir-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      status('Looking up places…');
      await resolveInputs();
      await getRoute();
    } catch (err) { status(err.message); }
  });
  $('dir-clear').addEventListener('click', clearAll);
  $('dir-swap').addEventListener('click', () => {
    const a = start, b = end, ta = $('dir-from').value, tb = $('dir-to').value;
    start = null; end = null;
    if (b) setPoint('start', b); else $('dir-from').value = tb;
    if (a) setPoint('end', a); else $('dir-to').value = ta;
    if (start && end) getRoute();
  });
  for (const r of section.querySelectorAll('input[name="dir-mode"]')) r.addEventListener('change', () => { if (route) getRoute(); });

  map.on('click', (ev) => {
    if (!on) return;
    const p = { lat: ev.latlng.lat, lon: ev.latlng.lng };
    if (!start) { setPoint('start', p, { lookup: true }); status('Now click the end, or type it.'); }
    else { setPoint('end', p, { lookup: true }); getRoute(); }
  });

  return {
    section,
    capturesClicks: () => on,
    enter() {
      on = true;
      routeLayer.addTo(map);
      placesLayer.addTo(map);
      map.getContainer().classList.add('dir-crosshair');
    },
    exit() {
      on = false;
      routeToken++;
      map.removeLayer(routeLayer);
      map.removeLayer(placesLayer);
      map.getContainer().classList.remove('dir-crosshair');
    },
  };
}
