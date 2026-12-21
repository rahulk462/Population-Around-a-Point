import { Estimator, LEVEL_LABEL } from './estimator.js';
import { EARTH_RADIUS_KM, geodesicCircle, pathLengthKm } from './geometry.js';
import { addRailOverlays } from './rail.js';
import { setup3D } from './view3d.js';
import { setupStreetView } from './streetview.js';
import { addLandmarks } from './landmarks.js';
import { vectorBase } from './basemap.js';
import { setupAnalysis } from './analysis-ui.js';
import { setupBuildingsTime } from './buildings-time.js';
import { setupDirections } from './directions.js';
import { setupNYC } from './nyc.js';
import { setupHistory } from './history-ui.js';
import { setupGame } from './game.js';

const L = window.L;
const $ = (id) => document.getElementById(id);

const MIN_KM = 0.05;
const MAX_KM = 5000;
const PRESETS_KM = [0.1, 0.5, 1, 5, 10, 25, 50, 100, 250, 500, 1000];
const COMPARE_KM = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];
const UNIT_KM = { m: 0.001, km: 1, mi: 1.609344 };

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const nf0 = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
function fmtPop(p) {
  if (p < 10) return nf0.format(Math.round(p));
  // Three significant figures is about as precise as the data supports.
  const mag = Math.pow(10, Math.max(Math.floor(Math.log10(p)) - 2, 0));
  return nf0.format(Math.round(p / mag) * mag);
}
function popWords(p) {
  if (p >= 1e9) return `about ${(p / 1e9).toFixed(2)} billion people`;
  if (p >= 1e6) return `about ${(p / 1e6).toFixed(p >= 1e8 ? 0 : 1)} million people`;
  if (p >= 1e4) return `about ${Math.round(p / 1e3)} thousand people`;
  return '';
}
function fmtNum(x, digits = 3) {
  if (x === 0) return '0';
  const d = Math.max(0, digits - 1 - Math.floor(Math.log10(Math.abs(x))));
  return new Intl.NumberFormat('en', { maximumFractionDigits: Math.min(d, 3) }).format(Number(x.toPrecision(digits)));
}
function fmtArea(km2) {
  const mi2 = km2 / KM2_PER_MI2;
  if (km2 === 0) return '0';
  if (km2 < 1) return `${fmtNum(km2 * 247.105)} acres (${fmtNum(km2 * 1e6)} m²)`;
  return `${fmtNum(mi2)} sq mi (${fmtNum(km2)} km²)`;
}
const KM2_PER_MI2 = 2.589988;
function fmtDensity(perKm2) {
  return `${fmtNum(perKm2 * KM2_PER_MI2)} per sq mi (${fmtNum(perKm2)} per km²)`;
}
function fmtLen(km) {
  return km < 1 ? `${nf0.format(km * 1000)} m` : `${fmtNum(km)} km (${fmtNum(km / 1.609344)} mi)`;
}
function fmtRadius(km) {
  if (km < 1) return `${fmtNum(km * 1000)} m`;
  return `${fmtNum(km)} km`;
}

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

const map = L.map('map', { worldCopyJump: false, zoomControl: true }).setView([51.5074, -0.1278], 10);
const streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
});
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const imagery = () => L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, {
  maxZoom: 19,
  maxNativeZoom: 18,
  attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
});
const satelliteLayer = imagery();
const hybridLayer = L.layerGroup([
  imagery(),
  L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18 }),
]);
const mapLayer = vectorBase('light');
const darkLayer = vectorBase('dark');
// NASA Black Marble: the Earth at night, which tracks where people live.
const nightLayer = L.layerGroup([
  L.tileLayer('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png', {
    maxZoom: 19,
    maxNativeZoom: 8,
    attribution: 'Night lights: <a href="https://earthobservatory.nasa.gov/features/NightLights" target="_blank">NASA Black Marble 2016</a> via GIBS',
  }),
  L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, opacity: 0.7 }),
]);
const baseLayers = { Map: mapLayer || streetLayer, Dark: darkLayer, 'Classic OpenStreetMap': streetLayer, Satellite: satelliteLayer, 'Satellite with labels': hybridLayer, 'Night lights': nightLayer };
if (!mapLayer) delete baseLayers['Classic OpenStreetMap'];
if (!darkLayer) delete baseLayers.Dark;
let baseName = 'Map';
try { baseName = localStorage.getItem('basemap') || 'Map'; } catch (e) { /* storage unavailable */ }
if (!baseLayers[baseName]) baseName = 'Map';
baseLayers[baseName].addTo(map);
const layersControl = L.control.layers(baseLayers, null, { position: 'topright', collapsed: window.innerWidth < 760 }).addTo(map);
const rail = addRailOverlays(map, layersControl);
const landmarksLayer = addLandmarks(map, layersControl);
// Switch the population circle or shape off to explore the map freely.
const populationToggle = L.layerGroup();
let popOn = true;
let view3d = null; // set up at the end, once the shapes exist
let directions = null;
let nyc = null;
let streetView = null;
let analysis = null;

