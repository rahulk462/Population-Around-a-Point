// Analysis mode: extra tools that work on the circle or shape in the panel.
// Each tool lives in a collapsible card and runs when its card is open, and
// again whenever the shape changes.

import { geodesicCircle, mapPolygon } from './geometry.js';
import {
  catchment, distanceKm, facilityGaps, fitPowerLaw, geojsonPolygons, logRadii, lorenz,
  smallestHalfCircle, weightedCentre, zoneShare,
} from './analysis.js';

const L = window.L;
const KM_PER_MI = 1.609344;
const MAX_ZONE_POLYGONS = 400;

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const pct = (x) => `${(100 * x).toFixed(x < 0.1 && x > 0 ? 1 : 0)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtPop(p) {
  if (p >= 1e9) return `${(p / 1e9).toFixed(2)} billion`;
  if (p >= 1e6) return `${(p / 1e6).toFixed(p >= 1e8 ? 0 : 2)} million`;
  return nf.format(Math.round(p));
}
function fmtKm(km) {
  const mi = km / KM_PER_MI;
  if (km < 1) return `${Math.round(km * 1000)} m (${mi.toFixed(2)} mi)`;
  const d = km < 10 ? 1 : 0;
  return `${km.toFixed(d)} km (${mi.toFixed(km < 16 ? 1 : 0)} mi)`;
}

const CARDS = [
  ['scaling', 'Population vs radius', `
    <p class="hint small">Population inside circles of growing radius, on log scales. The slope D says how fast people add up with distance: about 2 means evenly spread, lower means they thin out away from the centre.</p>
    <div class="an-inputs">
      <label>From <input type="number" data-k="from" min="0.05" step="any"> km</label>
      <label>to <input type="number" data-k="to" min="0.1" step="any"> km</label>
      <button type="button" class="secondary" data-k="run">Run</button>
    </div>`],
  ['centre', 'Centre of population', `
    <p class="hint small">Where the people inside the shape are centred, and the smallest circle that holds half of them. Both are drawn on the map.</p>`],
  ['gini', 'How concentrated people are', `
    <p class="hint small">The Lorenz curve ranks the land from emptiest to densest and plots the share of people against the share of land. The Gini coefficient is 0 when people are spread evenly and near 1 when they are packed into one place.</p>`],
  ['travel', 'Within a travel time', `
    <p class="hint small">The area you can reach from the circle's centre (or the shape's centre of population) within a set time, along real streets and paths, and how many people live in it. Routing by Valhalla on OpenStreetMap; public transport isn't available from this free service.</p>
    <div class="an-inputs">
      <label>By <select data-k="mode"><option value="pedestrian">walking</option><option value="bicycle">bike</option><option value="auto" selected>car</option></select></label>
      <label>within <select data-k="minutes">${[5, 10, 15, 20, 30, 45, 60].map((m) => `<option value="${m}"${m === 15 ? ' selected' : ''}>${m} min</option>`).join('')}</select></label>
    </div>`],
  ['transit', 'Near a station', `
    <p class="hint small">People living within walking distance of a railway, metro or tram station in OpenStreetMap.</p>
    <div class="an-inputs">
      <label>Walk <select data-k="walk"><option value="0.4">400 m (5 min)</option><option value="0.8" selected>800 m (10 min)</option><option value="1.2">1.2 km (15 min)</option></select></label>
    </div>`],
  ['hazard', 'People in a zone', `
    <p class="hint small">Draw a zone, such as a flood area, or import one as GeoJSON. Shows how many people live in it, and how many of the people in your circle or shape.</p>
    <div class="button-row">
      <button type="button" data-k="draw">Draw zone</button>
      <button type="button" data-k="finish" hidden>Finish</button>
      <label class="file-button"><input type="file" data-k="file" accept=".geojson,.json,application/geo+json,application/json">Import GeoJSON</label>
      <button type="button" class="secondary" data-k="clear">Clear</button>
    </div>`],
  ['facility', 'Far from a hospital', `
    <p class="hint small">People living farther than a set straight-line distance from every hospital in OpenStreetMap.</p>
    <div class="an-inputs">
      <label>Farther than <input type="number" data-k="miles" min="0.1" step="any" value="5"> miles</label>
    </div>`],
];

export function setupAnalysis({ map, panel, ready, getShape, colour, onMoveCentre }) {
  const section = document.createElement('section');
  section.className = 'analysis';
  section.id = 'analysis-section';
  section.innerHTML = `
    <label class="toggle analysis-toggle"><input type="checkbox" id="analysis-on"> <strong>Analysis mode</strong></label>
    <div class="analysis-body" hidden>
      <p class="hint small">These tools use the circle or shape above. Open one to run it; it updates when the shape changes.</p>
      ${CARDS.map(([k, title, body]) => `
        <details class="an-card" data-tool="${k}">
          <summary>${title}</summary>
          <div class="an-content">${body}<div class="an-out" aria-live="polite"></div></div>
        </details>`).join('')}
    </div>`;
  panel.append(section);

  const body = section.querySelector('.analysis-body');
  const toggle = section.querySelector('#analysis-on');
  const card = (k) => section.querySelector(`.an-card[data-tool="${k}"]`);
  const out = (k) => card(k).querySelector('.an-out');
  const ctl = (k, name) => card(k).querySelector(`[data-k="${name}"]`);

  // Map layers, one group per tool so each can be cleared on its own.
  const renderer = L.canvas({ padding: 0.3 });
  const groups = Object.fromEntries(CARDS.map(([k]) => [k, L.layerGroup()]));
  let on = false;

  function showGroups() {
    for (const [k, g] of Object.entries(groups)) {
      if (on && card(k).open) g.addTo(map); else g.remove();
    }
  }

  // ---- Shared: the cells of the current shape, cached per shape ---------
  let cache = { key: null, promise: null };
  function shapeKey(s) {
    return s.kind === 'circle' ? `c${s.lat},${s.lon},${s.radiusKm}` : `p${s.latlngs.join(';')}`;
  }
  function ringOf(s) {
    return s.kind === 'circle' ? geodesicCircle(s.lat, s.lon, s.radiusKm, 720) : mapPolygon(s.latlngs);
  }
  function shapeCells() {
    const s = getShape();
    if (!s) return null;
    const key = shapeKey(s);
    if (cache.key !== key) {
      cache = {
        key,
        promise: ready.then(async (e) => {
          const ring = ringOf(s);
          const cells = await e.cells(ring, { maxCells: 1e6 });
          return { shape: s, ring, cells, centre: weightedCentre(cells) };
        }),
      };
    }
    return cache.promise;
  }

  // ---- POI tiles (stations, hospitals), 10 degree squares ---------------
  const poiIndex = {}, poiTiles = {};
  // Stations and hospitals from Wikidata (live), for when the site has no
  // prebuilt points.  Wikidata lists the notable ones: almost every rail and
  // metro station, and most hospitals, but not every small clinic.
  const WIKIDATA_TYPES = {
    stations: 'wd:Q55488 wd:Q928830 wd:Q2175765 wd:Q12819564 wd:Q11670533 wd:Q55491',
    hospitals: 'wd:Q16917 wd:Q1774898 wd:Q1059324 wd:Q180370 wd:Q2140665 wd:Q4287745 wd:Q210999 wd:Q64578911',
  };
  const wikidataCache = new Map();
  async function wikidataPoi(kind, w, s, e, n) {
    if (e - w > 12 || n - s > 8) throw new Error(`This area is too large to look up ${kind}. Draw a smaller one (a city or region).`);
    const r4 = (v) => Math.round(v * 1e4) / 1e4;
    const query = `SELECT ?item ?itemLabel ?coord WHERE {
      SERVICE wikibase:box { ?item wdt:P625 ?coord .
        bd:serviceParam wikibase:cornerWest "Point(${r4(w)} ${r4(s)})"^^geo:wktLiteral .
        bd:serviceParam wikibase:cornerEast "Point(${r4(e)} ${r4(n)})"^^geo:wktLiteral . }
      VALUES ?t { ${WIKIDATA_TYPES[kind]} } ?item wdt:P31 ?t .
      MINUS { ?item wdt:P576 [] }
      OPTIONAL { ?item rdfs:label ?itemLabel FILTER(LANG(?itemLabel) = "en") }
    }`;
    if (!wikidataCache.has(query)) {
      const p = (async () => {
        const res = await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
          { headers: { Accept: 'application/sparql-results+json' } });
        if (!res.ok) throw new Error(`Could not load ${kind} from Wikidata (${res.status}). Try again in a minute.`);
        const json = await res.json();
        const seen = new Set(), out = [];
        for (const b of json.results.bindings) {
          const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(b.coord.value);
          if (!m || seen.has(b.item.value)) continue;
          seen.add(b.item.value);
          const label = b.itemLabel && !/^Q\d+$/.test(b.itemLabel.value) ? b.itemLabel.value : '';
          out.push([Number(m[1]), Number(m[2]), label]);
        }
        return out;
      })();
      p.catch(() => wikidataCache.delete(query));
      wikidataCache.set(query, p);
    }
    return wikidataCache.get(query);
  }

  async function loadPoi(kind, ring, padKm) {
    if (!poiIndex[kind]) {
      poiIndex[kind] = fetch(`data/poi/${kind}/index.json`).then((r) => (r.ok ? r.json() : null))
        .then((j) => (j ? new Set(j.tiles) : null)).catch(() => null);
    }
    const have = await poiIndex[kind];
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    const padLat = padKm / 111.195, padLon = padKm / (111.195 * Math.max(Math.cos(((s + n) / 2) * Math.PI / 180), 0.05));
    s = Math.max(s - padLat, -90); n = Math.min(n + padLat, 90); w -= padLon; e += padLon;
    if (!have) return wikidataPoi(kind, w, s, e, n);
    const keys = [];
    const r0 = Math.floor((90 - n) / 10), r1 = Math.min(Math.floor((90 - s) / 10), 17);
    const c0 = Math.floor((w + 180) / 10), c1 = e - w >= 360 ? c0 + 35 : Math.floor((e + 180) / 10);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) keys.push(`${r}_${((c % 36) + 36) % 36}`);
    const lists = await Promise.all(keys.filter((k) => have.has(k)).map((k) => {
      const id = `${kind}/${k}`;
      if (!poiTiles[id]) {
        poiTiles[id] = fetch(`data/poi/${id}.json`).then((r) => (r.ok ? r.json() : []));
        poiTiles[id].catch(() => { delete poiTiles[id]; });
      }
      return poiTiles[id];
    }));
    const pts = [];
    for (const list of lists) {
      for (const p of list) {
        if (p[1] < s || p[1] > n) continue;
        // Match the point to the copy of the world the shape is on.
        let lon = p[0];
        while (lon < w) lon += 360;
        while (lon > e) lon -= 360;
        if (lon >= w) pts.push(lon === p[0] ? p : [lon, p[1], p[2], p[3]]);
      }
    }
    return pts;
  }

  // ---- Tools --------------------------------------------------------------
  const tokens = {};
  const busy = (k, text = 'Working…') => { out(k).innerHTML = `<p class="an-busy">${text}</p>`; };
  const fail = (k, err) => { out(k).innerHTML = `<p class="an-warn">${esc(err.message || err)}</p>`; };
  const noShape = (k) => {
    out(k).innerHTML = '<p class="an-warn">Set a circle or finish drawing a shape first (and keep "Population area" switched on in the map layers).</p>';
    groups[k].clearLayers();
  };
  const gridNote = (cells) => `<p class="hint small">Worked out on the ${esc(cells.resolution)} grid.</p>`;

  async function run(k) {
    if (!on || !card(k).open) return;
    const token = (tokens[k] = (tokens[k] || 0) + 1);
    const stale = () => token !== tokens[k];
    try {
      await TOOLS[k](stale);
    } catch (err) {
      if (!stale()) fail(k, err);
    }
  }

  // 1. Population against radius, and the fitted exponent D.
  let scalingRange = null;
  async function scaling(stale) {
    const k = 'scaling';
    const p = shapeCells();
    if (!p) return noShape(k);
    busy(k, 'Measuring circles…');
    const base = await p;
    if (stale()) return;
    const s = base.shape;
    let lat, lon, maxKm;
    if (s.kind === 'circle') { lat = s.lat; lon = s.lon; maxKm = s.radiusKm; }
    else {
      if (!base.centre) throw new Error('Nobody lives in this shape.');
      lat = base.centre.lat; lon = base.centre.lon;
      maxKm = Math.max(...s.latlngs.map(([a, b]) => distanceKm(lat, lon, a, b)));
    }
    const fromIn = ctl(k, 'from'), toIn = ctl(k, 'to');
    const key = shapeKey(s);
    if (!scalingRange || scalingRange.key !== key) {
      scalingRange = { key, from: Math.max(Number((maxKm / 200).toPrecision(2)), 0.1), to: Number(maxKm.toPrecision(3)) };
      fromIn.value = scalingRange.from; toIn.value = scalingRange.to;
    }
    const from = Number(fromIn.value), to = Number(toIn.value);
    if (!(from > 0 && to > from)) throw new Error('Pick a "from" radius smaller than the "to" radius.');
    const e = await ready;
    const radii = logRadii(from, to, 14);
    const pops = [];
    for (const r of radii) {
      const res = await e.circle(lat, lon, r);
      if (stale()) return;
      pops.push(res.population);
    }
    const fit = fitPowerLaw(radii, pops);
    const where = s.kind === 'circle' ? 'the circle’s centre' : 'the shape’s centre of population';
    let text;
    if (!fit) text = '<p class="an-warn">Too few populated circles to fit a slope.</p>';
    else {
      const D = fit.D;
      const reading = D > 2.15 ? 'Density rises away from the centre over this range, so the centre is quieter than its surroundings.'
        : D > 1.85 ? 'People are spread fairly evenly across this range.'
        : D > 1.4 ? 'Density falls off gently away from the centre.'
        : D > 0.9 ? 'Density falls off steeply: most people are near the centre.'
        : 'Almost everyone is near the centre, with few people farther out.';
      text = `<p class="an-big">D = ${D.toFixed(2)}</p>
        <p class="an-line">Population grows roughly as radius<sup>${D.toFixed(2)}</sup> around ${where}, from ${fmtKm(from)} to ${fmtKm(to)}. ${reading} Fit r² = ${fit.r2.toFixed(3)}.</p>`;
    }
    out(k).innerHTML = text + scalingChart(radii, pops, fit);
    groups[k].clearLayers();
    L.circle([lat, lon], { radius: from * 1000, color: colour(), weight: 1, dashArray: '3 4', fill: false, interactive: false }).addTo(groups[k]);
  }

  // 2. Population-weighted centre and smallest half-population circle.
  async function centre(stale) {
    const k = 'centre';
    const p = shapeCells();
    if (!p) return noShape(k);
    busy(k);
    const base = await p;
    if (stale()) return;
    const half = smallestHalfCircle(base.cells, 0.5);
    if (!half) { out(k).innerHTML = '<p class="an-warn">Nobody lives in this shape.</p>'; groups[k].clearLayers(); return; }
    const c = base.centre, s = base.shape;
    const shapeArea = base.cells.area.reduce((a, b) => a + b, 0);
    const halfArea = Math.PI * half.radiusKm ** 2;
    let off = '';
    if (s.kind === 'circle') off = `, ${fmtKm(distanceKm(s.lat, s.lon, c.lat, c.lon))} from the circle’s centre`;
    out(k).innerHTML = `
      <p class="an-line"><span class="an-key key-centre"></span><strong>Centre of population:</strong> ${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}${off}.</p>
      <p class="an-line"><span class="an-key key-half"></span><strong>Half the people</strong> (${fmtPop(c.total / 2)}) live within ${fmtKm(half.radiusKm)} of ${half.lat.toFixed(4)}, ${half.lon.toFixed(4)}. That circle is ${halfArea < shapeArea ? pct(halfArea / shapeArea) + ' of the shape’s area' : 'larger than the shape, so the people are spread out'}.</p>
      <p class="an-hint-row"><button type="button" class="secondary" data-k="move">Move the circle here</button></p>
      ${gridNote(base.cells)}`;
    const move = out(k).querySelector('[data-k="move"]');
    move.hidden = s.kind !== 'circle';
    move.addEventListener('click', () => onMoveCentre(c.lat, c.lon));
    groups[k].clearLayers();
    L.circle([half.lat, half.lon], { radius: half.radiusKm * 1000, color: '#e8590c', weight: 2, dashArray: '6 5', fillColor: '#e8590c', fillOpacity: 0.08, interactive: false }).addTo(groups[k]);
    L.marker([c.lat, c.lon], {
      icon: L.divIcon({ className: '', html: '<div class="an-centre-icon"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      keyboard: false,
    }).bindTooltip('Centre of population').addTo(groups[k]);
  }

  // 3. Lorenz curve and Gini coefficient.
  async function gini(stale) {
    const k = 'gini';
    const p = shapeCells();
    if (!p) return noShape(k);
    busy(k);
    const base = await p;
    if (stale()) return;
    const lz = lorenz(base.cells);
    if (!lz) { out(k).innerHTML = '<p class="an-warn">Nobody lives in this shape.</p>'; return; }
    const g = lz.gini;
    const reading = g < 0.3 ? 'People are spread fairly evenly over the land.'
      : g < 0.6 ? 'People are moderately concentrated.'
      : g < 0.85 ? 'People are strongly concentrated on a small part of the land.'
      : 'Nearly everyone lives on a tiny part of the land.';
    out(k).innerHTML = `
      <p class="an-big">Gini = ${g.toFixed(2)}</p>
      <p class="an-line">${reading} The densest 10% of the land holds ${pct(lz.top10Share)} of the people.</p>
      ${lorenzChart(lz.points)}
      <p class="hint small">Worked out on the ${esc(base.cells.resolution)} grid. Finer grids show more concentration, so compare places on the same grid.</p>`;
  }

  // 4. People within walking distance of a station.
  async function transit(stale) {
    const k = 'transit';
    const p = shapeCells();
    if (!p) return noShape(k);
    busy(k, 'Loading stations from Wikidata…');
    const base = await p;
    const walk = Number(ctl(k, 'walk').value);
    const stations = await loadPoi('stations', base.ring, walk);
    if (stale()) return;
    const res = catchment(base.cells, stations, walk);
    const coarse = base.cells.cellKm > walk ? `<p class="an-warn">This shape is large, so it uses the ${esc(base.cells.resolution)} grid, which is coarse next to a ${fmtKm(walk)} walk. Draw a smaller area for a sharper answer.</p>` : gridNote(base.cells);
    out(k).innerHTML = `
      <p class="an-big">${pct(res.share)}</p>
      <p class="an-line"><strong>${fmtPop(res.inside)}</strong> of ${fmtPop(res.total)} people live within ${fmtKm(walk)} of a station, in a straight line. ${nf.format(stations.length)} station${stations.length === 1 ? '' : 's'} nearby.</p>
      <p class="an-line"><span class="an-key key-station"></span>Stations <span class="an-key key-walk"></span>walking distance</p>
      <p class="hint small">Rail, metro and tram stations from Wikidata. Bus stops are not included.</p>
      ${coarse}`;
    groups[k].clearLayers();
    const drawRings = stations.length <= 3000;
    for (const st of stations) {
      if (drawRings) L.circle([st[1], st[0]], { renderer, radius: walk * 1000, stroke: false, fillColor: '#0c8a64', fillOpacity: 0.12, interactive: false }).addTo(groups[k]);
    }
    for (const st of stations) {
      L.circleMarker([st[1], st[0]], { renderer, radius: 3.5, color: '#fff', weight: 1, fillColor: '#0c8a64', fillOpacity: 1 })
        .bindTooltip(esc(st[2] || 'Station')).addTo(groups[k]);
    }
  }

  // People inside GeoJSON-style polygons (outer ring, then holes), in lon/lat.
  async function polygonsPopulation(e, polygons) {
    let pop = 0, area = 0, land = 0, landKnown = true;
    for (const rings of polygons) {
      for (let h = 0; h < rings.length; h++) {
        const res = await e.polygon(rings[h].map(([x, y]) => [y, x]));
        const sign = h === 0 ? 1 : -1;
        pop += sign * res.population; area += sign * res.areaKm2;
        if (res.landKm2 == null) landKnown = false; else land += sign * res.landKm2;
      }
    }
    return { pop: Math.max(pop, 0), area, land: landKnown ? land : null };
  }

  // 5. People in a drawn or imported zone.
  let zone = null; // { polygons: [[ring, hole...]], name }
  let zonePop = null; // { key, promise }
  async function hazard(stale) {
    const k = 'hazard';
    drawZoneLayer();
    if (!zone) {
      out(k).innerHTML = drawing ? '<p class="an-busy">Click the map to add points. Double-click or press Finish to close the zone.</p>' : '';
      return;
    }
    busy(k);
    const e = await ready;
    if (!zonePop || zonePop.zone !== zone) {
      const z = zone;
      zonePop = {
        zone: z,
        promise: polygonsPopulation(e, z.polygons.slice(0, MAX_ZONE_POLYGONS)),
      };
    }
    const zp = await zonePop.promise;
    if (stale()) return;
    const cut = zone.polygons.length > MAX_ZONE_POLYGONS ? `<p class="an-warn">Only the first ${MAX_ZONE_POLYGONS} of ${nf.format(zone.polygons.length)} polygons were counted.</p>` : '';
    const sq = (km2) => `${nf.format(km2 / 2.589988)} sq mi`;
    let overlap = '';
    const p = shapeCells();
    if (p) {
      const base = await p;
      if (stale()) return;
      const z = zoneShare(base.cells, zone.polygons);
      const what = base.shape.kind === 'circle' ? 'circle' : 'shape';
      overlap = `<p class="an-line"><strong>${fmtPop(z.inside)}</strong> of the ${fmtPop(z.total)} people in your ${what} (${pct(z.share)}) are in the zone.</p>`;
    }
    out(k).innerHTML = `
      <p class="an-big">${fmtPop(zp.pop)}</p>
      <p class="an-line">people live in ${zone.name ? esc(zone.name) : 'the zone'}, which covers ${sq(zp.area)}${zp.land != null ? ` (${sq(zp.land)} of land)` : ''}.</p>
      ${overlap}${cut}`;
  }

  function drawZoneLayer() {
    const g = groups.hazard;
    g.clearLayers();
    const style = { color: '#c92a2a', weight: 2, fillColor: '#c92a2a', fillOpacity: 0.15, interactive: false };
    if (zone) {
      for (const rings of zone.polygons.slice(0, 2000)) L.polygon(rings.map((r) => r.map(([x, y]) => [y, x])), style).addTo(g);
    }
    if (drawing && draft.length) {
      L.polyline(draft, { ...style, dashArray: '5 5' }).addTo(g);
      for (const pt of draft) L.circleMarker(pt, { radius: 4, color: '#c92a2a', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(g);
    }
  }

  // Drawing a zone takes over map clicks until it is finished.
  let drawing = false;
  let draft = [];
  let dblZoomWas = true;
  let clickTimer = null;
  function startDraw() {
    drawing = true;
    draft = [];
    zone = null;
    dblZoomWas = map.doubleClickZoom.enabled();
    map.doubleClickZoom.disable();
    map.getContainer().classList.add('drawing');
    ctl('hazard', 'draw').hidden = true;
    ctl('hazard', 'finish').hidden = false;
    run('hazard');
  }
  function finishDraw() {
    if (!drawing) return;
    clearTimeout(clickTimer);
    drawing = false;
    if (dblZoomWas) map.doubleClickZoom.enable();
    map.getContainer().classList.remove('drawing');
    ctl('hazard', 'draw').hidden = false;
    ctl('hazard', 'finish').hidden = true;
    if (draft.length >= 3) zone = { polygons: [[draft.map((p) => [p.lng, p.lat])]], name: 'the zone you drew' };
    draft = [];
    run('hazard');
  }
  map.on('click', (ev) => {
    if (!drawing) return;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { draft.push(ev.latlng); drawZoneLayer(); }, 220);
  });
  map.on('dblclick', (ev) => {
    if (!drawing) return;
    L.DomEvent.stop(ev);
    clearTimeout(clickTimer);
    const last = draft[draft.length - 1];
    if (!last || map.latLngToContainerPoint(last).distanceTo(ev.containerPoint) > 6) draft.push(ev.latlng);
    finishDraw();
  });
  ctl('hazard', 'draw').addEventListener('click', startDraw);
  ctl('hazard', 'finish').addEventListener('click', finishDraw);
  ctl('hazard', 'clear').addEventListener('click', () => {
    if (drawing) { draft = []; finishDraw(); }
    zone = null;
    run('hazard');
  });
  ctl('hazard', 'file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const polygons = geojsonPolygons(JSON.parse(await file.text()));
      if (!polygons.length) throw new Error('No polygons found in that file.');
      if (drawing) { draft = []; finishDraw(); }
      zone = { polygons, name: file.name };
      const b = L.latLngBounds(polygons.flatMap((rings) => rings[0].map(([x, y]) => [y, x])));
      map.fitBounds(b, { padding: [30, 30], maxZoom: 15 });
      run('hazard');
    } catch (err) {
      fail('hazard', new Error(`Could not read ${file.name}: ${err.message}`));
    }
  });

  // 6. People far from a hospital.
  async function facility(stale) {
    const k = 'facility';
    const p = shapeCells();
    if (!p) return noShape(k);
    const miles = Number(ctl(k, 'miles').value);
    if (!(miles > 0)) throw new Error('Enter a distance in miles.');
    const limit = miles * KM_PER_MI;
    busy(k, 'Loading hospitals from Wikidata…');
    const base = await p;
    const hospitals = await loadPoi('hospitals', base.ring, limit);
    if (stale()) return;
    const res = facilityGaps(base.cells, hospitals, limit);
    out(k).innerHTML = `
      <p class="an-big">${pct(res.share)}</p>
      <p class="an-line"><strong>${fmtPop(res.far)}</strong> of ${fmtPop(res.total)} people live more than ${miles} mile${miles === 1 ? '' : 's'} from a hospital, in a straight line. Roads usually make the trip longer. ${nf.format(hospitals.length)} hospital${hospitals.length === 1 ? '' : 's'} in range.</p>
      <p class="an-line"><span class="an-key key-hospital"></span>Hospitals</p>
      <p class="hint small">Hospitals from Wikidata, which lists most hospitals but not every small clinic.</p>
      ${gridNote(base.cells)}`;
    groups[k].clearLayers();
    for (const h of hospitals) {
      L.circleMarker([h[1], h[0]], { renderer, radius: 5, color: '#fff', weight: 1.5, fillColor: '#c92a2a', fillOpacity: 1 })
        .bindTooltip(esc(h[2] || 'Hospital')).addTo(groups[k]);
    }
  }

  // 4b. People within a travel time, from the Valhalla isochrone service.
  const isoCache = new Map();
  async function travel(stale) {
    const k = 'travel';
    const p = shapeCells();
    if (!p) return noShape(k);
    busy(k, 'Finding the area you can reach…');
    const base = await p;
    if (stale()) return;
    const s = base.shape;
    let lat, lon;
    if (s.kind === 'circle') { lat = s.lat; lon = s.lon; }
    else if (base.centre) { lat = base.centre.lat; lon = base.centre.lon; }
    else throw new Error('Nobody lives in this shape.');
    const mode = ctl(k, 'mode').value, minutes = Number(ctl(k, 'minutes').value);
    const key = `${lat.toFixed(5)},${lon.toFixed(5)},${mode},${minutes}`;
    if (!isoCache.has(key)) {
      const body = { locations: [{ lat, lon }], costing: mode, contours: [{ time: minutes }], polygons: true, denoise: 0.3, generalize: 30 };
      const req = fetch('https://valhalla1.openstreetmap.de/isochrone', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ? `Routing failed: ${j.error}` : `The routing service answered ${r.status}. Try again in a moment.`);
        return j;
      });
      isoCache.set(key, req);
      req.catch(() => isoCache.delete(key));
    }
    const gj = await isoCache.get(key);
    if (stale()) return;
    const polygons = geojsonPolygons(gj);
    if (!polygons.length) throw new Error('No reachable area was found from this point.');
    const e = await ready;
    const zp = await polygonsPopulation(e, polygons);
    if (stale()) return;
    const how = { pedestrian: 'walk', bicycle: 'bike ride', auto: 'drive' }[mode];
    const sq = (km2) => `${nf.format(km2 / 2.589988)} sq mi`;
    out(k).innerHTML = `
      <p class="an-big">${fmtPop(zp.pop)}</p>
      <p class="an-line">people live within a ${minutes}-minute ${how} of ${lat.toFixed(4)}, ${lon.toFixed(4)}. The area covers ${sq(zp.area)}${zp.land != null ? ` (${sq(zp.land)} of land)` : ''}.</p>
      <p class="hint small">Car times assume free-flowing traffic. Routing © Valhalla / FOSSGIS, OpenStreetMap contributors.</p>`;
    groups[k].clearLayers();
    for (const rings of polygons) {
      L.polygon(rings.map((r) => r.map(([x, y]) => [y, x])), { color: '#7048e8', weight: 2, fillColor: '#7048e8', fillOpacity: 0.12, interactive: false }).addTo(groups[k]);
    }
    L.circleMarker([lat, lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#7048e8', fillOpacity: 1, interactive: false }).addTo(groups[k]);
  }

  const TOOLS = { scaling, centre, gini, travel, transit, hazard, facility };

  // ---- Wiring ---------------------------------------------------------
  for (const [k] of CARDS) {
    card(k).addEventListener('toggle', () => { showGroups(); if (card(k).open) run(k); });
  }
  ctl('scaling', 'run').addEventListener('click', () => run('scaling'));
  for (const name of ['from', 'to']) ctl('scaling', name).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') run('scaling'); });
  ctl('transit', 'walk').addEventListener('change', () => run('transit'));
  for (const n of ['mode', 'minutes']) ctl('travel', n).addEventListener('change', () => run('travel'));
  ctl('facility', 'miles').addEventListener('change', () => run('facility'));

  toggle.addEventListener('change', () => {
    on = toggle.checked;
    body.hidden = !on;
    section.classList.toggle('on', on);
    if (!on && drawing) { draft = []; finishDraw(); }
    showGroups();
    if (on) refreshAll();
  });

  let timer = null;
  function refreshAll() {
    for (const [k] of CARDS) run(k);
  }
  function shapeChanged() {
    if (!on) return;
    clearTimeout(timer);
    timer = setTimeout(refreshAll, 400);
  }

  function setOn(v) {
    if (toggle.checked === v) return;
    toggle.checked = v;
    toggle.dispatchEvent(new Event('change'));
  }

  return { shapeChanged, capturesClicks: () => drawing, isOn: () => on, setOn, section };
}

// ---- Charts (inline SVG, coloured from the page's theme) ------------------

function logTicks(lo, hi) {
  const out = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    const v = 10 ** e;
    if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
  }
  return out;
}
function tickLabel(v, unit) {
  if (unit === 'km') return v < 1 ? `${v * 1000} m` : `${v >= 1000 ? `${v / 1000}k` : v} km`;
  if (v >= 1e9) return `${v / 1e9}B`;
  if (v >= 1e6) return `${v / 1e6}M`;
  if (v >= 1e3) return `${v / 1e3}k`;
  return String(v);
}

function scalingChart(radii, pops, fit) {
  const pts = radii.map((r, i) => [r, pops[i]]).filter(([r, p]) => r > 0 && p > 0);
  if (pts.length < 2) return '';
  const W = 320, H = 200, ml = 44, mr = 16, mt = 10, mb = 30;
  const x0 = Math.log10(pts[0][0]), x1 = Math.log10(pts[pts.length - 1][0]);
  let y0 = Math.log10(Math.min(...pts.map((p) => p[1]))), y1 = Math.log10(Math.max(...pts.map((p) => p[1])));
  if (y1 - y0 < 1) { const m = (y0 + y1) / 2; y0 = m - 0.5; y1 = m + 0.5; }
  const X = (r) => ml + ((Math.log10(r) - x0) / (x1 - x0 || 1)) * (W - ml - mr);
  const Y = (p) => mt + (1 - (Math.log10(p) - y0) / (y1 - y0 || 1)) * (H - mt - mb);
  let s = `<svg class="an-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Population against radius, log scales">`;
  for (const v of logTicks(10 ** x0, 10 ** x1)) {
    s += `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${mt}" y2="${H - mb}"/><text class="tick" x="${X(v)}" y="${H - mb + 14}" text-anchor="middle">${tickLabel(v, 'km')}</text>`;
  }
  for (const v of logTicks(10 ** y0, 10 ** y1)) {
    s += `<line class="grid" x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${ml - 5}" y="${Y(v) + 4}" text-anchor="end">${tickLabel(v)}</text>`;
  }
  s += `<line class="axis" x1="${ml}" x2="${W - mr}" y1="${H - mb}" y2="${H - mb}"/><line class="axis" x1="${ml}" x2="${ml}" y1="${mt}" y2="${H - mb}"/>`;
  if (fit) {
    const ra = pts[0][0], rb = pts[pts.length - 1][0];
    const f = (r) => Math.exp(fit.c) * r ** fit.D;
    s += `<line class="fit" x1="${X(ra)}" y1="${Y(f(ra))}" x2="${X(rb)}" y2="${Y(f(rb))}"/>`;
  }
  s += `<polyline class="series" points="${pts.map(([r, p]) => `${X(r).toFixed(1)},${Y(p).toFixed(1)}`).join(' ')}"/>`;
  for (const [r, p] of pts) {
    s += `<circle class="dot" cx="${X(r).toFixed(1)}" cy="${Y(p).toFixed(1)}" r="3.5"><title>${tickLabel(Number(r.toPrecision(3)), 'km')}: ${Math.round(p).toLocaleString('en')} people</title></circle>`;
  }
  s += `<text class="label" x="${(ml + W - mr) / 2}" y="${H - 2}" text-anchor="middle">Radius</text></svg>`;
  return s + `<p class="an-legend"><span class="an-key key-series"></span>Population <span class="an-key key-fit"></span>Fitted slope D</p>`;
}

