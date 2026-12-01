// NYC mode: New York's own boundaries (click one for its population) and
// NYC Open Data inside the circle or shape: 311 complaints, schools, parks
// and street trees.  Data is read live from data.cityofnewyork.us (the
// boundaries are simplified copies in site/nyc/, made by
// popradius/fetch_nyc_boundaries.py) and cited where it is shown.
//
// 311 and trees are counted by NYC Open Data itself (within_polygon with
// count(*) grouped by type), so a big shape is never cut off at a row limit;
// individual points are only downloaded when the shape holds few enough to
// map.  Population estimates are compared with the 2020 Census, summed from
// block counts (site/nyc/census2020.json, popradius/fetch_nyc_census.py).

const L = window.L;
const SOCRATA = 'https://data.cityofnewyork.us/resource/';
const DATASET = 'https://data.cityofnewyork.us/d/';
const BOROS = { 1: 'Manhattan', 2: 'Bronx', 3: 'Brooklyn', 4: 'Queens', 5: 'Staten Island' };
const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cite = (id, name) => `<a href="${DATASET}${id}" target="_blank" rel="noopener">${esc(name)}</a>`;

const BOUNDARIES = {
  cd: {
    label: 'Community districts', id: '5crt-au7u', source: 'Community Districts',
    name: (p) => {
      const n = Number(p.boro_cd), b = BOROS[Math.floor(n / 100)];
      return n % 100 > 50 ? `${b || ''} park or airport area ${n}` : `${b} Community District ${n % 100}`;
    },
  },
  council: { label: 'City Council districts', id: '872g-cjhh', source: 'City Council Districts', name: (p) => `Council District ${Number(p.coundist)}` },
  nta: { label: 'Neighborhoods (2020 NTAs)', id: '9nt8-h7nd', source: '2020 Neighborhood Tabulation Areas', name: (p) => `${p.ntaname} (${p.boroname})` },
  schooldist: { label: 'School districts', id: '8ugf-3d8u', source: 'School Districts', name: (p) => `School District ${Number(p.schooldist)}` },
  eszone: { label: 'Elementary school zones', id: 'cmjf-yawu', source: 'School Zones 2024-2025 (Elementary School)', name: (p) => `Zone of ${p.label || p.dbn} (District ${Number(p.schooldist)})` },
};

const LAYERS = [
  { id: 'c311', label: '311 complaints (recent)', colour: '#e8590c' },
  { id: 'schools', label: 'Public and charter schools', colour: '#1c7ed6' },
  { id: 'parks', label: 'Parks', colour: '#2b8a3e' },
  { id: 'trees', label: 'Street trees', colour: '#5c940d' },
];
// Points are drawn only when the shape holds at most this many.
const MAX_POINTS = 5000;

// 2020 Census block populations as [lon, lat, pop, ...], loaded once.
let censusP = null;
function loadCensus() {
  if (!censusP) {
    censusP = fetch('nyc/census2020.json').then((r) => { if (!r.ok) throw new Error(`census file ${r.status}`); return r.json(); });
    censusP.catch(() => { censusP = null; });
  }
  return censusP;
}
// 2020 Census people in polygons, each a list of rings ([lon, lat] pairs,
// first the outline, then holes).
async function census2020(polys) {
  const { pts } = await loadCensus();
  const boxes = polys.map((rings) => {
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    return { rings, w, e, s, n };
  });
  let total = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1];
    for (const b of boxes) {
      if (x < b.w || x > b.e || y < b.s || y > b.n) continue;
      if (inRing(x, y, b.rings[0]) && !b.rings.slice(1).some((h) => inRing(x, y, h))) { total += pts[i + 2]; break; }
    }
  }
  return total;
}
function compareLine(est, cen) {
  const d = cen > 0 ? ((est - cen) / cen) * 100 : null;
  const diff = d == null ? '' : Math.abs(d) < 0.5 ? ' (about the same)' : ` (our estimate is ${Math.abs(d).toFixed(d > -10 && d < 10 ? 1 : 0)}% ${d > 0 ? 'higher' : 'lower'})`;
  return `<p class="an-line">2020 Census: <strong>${nf.format(cen)}</strong> people${diff}.</p>`;
}
const CENSUS_CITE = '<a href="https://www.census.gov/programs-surveys/decennial-census/about/rdo/summary-files.html" target="_blank" rel="noopener">2020 Census block counts</a> (US Census Bureau)';