const shapeStyle = { color: '#2463eb', weight: 2, fillColor: '#2463eb', fillOpacity: 0.12 };
const SAT_COLOR = '#ffd23f';
const icon = (cls) => L.divIcon({ className: '', html: `<div class="${cls}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] });

let estimator = null;
// 100 m data for regions that do not fit on GitHub Pages lives on the
// repository's fine-data branch (see .github/workflows/fine-data.yml).
const FINE_DATA = 'https://raw.githubusercontent.com/rahulk462/Population-Around-a-Point/fine-data/';
const ready = new Estimator(new URL('data', document.baseURI).href, undefined, { extraFine: FINE_DATA }).init().then((e) => {
  estimator = e;
  return e;
});

const state = {
  mode: 'circle',
  centre: L.latLng(51.5074, -0.1278),
  radiusKm: 10,
  unit: 'km',
  poly: [], // L.LatLng[]
  polyClosed: false,
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

let runToken = 0;
function showLoading() {
  $('pop').classList.add('loading');
}
function showResult(res, extra = {}) {
  $('pop').classList.remove('loading');
  $('pop').textContent = fmtPop(res.population);
  $('pop-words').textContent = popWords(res.population);
  $('area').textContent = fmtArea(res.areaKm2);
  const hasLand = res.landKm2 != null;
  $('land-row').hidden = !hasLand;
  if (hasLand) {
    const pct = res.areaKm2 > 0 ? Math.round((100 * res.landKm2) / res.areaKm2) : 0;
    $('land').textContent = `${fmtArea(res.landKm2)}, ${pct}% of the area`;
  }
  const densArea = hasLand ? res.landKm2 : res.areaKm2;
  $('density-label').textContent = hasLand ? 'Density (land only)' : 'Density';
  $('density').textContent = densArea > 0.0001 ? fmtDensity(res.population / densArea) : '–';
  $('resolution').textContent = `${res.resolution} cells`;
  $('resolution').title = `${nf0.format(res.cells)} cells, ${Math.round(res.ms)} ms`;
  $('perimeter-row').hidden = extra.perimeterKm == null;
  if (extra.perimeterKm != null) $('perimeter').textContent = fmtLen(extra.perimeterKm);
  const notes = [...(res.notes || [])];
  if (res.level !== '3ss' && extra.sizeKm != null && extra.sizeKm < res.cellKm * 3) {
    notes.push(`This shape is small next to the ${res.resolution} grid, so the estimate assumes people are spread evenly within each cell.`);
  }
  $('notes').innerHTML = '';
  for (const n of notes) {
    const li = document.createElement('li');
    li.textContent = n;
    $('notes').appendChild(li);
  }
}
function showEmpty(message) {
  $('pop').classList.remove('loading');
  $('pop').textContent = '–';
  $('pop-words').textContent = message || '';
  for (const id of ['area', 'density', 'resolution']) $(id).textContent = '–';
  $('land-row').hidden = true;
  $('perimeter-row').hidden = true;
  $('notes').innerHTML = '';
}
function showError(err) {
  showEmpty();
  const li = document.createElement('li');
  li.textContent = err.message || String(err);
  $('notes').appendChild(li);
}

let debounceTimer = null;
function schedule(fn, delay = 120) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fn, delay);
}

// ---------------------------------------------------------------------------
// Circle mode
// ---------------------------------------------------------------------------

const circleLayer = L.polygon([], shapeStyle);
const centreMarker = L.marker(state.centre, { draggable: true, icon: icon('centre-icon'), keyboard: false });
const radiusMarker = L.marker(state.centre, { draggable: true, icon: icon('radius-icon'), keyboard: false });

function destination(latlng, km, bearingDeg) {
  const d = km / EARTH_RADIUS_KM, b = (bearingDeg * Math.PI) / 180;
  const p1 = (latlng.lat * Math.PI) / 180, l1 = (latlng.lng * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return L.latLng((p2 * 180) / Math.PI, (l2 * 180) / Math.PI);
}

function drawCircle() {
  const ring = geodesicCircle(state.centre.lat, state.centre.lng, state.radiusKm, 720);
  circleLayer.setLatLngs(ring.map(([lon, lat]) => [lat, lon]));
  centreMarker.setLatLng(state.centre);
  if (!radiusMarker._dragging) {
    const edge = destination(state.centre, state.radiusKm, 90);
    // Keep the handle on the same side of the map as the centre.
    let lng = edge.lng;
    while (lng - state.centre.lng > 180) lng -= 360;
    while (lng - state.centre.lng < -180) lng += 360;
    radiusMarker.setLatLng([edge.lat, lng]);
  }
  if (view3d) view3d.refresh();
}

function syncRadiusInputs() {
  const v = state.radiusKm / UNIT_KM[state.unit];
  $('radius-input').value = Number(v.toPrecision(4));
  const t = Math.log10(state.radiusKm / MIN_KM) / Math.log10(MAX_KM / MIN_KM);
  $('radius-slider').value = Math.round(Math.min(Math.max(t, 0), 1) * 1000);
  for (const b of $('presets').children) b.classList.toggle('active', Math.abs(Number(b.dataset.km) - state.radiusKm) < 1e-9);
}

function setRadius(km, { fit = false, fromInput = false } = {}) {
  if (!Number.isFinite(km) || km <= 0) return;
  state.radiusKm = Math.min(Math.max(km, 0.01), 15000);
  if (!fromInput) syncRadiusInputs();
  drawCircle();
  if (fit) fitCircle();
  updateHash();
  schedule(runCircle);
}

function fitCircle() {
  if (state.radiusKm > 6000) { map.setView(state.centre, 2); return; }
  map.fitBounds(circleLayer.getBounds(), { padding: [30, 30], maxZoom: 18 });
}

function setCentre(latlng, { pan = false } = {}) {
  state.centre = L.latLng(latlng.lat, ((((latlng.lng + 180) % 360) + 360) % 360) - 180);
  drawCircle();
  if (pan) map.panTo(state.centre);
  updateHash();
  schedule(runCircle);
}

async function runCircle() {
  const token = ++runToken;
  showLoading();
  try {
    const e = await ready;
    const res = await e.circle(state.centre.lat, state.centre.lng, state.radiusKm);
    if (token !== runToken || state.mode !== 'circle' || nycArea) return;
    showResult(res, { sizeKm: state.radiusKm * 2 });
    if (analysis) analysis.shapeChanged();
    if (nyc) nyc.shapeChanged();
  } catch (err) {
    if (token === runToken) showError(err);
  }
}

centreMarker.on('drag', (ev) => { state.centre = ev.latlng; drawCircle(); });
centreMarker.on('dragend', (ev) => setCentre(ev.target.getLatLng()));
radiusMarker.on('dragstart', () => { radiusMarker._dragging = true; });
radiusMarker.on('drag', (ev) => {
  state.radiusKm = Math.max(state.centre.distanceTo(ev.latlng) / 1000, 0.01);
  syncRadiusInputs();
  drawCircle();
  schedule(runCircle, 250);
});
radiusMarker.on('dragend', () => {
  radiusMarker._dragging = false;
  drawCircle();
  updateHash();
  schedule(runCircle);
});

for (const km of PRESETS_KM) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.km = km;
  b.textContent = fmtRadius(km);
  b.addEventListener('click', () => setRadius(km, { fit: true }));
  $('presets').appendChild(b);
}
$('radius-input').addEventListener('input', () => {
  const v = parseFloat($('radius-input').value);
  if (v > 0) {
    state.radiusKm = Math.min(v * UNIT_KM[state.unit], 15000);
    const t = Math.log10(state.radiusKm / MIN_KM) / Math.log10(MAX_KM / MIN_KM);
    $('radius-slider').value = Math.round(Math.min(Math.max(t, 0), 1) * 1000);
    drawCircle();
    updateHash();
    schedule(runCircle, 250);
  }
});
$('radius-input').addEventListener('change', () => fitCircle());
$('radius-unit').addEventListener('change', () => {
  state.unit = $('radius-unit').value;
  syncRadiusInputs();
});
$('radius-slider').addEventListener('input', () => {
  const t = Number($('radius-slider').value) / 1000;
  const km = MIN_KM * Math.pow(MAX_KM / MIN_KM, t);
  // Round to a tidy value.
  const mag = Math.pow(10, Math.floor(Math.log10(km)) - 1);
  setRadius(Math.round(km / mag) * mag);
});
$('radius-slider').addEventListener('change', () => fitCircle());

// Compare radii
$('compare-btn').addEventListener('click', async () => {
  const btn = $('compare-btn');
  const table = $('compare-table');
  const body = table.querySelector('tbody');
  btn.disabled = true;
  table.hidden = false;
  body.innerHTML = '';
  const centre = state.centre;
  try {
    const e = await ready;
    for (const km of COMPARE_KM) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${fmtRadius(km)}</td><td>…</td><td></td><td></td>`;
      tr.addEventListener('click', () => { if (state.mode === 'circle') setRadius(km, { fit: true }); });
      body.appendChild(tr);
      const res = await e.circle(centre.lat, centre.lng, km);
      tr.children[1].textContent = fmtPop(res.population);
      const densArea = res.landKm2 != null ? res.landKm2 : res.areaKm2;
      tr.children[2].textContent = densArea > 0.0001 ? fmtNum((res.population / densArea) * KM2_PER_MI2) : '–';
      tr.children[3].textContent = res.resolution;
    }
  } catch (err) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="4"></td>`;
    tr.firstChild.textContent = err.message;
    body.appendChild(tr);
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Polygon mode
// ---------------------------------------------------------------------------

const polyLayer = L.polygon([], shapeStyle);
const polyLine = L.polyline([], { ...shapeStyle, fill: false });
const rubber = L.polyline([], { color: shapeStyle.color, weight: 1.5, dashArray: '5 6', interactive: false });
const handles = L.layerGroup();

function polyLatLngs() {
  return state.poly.map((p) => [p.lat, p.lng]);
}

function redrawPoly() {
  handles.clearLayers();
  const pts = state.poly;
  if (state.polyClosed) {
    polyLayer.setLatLngs(pts);
    polyLine.setLatLngs([]);
  } else {
    polyLayer.setLatLngs([]);
    polyLine.setLatLngs(pts);
  }
  pts.forEach((p, k) => {
    const m = L.marker(p, {
      draggable: true,
      icon: icon(k === 0 && !state.polyClosed ? 'vertex-icon first' : 'vertex-icon'),
      keyboard: false,
    });
    m.on('click', (ev) => {
      L.DomEvent.stop(ev);
      if (!state.polyClosed && k === 0 && pts.length >= 3) closePoly();
    });
    m.on('drag', (ev) => {
      pts[k] = ev.latlng;
      (state.polyClosed ? polyLayer : polyLine).setLatLngs(pts);
      if (state.polyClosed) schedule(runPolygon, 300);
    });
    m.on('dragend', () => { redrawPoly(); onPolyChanged(); });
    m.on('contextmenu', (ev) => {
      L.DomEvent.stop(ev);
      if (state.polyClosed && pts.length <= 3) return;
      pts.splice(k, 1);
      redrawPoly();
      onPolyChanged();
    });
    handles.addLayer(m);
  });
  if (state.polyClosed) {
    pts.forEach((p, k) => {
      const q = pts[(k + 1) % pts.length];
      let qlng = q.lng;
      while (qlng - p.lng > 180) qlng -= 360;
      while (qlng - p.lng < -180) qlng += 360;
      const mid = L.latLng((p.lat + q.lat) / 2, (p.lng + qlng) / 2);
      const m = L.marker(mid, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mid-icon"></div>', iconSize: [10, 10], iconAnchor: [5, 5] }), keyboard: false });
      let inserted = false;
      m.on('dragstart', () => { pts.splice(k + 1, 0, m.getLatLng()); inserted = true; });
      m.on('drag', (ev) => { if (inserted) { pts[k + 1] = ev.latlng; polyLayer.setLatLngs(pts); } });
      m.on('dragend', () => { redrawPoly(); onPolyChanged(); });
      m.on('click', (ev) => L.DomEvent.stop(ev));
      handles.addLayer(m);
    });
  }
  $('poly-finish').disabled = state.polyClosed || pts.length < 3;
  $('poly-undo').disabled = pts.length === 0;
  $('poly-hint').hidden = state.polyClosed;
  $('poly-edit-hint').hidden = !state.polyClosed;
  map.getContainer().classList.toggle('drawing', state.mode === 'polygon' && !state.polyClosed);
  if (view3d) view3d.refresh();
}

function onPolyChanged() {
  updateHash();
  if (state.polyClosed) schedule(runPolygon);
  else if (state.mode === 'polygon') showDrawingStatus();
}

function showDrawingStatus() {
  const n = state.poly.length;
  showEmpty(n < 3 ? `Add ${3 - n} more point${3 - n === 1 ? '' : 's'}, then close the shape.` : 'Close the shape to see its population.');
}

function closePoly() {
  if (state.poly.length < 3) return;
  state.polyClosed = true;
  rubber.setLatLngs([]);
  redrawPoly();
  onPolyChanged();
}

// NYC mode: a clicked district replaces the circle or shape until the
// boundaries are switched off.  { name, polys: [[outer, ...holes], ...] } with
// rings as [lon, lat] pairs.
let nycArea = null;
function largestRing(polys) {
  let best = null, bestA = -1;
  for (const rings of polys) {
    const r = rings[0];
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    if (Math.abs(a) > bestA) { bestA = Math.abs(a); best = r; }
  }
  return best;
}
async function runNycArea() {
  const area = nycArea;
  const token = ++runToken;
  showLoading();
  try {
    const e = await ready;
    let res = null;
    for (const rings of area.polys) {
      for (let h = 0; h < rings.length; h++) {
        const r = await e.polygon(rings[h].map(([x, y]) => [y, x]));
        const sign = h === 0 ? 1 : -1;
        if (!res) { res = { ...r, notes: [...(r.notes || [])] }; continue; }
        res.population += sign * r.population;
        res.areaKm2 += sign * r.areaKm2;
        res.cells += r.cells;
        res.ms += r.ms;
        if (res.landKm2 != null) res.landKm2 = r.landKm2 == null ? null : res.landKm2 + sign * r.landKm2;
      }
    }
    if (token !== runToken || nycArea !== area) return;
    showResult(res, {});
  } catch (err) {
    if (token === runToken) showError(err);
  }
}
function setNycArea(area) {
  nycArea = area;
  setMode(state.mode);
}

async function runPolygon() {
  if (!state.polyClosed || state.poly.length < 3) return;
  const token = ++runToken;
  showLoading();
  try {
    const e = await ready;
    const latlngs = polyLatLngs();
    const res = await e.polygon(latlngs);
    if (token !== runToken || state.mode !== 'polygon' || nycArea) return;
    const perim = pathLengthKm(latlngs, true);
    showResult(res, { perimeterKm: perim, sizeKm: perim / 4 });
    if (analysis) analysis.shapeChanged();
    if (nyc) nyc.shapeChanged();
  } catch (err) {
    if (token === runToken) showError(err);
  }
}

$('poly-finish').addEventListener('click', closePoly);
$('poly-undo').addEventListener('click', () => {
  if (!state.poly.length) return;
  state.poly.pop();
  if (state.poly.length < 3) state.polyClosed = false;
  redrawPoly();
  onPolyChanged();
});
$('poly-clear').addEventListener('click', () => {
  state.poly = [];
  state.polyClosed = false;
  rubber.setLatLngs([]);
  redrawPoly();
  onPolyChanged();
});

map.on('mousemove', (ev) => {
  if (state.mode !== 'polygon' || state.polyClosed || !state.poly.length) return;
  const last = state.poly[state.poly.length - 1];
  rubber.setLatLngs([last, ev.latlng]);
});

// ---------------------------------------------------------------------------
// Mode switching, clicks, hash
// ---------------------------------------------------------------------------

let clickTimer = null;
map.on('click', (ev) => {
  if (streetView && streetView.isOn()) return; // street view handles the click
  if (analysis && analysis.capturesClicks()) return; // drawing an analysis zone
  if (directions && directions.capturesClicks()) return;
  if (!popOn || nycArea) return;
  if (state.mode === 'circle') { setCentre(ev.latlng); return; }
  if (state.polyClosed) return;
  // Wait briefly so a double-click (which closes the shape) does not add two points.
  clearTimeout(clickTimer);
  const ll = ev.latlng;
  clickTimer = setTimeout(() => {
    let p = ll;
    if (state.poly.length) {
      // Keep consecutive points on the same copy of the world.
      const prev = state.poly[state.poly.length - 1];
      let lng = p.lng;
      while (lng - prev.lng > 180) lng -= 360;
      while (lng - prev.lng < -180) lng += 360;
      p = L.latLng(p.lat, lng);
    }
    state.poly.push(p);
    redrawPoly();
    onPolyChanged();
  }, 220);
});
map.on('dblclick', (ev) => {
  if (analysis && analysis.capturesClicks()) return;
  if (directions && directions.capturesClicks()) return;
  if (nycArea || state.mode !== 'polygon' || state.polyClosed) return;
  clearTimeout(clickTimer);
  L.DomEvent.stop(ev);
  if (state.poly.length >= 2) {
    // The double-click location becomes the last point if it is not one already.
    const last = state.poly[state.poly.length - 1];
    if (map.latLngToContainerPoint(last).distanceTo(ev.containerPoint) > 6) state.poly.push(ev.latlng);
  }
  closePoly();
});

function setMode(mode) {
  state.mode = mode;
  for (const t of document.querySelectorAll('.tab')) {
    const on = t.dataset.mode === mode;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  }
  $('circle-controls').hidden = mode !== 'circle' || !!nycArea;
  $('polygon-controls').hidden = mode !== 'polygon' || !!nycArea;
  $('compare-section').hidden = mode !== 'circle' || !!nycArea;
  $('nyc-area-note').hidden = !nycArea;
  document.querySelector('#result .pop-label').textContent = nycArea && popOn ? `Estimated population of ${nycArea.name}` : 'Estimated population';
  if (popOn && nycArea) {
    for (const l of [polyLayer, polyLine, rubber, handles, circleLayer, centreMarker, radiusMarker]) l.remove();
    map.doubleClickZoom.enable();
    $('nyc-area-name').textContent = nycArea.name;
    runNycArea();
  } else if (!popOn) {
    for (const l of [polyLayer, polyLine, rubber, handles, circleLayer, centreMarker, radiusMarker]) l.remove();
    map.doubleClickZoom.enable();
    runToken++;
    showEmpty('The population tool is switched off. Tick "Population area" in the map\'s layer list to turn it back on.');
  } else if (mode === 'circle') {
    map.doubleClickZoom.enable();
    polyLayer.remove(); polyLine.remove(); rubber.remove(); handles.remove();
    circleLayer.addTo(map); centreMarker.addTo(map); radiusMarker.addTo(map);
    drawCircle();
    runCircle();
  } else {
    map.doubleClickZoom.disable();
    circleLayer.remove(); centreMarker.remove(); radiusMarker.remove();
    polyLayer.addTo(map); polyLine.addTo(map); rubber.addTo(map); handles.addTo(map);
    redrawPoly();
    if (state.polyClosed) runPolygon(); else { runToken++; showDrawingStatus(); }
  }
  map.getContainer().classList.toggle('drawing', popOn && !nycArea && mode === 'polygon' && !state.polyClosed);
  if (view3d) view3d.refresh();
  if (analysis) analysis.shapeChanged();
  if (nyc) nyc.shapeChanged();
  updateHash();
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setMode(t.dataset.mode));

let hashLock = false;
function updateHash() {
  const r5 = (x) => Number(x.toFixed(5));
  let h;
  if (state.mode === 'circle') {
    h = `#c=${r5(state.centre.lat)},${r5(state.centre.lng)},${Number(state.radiusKm.toPrecision(6))}`;
  } else {
    h = '#p=' + state.poly.map((p) => `${r5(p.lat)},${r5(p.lng)}`).join(';') + (state.polyClosed ? '' : ';open');
  }
  hashLock = true;
  history.replaceState(null, '', h);
  hashLock = false;
}

function readHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  const c = h.match(/^c=(-?[\d.]+),(-?[\d.]+),([\d.eE+-]+)/);
  if (c) {
    state.centre = L.latLng(Number(c[1]), Number(c[2]));
    state.radiusKm = Number(c[3]) || 10;
    return 'circle';
  }
  const p = h.match(/^p=(.*)$/);
  if (p) {
    const parts = p[1].split(';').filter(Boolean);
    const open = parts[parts.length - 1] === 'open';
    state.poly = parts.filter((s) => s !== 'open').map((s) => L.latLng(...s.split(',').map(Number)))
      .filter((ll) => Number.isFinite(ll.lat) && Number.isFinite(ll.lng));
    state.polyClosed = !open && state.poly.length >= 3;
    return 'polygon';
  }
  return null;
}

window.addEventListener('hashchange', () => {
  if (hashLock) return;
  const mode = readHash();
  if (mode) { setMode(mode); fitToShape(); }
});

function fitToShape() {
  if (state.mode === 'circle') { drawCircle(); fitCircle(); }
  else if (state.poly.length) map.fitBounds(L.latLngBounds(state.poly), { padding: [30, 30], maxZoom: 16 });
}

// Place search (OpenStreetMap Nominatim)
$('search').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const q = $('search-input').value.trim();
  if (!q) return;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
    const res = await (await fetch(url, { headers: { Accept: 'application/json' } })).json();
    if (!res.length) { $('search-input').setCustomValidity('No match found'); $('search-input').reportValidity(); return; }
    $('search-input').setCustomValidity('');
    const ll = L.latLng(Number(res[0].lat), Number(res[0].lon));
    if (state.mode === 'circle') { setCentre(ll); fitCircle(); }
    else if (res[0].boundingbox) {
      const [s, n, w, e] = res[0].boundingbox.map(Number);
      map.fitBounds([[s, w], [n, e]]);
    } else map.setView(ll, 12);
  } catch (err) {
    $('search-input').setCustomValidity('Search failed');
    $('search-input').reportValidity();
  }
});
$('search-input').addEventListener('input', () => $('search-input').setCustomValidity(''));