function lorenzChart(points) {
  const W = 250, H = 220, ml = 50, mr = 16, mt = 10, mb = 34;
  const X = (x) => ml + x * (W - ml - mr), Y = (y) => mt + (1 - y) * (H - mt - mb);
  let s = `<svg class="an-chart square" viewBox="0 0 ${W} ${H}" role="img" aria-label="Lorenz curve of people against land">`;
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    s += `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${mt}" y2="${H - mb}"/><line class="grid" x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}"/>`;
    s += `<text class="tick" x="${X(v)}" y="${H - mb + 14}" text-anchor="middle">${v * 100}%</text><text class="tick" x="${ml - 5}" y="${Y(v) + 4}" text-anchor="end">${v * 100}%</text>`;
  }
  s += `<line class="equal" x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}"/>`;
  const d = points.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');
  s += `<polygon class="area" points="${X(0)},${Y(0)} ${d} ${X(1)},${Y(1)}"/><polyline class="series" points="${d}"/>`;
  s += `<text class="label" x="${(ml + W - mr) / 2}" y="${H - 4}" text-anchor="middle">Share of land, emptiest first</text>`;
  s += `<text class="label" transform="translate(12 ${(mt + H - mb) / 2}) rotate(-90)" text-anchor="middle">Share of people</text></svg>`;
  return s + `<p class="an-legend"><span class="an-key key-series"></span>This area <span class="an-key key-equal"></span>Everyone spread evenly</p>`;
}