// The shape as a Socrata MULTIPOLYGON, cut down to at most 80 points so the
// URL stays short.
function wktOf(ring) {
  const step = Math.max(1, Math.ceil(ring.length / 80));
  const pts = ring.filter((_, i) => i % step === 0);
  const [fx, fy] = pts[0], [lx, ly] = pts[pts.length - 1];
  if (fx !== lx || fy !== ly) pts.push(pts[0]);
  return `MULTIPOLYGON(((${pts.map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).join(',')})))`;
}

// Count rows by type inside the shape on NYC Open Data's side; download the
// points too when the shape is small enough to hold few of them.
async function countAndPoints(id, { where, groupBy, pointSelect, wantPoints }) {
  const countsP = soql(id, { $select: `${groupBy} as k, count(*) as n`, $where: where, $group: groupBy, $order: 'n DESC', $limit: 50000 });
  const pointsP = wantPoints ? soql(id, { $select: pointSelect, $where: where, $limit: MAX_POINTS + 1 }) : null;
  const counts = (await countsP).map((r) => [r.k || 'Unknown', Number(r.n)]);
  const total = counts.reduce((a, [, n]) => a + n, 0);
  let points = null;
  if (pointsP) {
    try { points = await pointsP; } catch { points = null; }
    if (points && points.length > MAX_POINTS) points = null;
  }
  return { counts, total, points };
}
const pointsNote = (total, pts) => (pts || !total ? '' : ` <span class="hint small">Too many to map one by one; make the shape smaller to see them as points.</span>`);

async function soql(id, params, ext = 'json') {
  const q = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const res = await fetch(`${SOCRATA}${id}.${ext}?${q}`);
  if (!res.ok) throw new Error(`NYC Open Data did not answer (${res.status})`);
  return res.json();
}