// Where 100 m data is loaded
const fineLayer = L.layerGroup();
$('show-fine').addEventListener('change', async () => {
  if (!$('show-fine').checked) { fineLayer.remove(); return; }
  const e = await ready;
  fineLayer.clearLayers();
  for (const b of e.fineCoverageBounds()) {
    L.rectangle(b, { color: '#0a8f5a', weight: 1, fillOpacity: 0.06, dashArray: '4 4', interactive: false }).addTo(fineLayer);
  }
  fineLayer.addTo(map);
});

// Shapes in yellow over satellite imagery, light blue on the dark map,
// blue on the street map.
let currentBase = baseName;
const DARK_COLOR = '#6d9bff';
function shapeColour() {
  if (currentBase === 'Dark') return DARK_COLOR;
  return currentBase.startsWith('Satellite') || currentBase === 'Night lights' ? SAT_COLOR : shapeStyle.color;
}
function applyShapeColour(name) {
  currentBase = name;
  rail.setDark(name === 'Dark' || name === 'Night lights' || name.startsWith('Satellite'));
  const colour = shapeColour();
  for (const layer of [circleLayer, polyLayer, polyLine, rubber]) layer.setStyle({ color: colour, fillColor: colour });
  document.documentElement.style.setProperty('--shape', colour);
}
map.on('baselayerchange', (ev) => {
  applyShapeColour(ev.name);
  try { localStorage.setItem('basemap', ev.name); } catch (e) { /* storage unavailable */ }
});
applyShapeColour(baseName);

// Street-level photos
streetView = setupStreetView({ map, panel: $('streetview') });

// 3D view
view3d = setup3D({
  map,
  container: $('map3d'),
  rail,
  colour: () => (currentBase === 'Dark' ? DARK_COLOR : shapeStyle.color),
  landmarksOn: () => !!landmarksLayer && map.hasLayer(landmarksLayer),
  isDark: () => currentBase === 'Dark' || currentBase === 'Night lights',
  getCells: async (ring, maxCells) => (await ready).cells(ring, { maxCells }),
  layersControl,
  getShape: () => {
    if (!popOn) return null;
    if (nycArea) return largestRing(nycArea.polys);
    if (state.mode === 'circle') {
      return geodesicCircle(state.centre.lat, state.centre.lng, state.radiusKm, 360);
    }
    return state.poly.length >= 3 ? state.poly.map((p) => [p.lng, p.lat]) : null;
  },
});

layersControl.addOverlay(populationToggle, '<span class="swatch swatch-pop"></span>Population area');
populationToggle.addTo(map);
populationToggle.on('add', () => { popOn = true; setMode(state.mode); });
populationToggle.on('remove', () => { popOn = false; setMode(state.mode); });
map.on('overlayadd overlayremove', () => { if (view3d) view3d.refresh(); });