// Even-odd point in ring ([lon, lat] pairs).
function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function topCounts(items, key, n = 5) {
  const c = new Map();
  for (const it of items) { const k = it[key] || 'Unknown'; c.set(k, (c.get(k) || 0) + 1); }
  return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

export function setupNYC({ map, panel, ready, getRing }) {
  const section = document.createElement('section');
  section.className = 'nyc-panel';
  section.id = 'nyc-section';
  section.innerHTML = `
    <h2>NYC mode</h2>
    <p class="hint small">New York's own boundaries and NYC Open Data, on top of everything else. Population figures are 2025 GHS-POP estimates, compared with the 2020 Census.</p>
    <h3>Your circle or shape</h3>
    <div class="nyc-compare" id="nyc-compare"><p class="hint small">Loading…</p></div>
    <h3>Boundaries</h3>
    <label class="nyc-select">Show <select id="nyc-boundary">
      <option value="">None</option>
      ${Object.entries(BOUNDARIES).map(([k, b]) => `<option value="${k}">${esc(b.label)}</option>`).join('')}
    </select></label>
    <p class="hint small" id="nyc-boundary-hint"></p>
    <div class="nyc-picked" id="nyc-picked" hidden></div>
    <h3>NYC Open Data in your circle or shape</h3>
    <div class="nyc-layers">
      ${LAYERS.map((l) => `<label><input type="checkbox" data-layer="${l.id}"> <span class="dir-dot" style="background:${l.colour}"></span>${esc(l.label)}</label>`).join('')}
    </div>
    <div class="nyc-out" id="nyc-out"></div>`;
  panel.append(section);
  const $ = (id) => section.querySelector(`#${id}`);

  let on = false;
  const renderer = L.canvas({ padding: 0.3 });

  // ---- Boundaries ---------------------------------------------------------
  const boundaryCache = new Map();
  let boundaryLayer = null, picked = null, pickToken = 0;
  async function showBoundary(kind) {
    if (boundaryLayer) { map.removeLayer(boundaryLayer); boundaryLayer = null; }
    $('nyc-picked').hidden = true;
    if (!kind) { $('nyc-boundary-hint').textContent = ''; return; }
    const b = BOUNDARIES[kind];
    $('nyc-boundary-hint').textContent = 'Loading…';
    try {
      if (!boundaryCache.has(kind)) {
        // Simplified copies kept with the site (fast, and they work on weak
        // Wi-Fi); fall back to NYC Open Data itself.
        const p = fetch(`nyc/${kind}.json`).then((r) => (r.ok ? r.json() : soql(b.id, { $limit: 5000 }, 'geojson')));
        p.catch(() => boundaryCache.delete(kind));
        boundaryCache.set(kind, p);
      }
      const gj = await boundaryCache.get(kind);
      if ($('nyc-boundary').value !== kind || !on) return;
      boundaryLayer = L.geoJSON(gj, {
        style: { color: '#7048e8', weight: 1.5, fillColor: '#7048e8', fillOpacity: 0.06 },
        bubblingMouseEvents: false,
        onEachFeature: (f, layer) => {
          layer.bindTooltip(esc(b.name(f.properties)), { sticky: true });
          layer.on('mouseover', () => layer !== picked && layer.setStyle({ fillOpacity: 0.18 }));
          layer.on('mouseout', () => layer !== picked && layer.setStyle({ fillOpacity: 0.06 }));
          layer.on('click', () => pick(kind, f, layer));
        },
      }).addTo(map);
      $('nyc-boundary-hint').innerHTML = `Click an area for its population (set Show to None to move the circle by clicking again). ${gj.features.length} areas. Source: NYC Open Data, ${cite(b.id, b.source)}.`;
    } catch (err) {
      $('nyc-boundary-hint').textContent = `Could not load the boundaries: ${err.message}.`;
    }
  }

  async function pick(kind, f, layer) {
    const b = BOUNDARIES[kind];
    if (picked && boundaryLayer && boundaryLayer.hasLayer(picked)) picked.setStyle({ weight: 1.5, fillOpacity: 0.06, color: '#7048e8' });
    picked = layer;
    layer.setStyle({ weight: 3, fillOpacity: 0.25, color: '#5f3dc4' });
    const t = ++pickToken;
    const box = $('nyc-picked');
    box.hidden = false;
    box.innerHTML = `<strong>${esc(b.name(f.properties))}</strong><br>Counting people…`;
    try {
      const e = await ready;
      const g = f.geometry;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      let pop = 0, area = 0, land = 0, landKnown = true;
      for (const rings of polys) {
        for (let h = 0; h < rings.length; h++) {
          const res = await e.polygon(rings[h].map(([x, y]) => [y, x]));
          const sign = h === 0 ? 1 : -1;
          pop += sign * res.population;
          area += sign * res.areaKm2;
          if (res.landKm2 == null) landKnown = false; else land += sign * res.landKm2;
        }
      }
      let cen = null;
      try { cen = await census2020(polys); } catch { cen = null; }
      if (t !== pickToken) return;
      const a = landKnown && land > 0 ? land : area;
      const mi2 = a / 2.589988;
      box.innerHTML = `<strong>${esc(b.name(f.properties))}</strong>
        <p class="an-big">${nf.format(Math.round(pop / 10) * 10)} people <span class="hint small">(2025 estimate)</span></p>
        ${cen != null ? compareLine(pop, cen) : ''}
        <p class="an-line">${nf.format(pop / a)} per km² (${nf.format(pop / mi2)} per sq mi) over ${a.toFixed(1)} km² of ${landKnown ? 'land' : 'area'}.</p>
        <p class="hint small">Boundary: NYC Open Data, ${cite(b.id, b.source)}. Estimate: GHS-POP 2025 (European Commission JRC). Census: ${CENSUS_CITE}, summed for blocks whose centre is inside.</p>`;
    } catch (err) {
      if (t === pickToken) box.innerHTML = `<strong>${esc(b.name(f.properties))}</strong><br>Could not count: ${esc(err.message)}`;
    }
  }
  $('nyc-boundary').addEventListener('change', () => showBoundary($('nyc-boundary').value));

  // ---- Open Data in the shape ---------------------------------------------
  const groups = Object.fromEntries(LAYERS.map((l) => [l.id, L.layerGroup()]));
  const results = {};
  const active = () => LAYERS.filter((l) => section.querySelector(`input[data-layer="${l.id}"]`).checked);
  let dataToken = 0, timer = null;

  // The shape as a ring, plus the circle around it (centre and radius in m).
  function shapeInfo() {
    const ring = getRing();
    if (!ring || ring.length < 3) return null;
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    const lat = (s + n) / 2, lon = (w + e) / 2;
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110574;
    let r = 0;
    for (const [x, y] of ring) r = Math.max(r, Math.hypot((x - lon) * kx, (y - lat) * ky));
    return { ring, w, e, s, n, lat, lon, r: Math.ceil(r), wkt: wktOf(ring) };
  }

  const fetchers = {
    async c311(sh) {
      const days = sh.r > 4000 ? 7 : sh.r > 1200 ? 14 : 30;
      const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 19);
      const { counts, total, points } = await countAndPoints('erm2-nwe9', {
        where: `created_date > '${since}' AND within_polygon(location, '${sh.wkt}')`,
        groupBy: 'complaint_type',
        pointSelect: 'complaint_type,descriptor,created_date,latitude,longitude',
        wantPoints: sh.r <= 2500,
      });
      const pts = points && points.filter((r) => r.latitude).map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), tip: `${r.complaint_type}${r.descriptor ? `: ${r.descriptor}` : ''} (${r.created_date.slice(0, 10)})` }));
      return {
        pts,
        html: `<strong>${nf.format(total)}</strong> 311 complaints in the last ${days} days. Most common: ${counts.slice(0, 5).map(([k, v]) => `${esc(k)} (${nf.format(v)})`).join(', ') || 'none'}.${pointsNote(total, pts)}`,
        source: cite('erm2-nwe9', '311 Service Requests from 2020 to Present'),
      };
    },
    async schools(sh) {
      // The whole city is about 2,000 rows, so it is fetched once.
      if (!fetchers._schools) {
        fetchers._schools = soql('ji82-xba5', {
          $select: 'facname,latitude,longitude,factype,facsubgrp,address',
          $where: "facsubgrp in ('PUBLIC K-12 SCHOOLS', 'CHARTER K-12 SCHOOLS')",
          $limit: 10000,
        });
        fetchers._schools.catch(() => { fetchers._schools = null; });
      }
      const rows = (await fetchers._schools).filter((r) => r.latitude && inRing(Number(r.longitude), Number(r.latitude), sh.ring));
      const kind = (r) => (r.facsubgrp === 'CHARTER K-12 SCHOOLS' ? 'charter' : (r.factype || 'school').replace(/ - PUBLIC$/, '').toLowerCase());
      const top = topCounts(rows.map((r) => ({ k: kind(r) })), 'k', 5);
      return {
        pts: rows.map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), tip: `${r.facname} (${kind(r)})` })),
        html: `<strong>${nf.format(rows.length)}</strong> public and charter schools: ${top.map(([k, v]) => `${nf.format(v)} ${esc(k)}`).join(', ') || 'none'}.`,
        source: `${cite('ji82-xba5', 'Facilities Database')} (NYC Planning, from the DOE's school list)`,
      };
    },
    async parks(sh) {
      const gj = await soql('enfh-gkve', { $select: 'signname,typecategory,acres,multipolygon', $where: `intersects(multipolygon, '${sh.wkt}')`, $limit: 3000 }, 'geojson');
      const acres = gj.features.reduce((a, f) => a + (Number(f.properties.acres) || 0), 0);
      const big = gj.features.slice().sort((a, b) => (Number(b.properties.acres) || 0) - (Number(a.properties.acres) || 0)).slice(0, 3);
      return {
        geojson: gj,
        html: `<strong>${nf.format(gj.features.length)}</strong> parks and park properties touch the shape, ${nf.format(acres)} acres in all (whole parks, including any part outside). Largest: ${big.map((f) => esc(f.properties.signname)).join(', ') || 'none'}.`,
        source: cite('enfh-gkve', 'Parks Properties'),
      };
    },
    async trees(sh) {
      // NYC Parks' live tree inventory (updated weekly), living trees only.
      const common = (g) => (g && g.includes(' - ') ? g.split(' - ').slice(1).join(' - ') : g || 'Unknown');
      const { counts, total, points } = await countAndPoints('hn5i-inap', {
        where: `tpstructure = 'Full' AND tpcondition != 'Dead' AND within_polygon(location, '${sh.wkt}')`,
        groupBy: 'genusspecies',
        pointSelect: 'genusspecies,tpcondition,dbh,location',
        wantPoints: sh.r <= 1200,
      });
      const pts = points && points.filter((r) => r.location).map((r) => ({
        lon: r.location.coordinates[0], lat: r.location.coordinates[1],
        tip: `${common(r.genusspecies)}${r.tpcondition ? ` (${r.tpcondition.toLowerCase()})` : ''}${r.dbh ? `, ${r.dbh} in across` : ''}`,
      }));
      return {
        pts,
        html: `<strong>${nf.format(total)}</strong> living street and park trees. Most common: ${counts.slice(0, 5).map(([k, v]) => `${esc(common(k))} (${nf.format(v)})`).join(', ') || 'none'}.${pointsNote(total, pts)}`,
        source: cite('hn5i-inap', 'Forestry Tree Points'),
      };
    },
  };

  function render() {
    const out = $('nyc-out');
    const act = active();
    if (!act.length) { out.innerHTML = ''; return; }
    out.innerHTML = act.map((l) => {
      const r = results[l.id];
      const body = !r ? 'Loading…' : r.error ? esc(r.error) : `${r.html} <span class="hint small">Source: NYC Open Data, ${r.source}.</span>`;
      return `<p class="nyc-line"><span class="dir-dot" style="background:${l.colour}"></span> ${body}</p>`;
    }).join('');
  }

  function draw(l) {
    const g = groups[l.id];
    g.clearLayers();
    const r = results[l.id];
    if (!r || r.error) return;
    if (r.geojson) {
      L.geoJSON(r.geojson, {
        style: { color: l.colour, weight: 1, fillColor: l.colour, fillOpacity: 0.3 },
        onEachFeature: (f, layer) => layer.bindTooltip(esc(f.properties.signname || 'Park'), { sticky: true }),
      }).addTo(g);
    }
    const radius = r.pts && r.pts.length > 5000 ? 1.5 : 3.5;
    for (const p of r.pts || []) {
      L.circleMarker([p.lat, p.lon], { renderer, radius, stroke: radius > 2, color: '#fff', weight: 0.8, fillColor: l.colour, fillOpacity: 0.9, bubblingMouseEvents: false })
        .bindTooltip(esc(p.tip)).addTo(g);
    }
  }

  async function refreshData() {
    const t = ++dataToken;
    const sh = shapeInfo();
    for (const l of LAYERS) if (!active().includes(l)) { groups[l.id].clearLayers(); map.removeLayer(groups[l.id]); }
    if (!on) return;
    if (!sh) { $('nyc-out').innerHTML = active().length ? '<p class="hint small">Draw a circle or shape first.</p>' : ''; return; }
    if (sh.r > 15000) { $('nyc-out').innerHTML = active().length ? '<p class="hint small">Make the circle or shape smaller (up to about 15 km across from its centre) to load NYC Open Data.</p>' : ''; return; }
    for (const l of active()) delete results[l.id];
    render();
    await Promise.all(active().map(async (l) => {
      try {
        const r = await fetchers[l.id](sh);
        if (t !== dataToken) return;
        results[l.id] = r;
      } catch (err) {
        if (t !== dataToken) return;
        results[l.id] = { error: `Could not load: ${err.message}.` };
      }
      groups[l.id].addTo(map);
      draw(l);
      render();
    }));
  }
  for (const box of section.querySelectorAll('input[data-layer]')) box.addEventListener('change', refreshData);

  // ---- Estimate vs 2020 Census for the circle or shape ----------------------
  let compareToken = 0, compareTimer = null;
  async function refreshCompare() {
    const t = ++compareToken;
    const out = $('nyc-compare');
    const ring = getRing();
    if (!on) return;
    if (!ring || ring.length < 3) { out.innerHTML = '<p class="hint small">Draw a circle or shape to compare it with the 2020 Census.</p>'; return; }
    try {
      const e = await ready;
      const [res, cen] = await Promise.all([e.polygon(ring.map(([x, y]) => [y, x])), census2020([[ring]])]);
      if (t !== compareToken) return;
      if (cen === 0 && res.population < 50) { out.innerHTML = '<p class="hint small">No 2020 Census population here; move the circle or shape into the five boroughs.</p>'; return; }
      out.innerHTML = `<p class="an-line">Our estimate (2025): <strong>${nf.format(Math.round(res.population / 10) * 10)}</strong> people.</p>
        ${compareLine(res.population, cen)}
        <p class="hint small">Estimate: GHS-POP 2025 (European Commission JRC), a 100 m grid modelled from satellite imagery. Census: ${CENSUS_CITE}, an actual count, summed for blocks whose centre is inside (parts outside the five boroughs are not counted). Some gap is expected: five years apart, and the grid spreads people across cells.</p>`;
    } catch (err) {
      if (t === compareToken) out.innerHTML = `<p class="hint small">Could not compare: ${esc(err.message)}.</p>`;
    }
  }

  return {
    section,
    enter() {
      on = true;
      map.setView([40.72, -73.95], 11);
      if ($('nyc-boundary').value) showBoundary($('nyc-boundary').value);
      refreshData();
      refreshCompare();
    },
    exit() {
      on = false;
      dataToken++;
      if (boundaryLayer) { map.removeLayer(boundaryLayer); boundaryLayer = null; }
      for (const g of Object.values(groups)) { g.clearLayers(); map.removeLayer(g); }
    },
    shapeChanged() {
      if (!on) return;
      clearTimeout(compareTimer);
      compareTimer = setTimeout(refreshCompare, 300);
      if (!active().length) return;
      clearTimeout(timer);
      timer = setTimeout(refreshData, 600);
    },
  };
}