// Analysis mode
analysis = setupAnalysis({
  map,
  panel: $('analysis-slot'),
  ready,
  colour: shapeColour,
  getShape: () => {
    if (!popOn) return null;
    if (nycArea) return { kind: 'polygon', latlngs: largestRing(nycArea.polys).map(([x, y]) => [y, x]) };
    if (state.mode === 'circle') return { kind: 'circle', lat: state.centre.lat, lon: state.centre.lng, radiusKm: state.radiusKm };
    return state.polyClosed && state.poly.length >= 3 ? { kind: 'polygon', latlngs: polyLatLngs() } : null;
  },
  onMoveCentre: (lat, lon) => { setCentre(L.latLng(lat, lon), { pan: true }); },
});

// Change over time, shown in Free exploration.
const timeline = setupHistory({ map, panel: $('history-slot'), localBase: new URL('data/history/', document.baseURI).href });
const buildingsTime = setupBuildingsTime({ view3d, section: timeline.section, dataBase: timeline.dataBase });

// Play mode: Guess the population.
function setBase(name) {
  const target = baseLayers[name];
  if (!target || map.hasLayer(target)) return;
  for (const l of Object.values(baseLayers)) if (l && map.hasLayer(l)) map.removeLayer(l);
  target.addTo(map);
  applyShapeColour(name);
}
const game = setupGame({ map, panel: $('game-slot'), ready, setBase, getBase: () => currentBase });

// Directions mode.
directions = setupDirections({ map, panel: $('directions-slot') });

// NYC mode: everything, plus New York's boundaries and NYC Open Data.
nyc = setupNYC({
  map, panel: $('nyc-slot'), ready,
  onArea: setNycArea,
  getCircle: () => (popOn && !nycArea && state.mode === 'circle' ? { lat: state.centre.lat, lon: state.centre.lng, radiusKm: state.radiusKm } : null),
  getRing: () => {
    if (!popOn) return null;
    if (state.mode === 'circle') return geodesicCircle(state.centre.lat, state.centre.lng, state.radiusKm, 180);
    return state.polyClosed && state.poly.length >= 3 ? state.poly.map((p) => [p.lng, p.lat]) : null;
  },
});

// Start screen: pick a mode each time the app opens.
function startMode(m) {
  document.body.classList.toggle('explore', m === 'explore');
  document.body.classList.toggle('game', m === 'game');
  document.body.classList.toggle('directions', m === 'directions');
  document.body.classList.toggle('nyc', m === 'nyc');
  if (m === 'game') game.enter(); else game.exit();
  if (m === 'directions') directions.enter(); else directions.exit();
  if (m === 'nyc') {
    if (!popOn) populationToggle.addTo(map);
    setMode('circle');
    setCentre(L.latLng(40.7536, -73.9832));
    setRadius(1.609344);
    nyc.enter();
  } else nyc.exit();
  if (m !== 'explore' && m !== 'nyc') timeline.setOn(false);
  if (m === 'explore' || m === 'game' || m === 'directions') map.removeLayer(populationToggle);
  else populationToggle.addTo(map);
  analysis.setOn(m === 'analysis' || m === 'nyc');
  if (m === 'analysis') {
    const first = analysis.section.querySelector('.an-card');
    if (first && !first.open) first.open = true;
    analysis.section.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else {
    $('panel').scrollTop = 0;
  }
  $('start').hidden = true;
  try { localStorage.setItem('startMode', m); } catch (e) { /* storage unavailable */ }
}
function showStartStep(step) {
  $('start-home').hidden = step !== 'home';
  $('start-other').hidden = step !== 'other';
  $('start').setAttribute('aria-labelledby', step === 'home' ? 'start-title' : 'start-other-title');
}
function showStart() {
  $('start').hidden = false;
  showStartStep('home');
  let last = 'population';
  try { last = localStorage.getItem('startMode') || last; } catch (e) { /* storage unavailable */ }
  const btn = last === 'nyc' ? document.querySelector('.start-option[data-start="nyc"]')
    : document.querySelector('.start-option[data-start-step="other"]');
  btn.focus();
}
function showOtherModes() {
  showStartStep('other');
  let last = 'population';
  try { last = localStorage.getItem('startMode') || last; } catch (e) { /* storage unavailable */ }
  const btn = document.querySelector(`#start-other .start-option[data-start="${last}"]`) || document.querySelector('#start-other .start-option');
  btn.focus();
}
for (const b of document.querySelectorAll('.start-option[data-start]')) b.addEventListener('click', () => startMode(b.dataset.start));
document.querySelector('.start-option[data-start-step="other"]').addEventListener('click', showOtherModes);
$('start-back').addEventListener('click', () => { showStartStep('home'); document.querySelector('.start-option[data-start-step="other"]').focus(); });
$('start').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (!$('start-other').hidden) { $('start-back').click(); return; }
  startMode('population');
});
$('mode-switch').addEventListener('click', showStart);
$('explore-pop').addEventListener('click', () => startMode('population'));
showStart();

// Start
const initialMode = readHash() || 'circle';
syncRadiusInputs();
setMode(initialMode);
fitToShape();
ready.catch((err) => showError(new Error(`Could not load population data: ${err.message}`)));

// Expose for debugging and tests.
window.popApp = { state, map, ready, LEVEL_LABEL, view3d, buildingsTime, setRadius };
