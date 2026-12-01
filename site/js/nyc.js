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
  ntacmp: {
    label: 'Neighborhoods: satellite estimate vs 2020 Census', id: '9nt8-h7nd', file: 'nta', source: '2020 Neighborhood Tabulation Areas',
    name: (p) => `${p.ntaname} (${p.boroname})`, compare: true,
  },
  eszone: { label: 'Elementary school zones', id: 'cmjf-yawu', source: 'School Zones 2024-2025 (Elementary School)', name: (p) => `Zone of ${p.label || p.dbn} (District ${Number(p.schooldist)})` },
};

// Satellite minus Census, as a share of the Census count: blue where the
// satellite estimate is too low, red where too high.
function diffColour(pctDiff) {
  if (pctDiff == null) return '#adb5bd';
  const t = Math.max(-1, Math.min(1, pctDiff / 30));
  const blue = [33, 102, 172], red = [178, 24, 43], mid = [247, 247, 247];
  const [a, b] = t < 0 ? [mid, blue] : [mid, red];
  const k = Math.abs(t);
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(',')})`;
}
const COMPARE_LEGEND = `<span class="nyc-legend"><span style="background:${diffColour(-30)}"></span>30% too low <span style="background:${diffColour(-10)}"></span> <span style="background:${diffColour(0)}"></span>right <span style="background:${diffColour(10)}"></span> <span style="background:${diffColour(30)}"></span>30% too high <span style="background:#adb5bd"></span>parks, airports and other places with under 1,000 residents</span>`;

const LAYERS = [
  { id: 'collisions', group: 'Streets and transit', label: 'Motor vehicle collisions (last 12 months)', colour: '#c92a2a' },
  { id: 'subway', group: 'Streets and transit', label: 'Subway stations and ridership', colour: '#0039a6' },
  { id: 'citibike', group: 'Streets and transit', label: 'Citi Bike stations (live)', colour: '#0f8ce0' },
  { id: 'pluto', group: 'Housing and buildings', label: 'Land use, building age and homes (PLUTO)', colour: '#ae3ec9' },
  { id: 'hpd', group: 'Housing and buildings', label: 'Open housing code violations (HPD)', colour: '#d6336c' },
  { id: 'affordable', group: 'Housing and buildings', label: 'Affordable housing built or preserved', colour: '#37b24d' },
  { id: 'permits', group: 'Housing and buildings', label: 'Building permits and new buildings (DOB)', colour: '#f08c00' },
  { id: 'flood', group: 'Environment and climate', label: 'Flood risk in a heavy storm', colour: '#1d4ed8' },
  { id: 'air', group: 'Environment and climate', label: 'Air quality (NYC Community Air Survey)', colour: '#868e96' },
  { id: 'trees', group: 'Environment and climate', label: 'Street trees', colour: '#5c940d' },
  { id: 'parks', group: 'Environment and climate', label: 'Parks', colour: '#2b8a3e' },
  { id: 'restaurants', group: 'Everyday', label: 'Restaurant inspection grades', colour: '#2f9e44' },
  { id: 'c311', group: 'Everyday', label: '311 complaints (recent)', colour: '#e8590c' },
  { id: 'schools', group: 'Everyday', label: 'Public and charter schools', colour: '#1c7ed6' },
  { id: 'wifi', group: 'Everyday', label: 'Public Wi-Fi and LinkNYC kiosks', colour: '#7048e8' },
  { id: 'rodents', group: 'Everyday', label: 'Rodent inspections (last 12 months)', colour: '#795548' },
];
const NYS = 'https://data.ny.gov/resource/';
const citeNYS = (id, name) => `<a href="https://data.ny.gov/d/${id}" target="_blank" rel="noopener">${esc(name)}</a>`;
const pct = (a, b) => (b > 0 ? `${Math.round((100 * a) / b)}%` : '–');
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
const sumOf = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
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
// People and children (under 18) in polygons from the 2020 Census blocks.
async function censusPeople(polys) {
  const { pts, stride = 3 } = await loadCensus();
  const boxes = polys.map((rings) => {
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    return { rings, w, e, s, n };
  });
  let total = 0, kids = 0;
  const blocks = [];
  for (let i = 0; i < pts.length; i += stride) {
    const x = pts[i], y = pts[i + 1];
    for (const b of boxes) {
      if (x < b.w || x > b.e || y < b.s || y > b.n) continue;
      if (inRing(x, y, b.rings[0]) && !b.rings.slice(1).some((h) => inRing(x, y, h))) {
        total += pts[i + 2];
        if (stride > 3) kids += pts[i + 3];
        blocks.push(i);
        break;
      }
    }
  }
  return { pop: total, kids, blocks };
}
async function census2020(polys) {
  return (await censusPeople(polys)).pop;
}
function compareLine(est, cen) {
  const d = cen > 0 ? ((est - cen) / cen) * 100 : null;
  const diff = d == null ? '' : Math.abs(d) < 0.5 ? ' (about the same)' : ` (our estimate is ${Math.abs(d).toFixed(d > -10 && d < 10 ? 1 : 0)}% ${d > 0 ? 'higher' : 'lower'})`;
  return `<p class="an-line">2020 Census: <strong>${nf.format(cen)}</strong> people${diff}.</p>`;
}
const CENSUS_CITE = '<a href="https://www.census.gov/programs-surveys/decennial-census/about/rdo/summary-files.html" target="_blank" rel="noopener">2020 Census block counts</a> (US Census Bureau)';

const ringArea = (r) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(a / 2);
};
// Douglas-Peucker on an open polyline.
function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-12;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function simplifyRing(ring, tol) {
  let r = ring.slice();
  const [fx, fy] = r[0], [lx, ly] = r[r.length - 1];
  if (fx === lx && fy === ly) r.pop();
  if (r.length < 4) return null;
  // Split at the point farthest from the first so both halves are open lines.
  let far = 1, fd = -1;
  for (let i = 1; i < r.length; i++) { const d = Math.hypot(r[i][0] - r[0][0], r[i][1] - r[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = simplify(r.slice(0, far + 1), tol), b = simplify(r.slice(far).concat([r[0]]), tol);
  const out = a.concat(b.slice(1));
  return out.length >= 4 ? out : null; // closed: last point equals first
}
function closeRing(r) {
  const c = r.slice();
  const [fx, fy] = c[0], [lx, ly] = c[c.length - 1];
  if (fx !== lx || fy !== ly) c.push(c[0]);
  return c;
}
// The shape as a Socrata MULTIPOLYGON, simplified to about maxPts points so
// the query URL stays short (slivers and tiny islands are left out).
function wktOf(polys, maxPts = 300) {
  const total = polys.reduce((a, rings) => a + ringArea(rings[0]), 0);
  const min = total * 0.002;
  const kept = polys.filter((rings) => ringArea(rings[0]) >= min).map((rings) => [rings[0], ...rings.slice(1).filter((h) => ringArea(h) >= min)]);
  let tol = 0, out = null;
  for (let k = 0; k < 30; k++) {
    out = [];
    for (const rings of kept) {
      const done = rings.map((r) => (tol ? simplifyRing(r, tol) : closeRing(r)));
      if (!done[0]) continue; // the outline collapsed: leave the piece out
      out.push([done[0], ...done.slice(1).filter(Boolean)]);
    }
    const n = out.reduce((a, rings) => a + rings.reduce((b, r) => b + r.length, 0), 0);
    if (n <= maxPts) break;
    tol = tol ? tol * 1.6 : 2e-5;
  }
  const ringTxt = (r) => `(${r.map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).join(',')})`;
  return `MULTIPOLYGON(${out.map((rings) => `(${rings.map(ringTxt).join(',')})`).join(',')})`;
}
// Is a point inside polygons given as [[outer, ...holes], ...]?
function inPolys(x, y, polys) {
  return polys.some((rings) => inRing(x, y, rings[0]) && !rings.slice(1).some((h) => inRing(x, y, h)));
}

// Count rows by type inside the shape on NYC Open Data's side; download the
// points too when the shape is small enough to hold few of them.
// With gridCol (a point column) and too many rows to draw one by one, NYC
// Open Data also counts them in small squares (snap_to_grid), drawn as dots
// sized by how many fall in each.
async function countAndPoints(id, { where, groupBy, pointSelect, wantPoints, maxPoints = MAX_POINTS, gridCol, sh }) {
  const countsP = soql(id, { $select: `${groupBy} as k, count(*) as n`, $where: where, $group: groupBy, $order: 'n DESC', $limit: 50000 });
  const pointsP = wantPoints ? soql(id, { $select: pointSelect, $where: where, $limit: maxPoints + 1 }) : null;
  if (pointsP) pointsP.catch(() => {});
  const counts = (await countsP).map((r) => [r.k || 'Unknown', Number(r.n)]);
  const total = counts.reduce((a, [, n]) => a + n, 0);
  let points = null;
  if (pointsP) {
    try { points = await pointsP; } catch { points = null; }
    if (points && points.length > maxPoints) points = null;
  }
  let grid = null;
  if (!points && total && gridCol && sh) {
    const cell = sh.r <= 4000 ? 0.001 : 0.002;
    try {
      const rows = await soql(id, { $select: `snap_to_grid(${gridCol}, ${cell}) as g, count(*) as n`, $where: where, $group: 'g', $limit: 50000 });
      grid = { cell, cells: rows.filter((r) => r.g && r.g.coordinates).map((r) => ({ lon: r.g.coordinates[0], lat: r.g.coordinates[1], n: Number(r.n) })) };
    } catch { grid = null; }
  }
  return { counts, total, points, grid };
}
// Grid squares as dots: bigger and darker where there are more.
function gridDots(grid, noun) {
  if (!grid || !grid.cells.length) return null;
  const max = Math.max(...grid.cells.map((c) => c.n));
  const m = Math.round(grid.cell * 111000 / 10) * 10;
  return grid.cells.map((c) => ({ lat: c.lat, lon: c.lon, size: 2 + 7 * Math.sqrt(c.n / max), tip: `${nf.format(c.n)} ${noun} in this ${m} m square` }));
}
const pointsNote = (total, pts, grid) => (pts || !total ? '' : grid ? ' <span class="hint small">Too many to map one by one, so each dot is a small square sized by how many are in it; make the shape smaller to see them individually.</span>' : ` <span class="hint small">Too many to map one by one; make the shape smaller to see them as points.</span>`);

async function soql(id, params, ext = 'json', base = SOCRATA) {
  const q = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  // NYC Open Data sometimes answers 503 when busy; try again twice.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base}${id}.${ext}?${q}`);
    if (res.ok) return res.json();
    if ((res.status !== 503 && res.status !== 429) || attempt >= 2) throw new Error(`NYC Open Data did not answer (${res.status}); try again in a moment`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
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

// ---- Flood map: a paletted PNG (site/nyc/flood2050.png, made by
// popradius/fetch_nyc_flood.py) read into memory once and counted per shape.
let floodP = null;
function loadFlood() {
  if (!floodP) {
    floodP = (async () => {
      const meta = await (await fetch('nyc/flood2050.json')).json();
      const img = new Image();
      img.src = 'nyc/flood2050.png';
      await img.decode();
      const c = document.createElement('canvas');
      c.width = meta.width; c.height = meta.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, meta.width, meta.height).data;
      // Back from colours to categories (0 = dry).
      const cat = new Uint8Array(meta.width * meta.height);
      for (let i = 0, j = 0; i < cat.length; i++, j += 4) {
        if (rgba[j + 3] < 128) continue;
        let best = 0, bd = Infinity;
        for (let k = 1; k < meta.palette.length; k++) {
          const [r, g, b] = meta.palette[k];
          const d = Math.abs(rgba[j] - r) + Math.abs(rgba[j + 1] - g) + Math.abs(rgba[j + 2] - b);
          if (d < bd) { bd = d; best = k; }
        }
        cat[i] = best;
      }
      return { meta, cat };
    })();
    floodP.catch(() => { floodP = null; });
  }
  return floodP;
}
// 2020 Census residents whose block's interior point lies within one
// pixel (about 25 m) of flooding.  idx: indexes into pts (all when null).
function floodPeople({ meta, cat }, pts, stride, idx) {
  const [W, , , N] = meta.bounds;
  const dx = (meta.bounds[2] - W) / meta.width, dy = (N - meta.bounds[1]) / meta.height;
  let wet = 0;
  const one = (i) => {
    const px = Math.floor((pts[i] - W) / dx), py = Math.floor((N - pts[i + 1]) / dy);
    for (let y = py - 1; y <= py + 1; y++) {
      if (y < 0 || y >= meta.height) continue;
      for (let x = px - 1; x <= px + 1; x++) {
        if (x >= 0 && x < meta.width && cat[y * meta.width + x]) { wet += pts[i + 2]; return; }
      }
    }
  };
  if (idx) for (const i of idx) one(i);
  else for (let i = 0; i < pts.length; i += stride) one(i);
  return wet;
}
// Pixels of each flood category inside polygons, by scanline fill.
function floodCounts({ meta, cat }, polys) {
  const [W, S, E, N] = meta.bounds;
  const dx = (E - W) / meta.width, dy = (N - S) / meta.height;
  const edges = [];
  let top = Infinity, bottom = -Infinity;
  for (const rings of polys) {
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const x1 = (r[j][0] - W) / dx, y1 = (N - r[j][1]) / dy, x2 = (r[i][0] - W) / dx, y2 = (N - r[i][1]) / dy;
        if (y1 === y2) continue;
        edges.push([x1, y1, x2, y2]);
        top = Math.min(top, y1, y2); bottom = Math.max(bottom, y1, y2);
      }
    }
  }
  const counts = new Array(meta.palette.length).fill(0);
  const y0 = Math.max(0, Math.floor(top)), y1 = Math.min(meta.height - 1, Math.ceil(bottom));
  const xs = [];
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (const [ax, ay, bx, by] of edges) {
      if ((ay > yc) !== (by > yc)) xs.push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5)), to = Math.min(meta.width - 1, Math.floor(xs[k + 1] - 0.5));
      const row = y * meta.width;
      for (let x = from; x <= to; x++) counts[cat[row + x]]++;
    }
  }
  const cellKm2 = dx * 111.32 * Math.cos(((N + S) / 2) * Math.PI / 180) * dy * 110.574;
  return { counts, cellKm2 };
}

// ---- Air quality: 2020 Census blocks assigned to community districts once,
// so a shape's air quality is weighted by where people live.
let blockCdP = null;
function blockCds() {
  if (!blockCdP) {
    blockCdP = (async () => {
      const [{ pts, stride = 3 }, cd] = await Promise.all([loadCensus(), fetch('nyc/cd.json').then((r) => r.json())]);
      const areas = cd.features.map((f) => {
        const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
        for (const rings of polys) for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
        return { id: String(Number(f.properties.boro_cd)), polys, w, e, s, n };
      });
      const out = new Array(pts.length / stride).fill(null);
      for (let i = 0; i < pts.length; i += stride) {
        const x = pts[i], y = pts[i + 1];
        for (const a of areas) if (x >= a.w && x <= a.e && y >= a.s && y <= a.n && inPolys(x, y, a.polys)) { out[i / stride] = a.id; break; }
      }
      return { pts, stride, cdOf: out };
    })();
    blockCdP.catch(() => { blockCdP = null; });
  }
  return blockCdP;
}

export function setupNYC({ map, panel, ready, getRing, onArea }) {
  const section = document.createElement('section');
  section.className = 'nyc-panel';
  section.id = 'nyc-section';
  section.innerHTML = `
    <h2>NYC mode</h2>
    <p class="hint small">New York's own boundaries and NYC Open Data, on top of everything else. The dashed line is the city limits. Population figures are 2025 GHS-POP estimates, compared with the 2020 Census.</p>
    <div id="nyc-compare-wrap">
      <h3>Your circle or shape</h3>
      <div class="nyc-compare" id="nyc-compare"><p class="hint small">Loading…</p></div>
    </div>
    <h3>Boundaries</h3>
    <label class="nyc-select">Show <select id="nyc-boundary">
      <option value="">None</option>
      ${Object.entries(BOUNDARIES).map(([k, b]) => `<option value="${k}">${esc(b.label)}</option>`).join('')}
    </select></label>
    <p class="hint small" id="nyc-boundary-hint"></p>
    <div class="nyc-picked" id="nyc-picked" hidden></div>
    <h3 id="nyc-data-title">NYC Open Data in your circle or shape</h3>
    <div class="nyc-layers">
      <label><input type="radio" name="nyc-layer" value="" checked> None</label>
      ${[...new Set(LAYERS.map((l) => l.group))].map((g) => `<div class="nyc-group">${esc(g)}</div>${LAYERS.filter((l) => l.group === g).map((l) => `<label><input type="radio" name="nyc-layer" data-layer="${l.id}" value="${l.id}"> <span class="dir-dot" style="background:${l.colour}"></span>${esc(l.label)}</label>`).join('')}`).join('')}
    </div>
    <div class="nyc-out" id="nyc-out"></div>`;
  panel.append(section);
  const $ = (id) => section.querySelector(`#${id}`);

  let on = false;
  // Data dots go on their own pane above the population circle and the
  // boundaries, which would otherwise catch the mouse.  The pane ignores the
  // mouse itself (so circles and districts stay clickable) and hovering is
  // done here: the nearest dot within a few pixels shows its details.
  const dotPane = map.createPane('nycDots');
  dotPane.style.zIndex = 450;
  dotPane.style.pointerEvents = 'none';
  const renderer = L.canvas({ padding: 0.3, pane: 'nycDots' });
  let hoverPts = []; // [{ latlng, tip, rad }]
  const hoverTip = L.tooltip({ direction: 'top', offset: [0, -6], className: 'nyc-hover' });
  let hoverFrame = 0, lastMove = null;
  function hoverAt(cp) {
    let best = null, bd = Infinity;
    for (const p of hoverPts) {
      const q = map.latLngToContainerPoint(p.latlng);
      const d = Math.hypot(q.x - cp.x, q.y - cp.y);
      if (d < bd && d <= p.rad + 5) { bd = d; best = p; }
    }
    if (best) {
      hoverTip.setLatLng(best.latlng).setContent(best.html);
      if (!map.hasLayer(hoverTip)) hoverTip.addTo(map);
    } else if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip);
    map.getContainer().classList.toggle('nyc-dot-hover', !!best);
    return !!best;
  }
  const mapEl = map.getContainer();
  mapEl.addEventListener('mousemove', (ev) => {
    if (!on || !hoverPts.length) return;
    lastMove = map.mouseEventToContainerPoint(ev);
    if (!hoverFrame) hoverFrame = requestAnimationFrame(() => { hoverFrame = 0; if (lastMove) hoverAt(lastMove); });
  });
  mapEl.addEventListener('mouseleave', () => { lastMove = null; if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip); });
  // Touch screens have no hover: a tap near a dot shows it instead.
  mapEl.addEventListener('pointerup', (ev) => { if (on && hoverPts.length && ev.pointerType !== 'mouse') hoverAt(map.mouseEventToContainerPoint(ev)); });
  map.on('zoomstart movestart', () => { if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip); });

  // The city limits (the five boroughs, water areas included), always shown.
  let limitsLayer = null, limitsP = null;
  async function showLimits() {
    if (!limitsP) {
      limitsP = fetch('nyc/citylimits.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      limitsP.catch(() => { limitsP = null; });
    }
    try {
      const gj = await limitsP;
      if (!on || limitsLayer) return;
      limitsLayer = L.geoJSON(gj, { interactive: false, style: { color: '#212529', weight: 2.5, opacity: 0.85, dashArray: '8 5', fill: false } }).addTo(map);
    } catch { /* the outline is a nicety */ }
  }

  // ---- Boundaries ---------------------------------------------------------
  const boundaryCache = new Map();
  let compareP = null;
  let boundaryLayer = null, picked = null, pickToken = 0;
  // The clicked area, which stands in for the circle or shape.
  let area = null, areaLayer = null;
  function setArea(a) {
    area = a;
    if (areaLayer) { map.removeLayer(areaLayer); areaLayer = null; }
    if (a) {
      areaLayer = L.geoJSON(a.feature, { interactive: false, style: { color: '#5f3dc4', weight: 3, fillColor: '#7048e8', fillOpacity: 0.12 } }).addTo(map);
    } else {
      $('nyc-picked').hidden = true;
    }
    $('nyc-compare-wrap').hidden = !!a;
    $('nyc-data-title').textContent = a ? `NYC Open Data in ${a.name}` : 'NYC Open Data in your circle or shape';
    if (onArea) onArea(a ? { name: a.name, polys: a.polys } : null);
  }
  async function showBoundary(kind) {
    if (boundaryLayer) { map.removeLayer(boundaryLayer); boundaryLayer = null; }
    picked = null;
    if (!kind) { $('nyc-boundary-hint').textContent = ''; if (area) setArea(null); return; }
    const b = BOUNDARIES[kind];
    $('nyc-boundary-hint').textContent = 'Loading…';
    try {
      if (!boundaryCache.has(kind)) {
        // Simplified copies kept with the site (fast, and they work on weak
        // Wi-Fi); fall back to NYC Open Data itself.
        const p = fetch(`nyc/${b.file || kind}.json`).then((r) => (r.ok ? r.json() : soql(b.id, { $limit: 5000 }, 'geojson')));
        p.catch(() => boundaryCache.delete(kind));
        boundaryCache.set(kind, p);
      }
      const gj = await boundaryCache.get(kind);
      let cmp = null;
      if (b.compare) {
        if (!compareP) { compareP = fetch('nyc/nta_compare.json').then((r) => r.json()); compareP.catch(() => { compareP = null; }); }
        cmp = await compareP;
      }
      if ($('nyc-boundary').value !== kind || !on) return;
      const info = (f) => cmp && cmp[f.properties.nta2020];
      const base = (f) => {
        if (!cmp) return { color: '#7048e8', weight: 1.5, fillColor: '#7048e8', fillOpacity: 0.06 };
        const c = info(f);
        return { color: '#495057', weight: 0.6, fillColor: diffColour(c && c.c >= 1000 ? c.p : null), fillOpacity: 0.75 };
      };
      const tip = (f) => {
        const c = info(f);
        if (!c) return esc(b.name(f.properties));
        const d = c.g - c.c;
        return `<strong>${esc(b.name(f.properties))}</strong><br>2020 Census: ${nf.format(c.c)}<br>Satellite estimate (2025): ${nf.format(c.g)}<br>${c.c >= 1000 ? `${d >= 0 ? '+' : ''}${c.p}% (${d >= 0 ? '+' : ''}${nf.format(d)} people)` : `${nf.format(d)} more people than the Census found: almost no one lives here`}`;
      };
      boundaryLayer = L.geoJSON(gj, {
        style: base,
        bubblingMouseEvents: false,
        onEachFeature: (f, layer) => {
          layer._nycBase = base(f);
          layer.bindTooltip(tip(f), { sticky: true });
          layer.on('mouseover', () => layer !== picked && layer.setStyle({ weight: 2.5 }));
          layer.on('mouseout', () => layer !== picked && layer.setStyle(layer._nycBase));
          layer.on('click', () => pick(kind, f, layer));
        },
      }).addTo(map);
      $('nyc-boundary-hint').innerHTML = b.compare
        ? `Where the satellite estimate (GHS-POP 2025) misses the 2020 Census count. ${COMPARE_LEGEND} Click a neighborhood to use it instead of your circle. ${gj.features.length} areas. Data: <a href="https://github.com/rahulk462/Population-Around-a-Point/tree/main/derived" target="_blank" rel="noopener">CSV and GeoJSON on GitHub</a>.`
        : `Click an area to use it instead of your circle or shape: the population and the NYC Open Data below are then for that area. Set Show to None to get the circle back. ${gj.features.length} areas. Source: NYC Open Data, ${cite(b.id, b.source)}.`;
    } catch (err) {
      $('nyc-boundary-hint').textContent = `Could not load the boundaries: ${err.message}.`;
    }
  }

  async function pick(kind, f, layer) {
    const b = BOUNDARIES[kind];
    if (picked && boundaryLayer && boundaryLayer.hasLayer(picked)) picked.setStyle(picked._nycBase || { weight: 1.5, fillOpacity: 0.06, color: '#7048e8' });
    picked = layer;
    layer.setStyle(b.compare ? { weight: 3, color: '#212529' } : { weight: 3, fillOpacity: 0.25, color: '#5f3dc4' });
    const t = ++pickToken;
    const box = $('nyc-picked');
    box.hidden = false;
    box.innerHTML = `<strong>${esc(b.name(f.properties))}</strong><br>Counting people…`;
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    setArea({ name: b.name(f.properties), polys, feature: f });
    try {
      const e = await ready;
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
  // One layer at a time on the map; the last few answers for the same shape
  // stay listed underneath as text.
  const active = () => LAYERS.filter((l) => section.querySelector(`input[data-layer="${l.id}"]`).checked);
  let recent = [];
  const RECENT = 4;
  let dataToken = 0, timer = null;

  // The shape as a ring, plus the circle around it (centre and radius in m).
  function shapeInfo() {
    let polys;
    if (area) polys = area.polys;
    else {
      const ring = getRing();
      if (!ring || ring.length < 3) return null;
      polys = [[ring]];
    }
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const rings of polys) for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    const lat = (s + n) / 2, lon = (w + e) / 2;
    const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110574;
    let r = 0;
    for (const rings of polys) for (const [x, y] of rings[0]) r = Math.max(r, Math.hypot((x - lon) * kx, (y - lat) * ky));
    let popP = null, peopleP = null;
    return {
      // 2020 Census residents and children in the shape.
      people: () => (peopleP ||= censusPeople(polys)),
      polys, inside: (x, y) => inPolys(x, y, polys), w, e, s, n, lat, lon, r: Math.ceil(r), wkt: wktOf(polys),
      // GHS-POP people, area and land in the shape (holes subtracted).
      pop: () => (popP ||= (async () => {
        const est = await ready;
        let population = 0, areaKm2 = 0, landKm2 = 0, landKnown = true;
        for (const rings of polys) {
          for (let h = 0; h < rings.length; h++) {
            const res = await est.polygon(rings[h].map(([x, y]) => [y, x]));
            const sign = h === 0 ? 1 : -1;
            population += sign * res.population;
            areaKm2 += sign * res.areaKm2;
            if (res.landKm2 == null) landKnown = false; else landKm2 += sign * res.landKm2;
          }
        }
        return { population, areaKm2, landKm2: landKnown ? landKm2 : areaKm2 };
      })()),
    };
  }

  // ---- Per-person rates: a layer's count per resident (2020 Census) next
  // to the same rate for the whole city.  City totals are fetched once.
  const cityTotals = new Map();
  const cityTotal = (key, fn) => {
    if (!cityTotals.has(key)) {
      const p = fn();
      p.catch(() => cityTotals.delete(key));
      cityTotals.set(key, p);
    }
    return cityTotals.get(key);
  };
  // Citywide counts too slow to ask for live, from scripts/nyc_city_totals.py.
  const slowTotal = (key) => cityTotal('slow', () => fetch('nyc/city_totals.json').then((r) => r.json())).then((t) => t[key] ?? null, () => null);
  const fmtRate = (v) => (v >= 100 ? nf.format(v) : v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v >= 0.1 ? v.toFixed(2) : v > 0 ? String(+v.toPrecision(2)) : '0');
  const vsCity = (r, c) => {
    const x = r / c;
    return x >= 1.15 ? `<span class="nyc-hi">${x >= 2 ? `${x.toFixed(1)}× the` : `${Math.round((x - 1) * 100)}% above the`} city rate</span>`
      : x <= 0.87 ? `<span class="nyc-lo">${x <= 0.5 ? `${(1 / x).toFixed(1)}× below the` : `${Math.round((1 - x) * 100)}% below the`} city rate</span>`
      : 'about the city rate';
  };
  // count: in the shape; per: e.g. 1000; what: "311 complaints"; cityCount:
  // a promise of the city's count; basis: 'pop' or 'kids'.  Gives the
  // headline line shown above a layer's details.
  async function rateHtml(sh, { count, per, what, cityCount, basis = 'pop', note = '' }) {
    try {
      const [people, census, city] = await Promise.all([sh.people(), loadCensus(), cityCount]);
      const denom = basis === 'kids' ? people.kids : people.pop;
      const cityDenom = basis === 'kids' ? census.kids : census.total;
      const who = basis === 'kids' ? 'children' : 'residents';
      if (denom < 200) return `<div class="nyc-rate nyc-rate-none">Too few ${who} here for a per-person rate (${nf.format(denom)} in the 2020 Census).</div>`;
      const r = (count / denom) * per, c = city != null && cityDenom ? (Number(city) / cityDenom) * per : null;
      return `<div class="nyc-rate"><strong>${fmtRate(r)}</strong> ${what} per ${nf.format(per)} ${who}${note}${c ? `<span class="nyc-rate-city">city: ${fmtRate(c)} · ${vsCity(r, c)}</span>` : ''}</div>`;
    } catch {
      return '';
    }
  }

  const fetchers = {
    async collisions(sh) {
      const where = `crash_date > '${ago(365)}' AND within_polygon(location, '${sh.wkt}')`;
      const [tot] = await soql('h9gi-nx95', {
        $select: 'count(*) as n, sum(number_of_persons_injured) as inj, sum(number_of_persons_killed) as killed, sum(number_of_pedestrians_injured) as pi, sum(number_of_pedestrians_killed) as pk, sum(number_of_cyclist_injured) as ci, sum(number_of_cyclist_killed) as ck',
        $where: where,
      });
      const [ped] = await soql('h9gi-nx95', { $select: 'count(*) as n', $where: `${where} AND (number_of_pedestrians_injured > 0 OR number_of_pedestrians_killed > 0)` });
      const [cyc] = await soql('h9gi-nx95', { $select: 'count(*) as n', $where: `${where} AND (number_of_cyclist_injured > 0 OR number_of_cyclist_killed > 0)` });
      const n = Number(tot.n) || 0;
      let pts = null;
      if (sh.r <= 2500) {
        const rows = await soql('h9gi-nx95', {
          $select: 'crash_date,on_street_name,cross_street_name,number_of_persons_injured,number_of_persons_killed,latitude,longitude',
          $where: `${where} AND (number_of_persons_injured > 0 OR number_of_persons_killed > 0)`, $limit: MAX_POINTS + 1,
        });
        if (rows.length <= MAX_POINTS) {
          pts = rows.filter((r) => r.latitude && Number(r.latitude) !== 0).map((r) => {
            const k = Number(r.number_of_persons_killed) || 0, i = Number(r.number_of_persons_injured) || 0;
            return { lat: Number(r.latitude), lon: Number(r.longitude), colour: k ? '#000' : '#c92a2a', size: k ? 5 : 3,
              tip: `${r.crash_date.slice(0, 10)}${r.on_street_name ? `, ${r.on_street_name.trim()}` : ''}${r.cross_street_name ? ` and ${r.cross_street_name.trim()}` : ''}: ${k ? `${k} killed, ` : ''}${i} injured` };
          });
        }
      }
      const killed = Number(tot.killed) || 0;
      const rate = rateHtml(sh, {
        count: (Number(tot.inj) || 0) + killed, per: 100, what: 'people hurt or killed in crashes a year',
        cityCount: cityTotal('collisions', async () => { const [c] = await soql('h9gi-nx95', { $select: 'sum(number_of_persons_injured) as i, sum(number_of_persons_killed) as k', $where: `crash_date > '${ago(365)}'` }); return (Number(c.i) || 0) + (Number(c.k) || 0); }),
        note: ' <span class="hint small">(counted where the crash happened, so busy roads and places many people visit rank high)</span>',
      });
      return {
        rate,
        pts,
        html: `<strong>${nf.format(n)}</strong> crashes in the last 12 months: <strong>${nf.format(Number(tot.inj) || 0)}</strong> people injured and <strong>${nf.format(killed)}</strong> killed. ${pct(Number(ped.n), n)} of crashes hurt a pedestrian (${nf.format(Number(tot.pi) || 0)} injured, ${nf.format(Number(tot.pk) || 0)} killed) and ${pct(Number(cyc.n), n)} a cyclist (${nf.format(Number(tot.ci) || 0)} injured, ${nf.format(Number(tot.ck) || 0)} killed).${pts ? ' Dots are crashes with injuries; black ones killed someone.' : n ? ' <span class="hint small">Make the shape smaller to see the crashes with injuries as dots.</span>' : ''}`,
        source: cite('h9gi-nx95', 'Motor Vehicle Collisions - Crashes'),
      };
    },
    async subway(sh) {
      if (!fetchers._subwayMonth) {
        fetchers._subwayMonth = soql('ak4z-sape', { $select: 'max(month) as m' }, 'json', NYS).then((r) => r[0].m);
        fetchers._subwayMonth.catch(() => { fetchers._subwayMonth = null; });
      }
      const month = await fetchers._subwayMonth;
      const rows = await soql('ak4z-sape', {
        $select: 'station_complex_id, station_complex, sum(ridership) as r, max(latitude) as lat, max(longitude) as lon',
        $where: `month = '${month}' AND within_polygon(georeference, '${sh.wkt}')`,
        $group: 'station_complex_id, station_complex', $order: 'r DESC', $limit: 1000,
      }, 'json', NYS);
      const d = new Date(month);
      const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      const monthName = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const daily = rows.map((r) => ({ ...r, day: Number(r.r) / days }));
      const total = daily.reduce((a, r) => a + r.day, 0);
      const p = await sh.people();
      const max = Math.max(1, ...daily.map((r) => r.day));
      const rate = rateHtml(sh, {
        count: total, per: 100, what: 'subway entries a day',
        cityCount: cityTotal(`subway ${month}`, async () => { const [c] = await soql('ak4z-sape', { $select: 'sum(ridership) as r', $where: `month = '${month}'` }, 'json', NYS); return Number(c.r) / days; }),
        note: ' <span class="hint small">(commuters and visitors count where they enter)</span>',
      });
      return {
        rate,
        pts: daily.map((r) => ({ lat: Number(r.lat), lon: Number(r.lon), size: 3 + 9 * Math.sqrt(r.day / max), tip: `${r.station_complex}: ${nf.format(r.day)} riders a day` })),
        html: rows.length
          ? `<strong>${nf.format(p.pop)}</strong> people lived here in 2020; <strong>${nf.format(Math.round(total / 100) * 100)}</strong> riders enter its ${rows.length} subway station${rows.length === 1 ? '' : 's'} each day (average for ${monthName}). Busiest: ${daily.slice(0, 3).map((r) => `${esc(r.station_complex)} (${nf.format(r.day)})`).join(', ')}.`
          : 'No subway stations in the shape.',
        publisher: 'data.ny.gov (MTA)',
        source: `${citeNYS('ak4z-sape', 'MTA Subway Station Monthly Ridership')}; residents: ${CENSUS_CITE}`,
      };
    },
    async citibike(sh) {
      const base = 'https://gbfs.lyft.com/gbfs/2.3/bkn/en/';
      if (!fetchers._cbInfo) {
        fetchers._cbInfo = fetch(`${base}station_information.json`).then((r) => r.json());
        fetchers._cbInfo.catch(() => { fetchers._cbInfo = null; });
      }
      const [info, status] = await Promise.all([fetchers._cbInfo, fetch(`${base}station_status.json`).then((r) => r.json())]);
      const st = new Map(status.data.stations.map((x) => [x.station_id, x]));
      const inside = info.data.stations.filter((x) => sh.inside(x.lon, x.lat)).map((x) => ({ ...x, s: st.get(x.station_id) || {} }));
      const live = inside.filter((x) => x.s.is_installed && x.s.is_renting);
      const bikes = sumOf(live.map((x) => x.s), 'num_bikes_available'), ebikes = sumOf(live.map((x) => x.s), 'num_ebikes_available');
      const docks = sumOf(live.map((x) => x.s), 'num_docks_available');
      const rate = rateHtml(sh, {
        count: sumOf(inside, 'capacity'), per: 100, what: 'Citi Bike docks',
        cityCount: cityTotal('citibike', async () => sumOf(info.data.stations.filter((x) => x.region_id === '71'), 'capacity')),
      });
      const when = new Date((status.last_updated || Date.now() / 1000) * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      return {
        rate,
        pts: inside.map((x) => {
          const b = x.s.num_bikes_available || 0;
          return { lat: x.lat, lon: x.lon, colour: !x.s.is_renting ? '#adb5bd' : b === 0 ? '#fa5252' : b < 3 ? '#fab005' : '#0f8ce0',
            tip: `${x.name}: ${b} bikes (${x.s.num_ebikes_available || 0} e-bikes), ${x.s.num_docks_available || 0} free docks` };
        }),
        html: inside.length
          ? `<strong>${nf.format(live.length)}</strong> Citi Bike stations working right now (as of ${when}): <strong>${nf.format(bikes)}</strong> bikes available, ${nf.format(ebikes)} of them electric, and ${nf.format(docks)} free docks. Red dots are empty, yellow nearly empty.`
          : 'No Citi Bike stations in the shape.',
        publisher: 'Citi Bike (Lyft)',
        source: '<a href="https://citibikenyc.com/system-data" target="_blank" rel="noopener">live GBFS feed</a>',
      };
    },
    async pluto(sh) {
      const where = `within_polygon(make_point(latitude, longitude), '${sh.wkt}')`;
      const [uses, years, zones] = await Promise.all([
        soql('64uk-42ks', { $select: 'landuse, count(*) as n, sum(unitsres) as u, sum(lotarea) as a', $where: where, $group: 'landuse', $limit: 50 }),
        soql('64uk-42ks', { $select: 'yearbuilt, count(*) as n', $where: `${where} AND yearbuilt > 0 AND numbldgs > 0`, $group: 'yearbuilt', $limit: 1000 }),
        soql('64uk-42ks', { $select: 'zonedist1, sum(lotarea) as a', $where: where, $group: 'zonedist1', $order: 'a DESC', $limit: 4 }),
      ]);
      const LU = { 1: 'one and two family', 2: 'walk-up apartments', 3: 'elevator apartments', 4: 'mixed residential and commercial', 5: 'commercial and office', 6: 'industrial', 7: 'transportation and utility', 8: 'public facilities and institutions', 9: 'open space', 10: 'parking', 11: 'vacant land' };
      const lots = sumOf(uses, 'n'), units = sumOf(uses, 'u'), area = sumOf(uses, 'a');
      const resArea = uses.filter((r) => ['1', '2', '3', '4'].includes(String(Number(r.landuse)))).reduce((a, r) => a + Number(r.a || 0), 0);
      const top = uses.filter((r) => r.landuse).sort((a, b) => Number(b.a) - Number(a.a)).slice(0, 4);
      const ys = years.map((r) => [Number(r.yearbuilt), Number(r.n)]).sort((a, b) => a[0] - b[0]);
      const nb = ys.reduce((a, [, n]) => a + n, 0);
      let median = null;
      for (let acc = 0, i = 0; i < ys.length; i++) { acc += ys[i][1]; if (acc >= nb / 2) { median = ys[i][0]; break; } }
      const pre1940 = ys.filter(([y]) => y < 1940).reduce((a, [, n]) => a + n, 0);
      const rate = rateHtml(sh, {
        count: units, per: 100, what: 'homes',
        cityCount: cityTotal('pluto', async () => { const [c] = await soql('64uk-42ks', { $select: 'sum(unitsres) as u' }); return Number(c.u); }),
        note: ' <span class="hint small">(more homes per resident can mean smaller households or empty homes)</span>',
      });
      return {
        rate,
        html: lots
          ? `<strong>${nf.format(lots)}</strong> tax lots with <strong>${nf.format(units)}</strong> homes. Median building year: <strong>${median ?? '–'}</strong> (${pct(pre1940, nb)} built before 1940). <strong>${pct(resArea, area)}</strong> residential or mixed use by lot area. Largest uses: ${top.map((r) => `${pct(Number(r.a), area)} ${LU[Number(r.landuse)] || 'other'}`).join(', ')}. Main zoning: ${zones.filter((z) => z.zonedist1).map((z) => `${esc(z.zonedist1)} (${pct(Number(z.a), area)})`).join(', ')}.`
          : 'No tax lots in the shape.',
        source: `${cite('64uk-42ks', 'Primary Land Use Tax Lot Output (PLUTO)')} (NYC Planning)`,
      };
    },
    async hpd(sh) {
      const { counts, total } = await countAndPoints('wvxf-dwi5', {
        where: `violationstatus = 'Open' AND latitude IS NOT NULL AND within_polygon(make_point(latitude::number, longitude::number), '${sh.wkt}')`,
        groupBy: 'class',
        pointSelect: 'class,novdescription,housenumber,streetname,latitude,longitude',
        wantPoints: false,
      });
      const by = Object.fromEntries(counts);
      // Buildings with the most immediately hazardous (class C) violations.
      const worst = await soql('wvxf-dwi5', {
        $select: 'housenumber, streetname, count(*) as n',
        $where: `violationstatus = 'Open' AND class = 'C' AND latitude IS NOT NULL AND within_polygon(make_point(latitude::number, longitude::number), '${sh.wkt}')`,
        $group: 'housenumber, streetname', $order: 'n DESC', $limit: 3,
      });
      const rate = rateHtml(sh, {
        count: by.C || 0, per: 100, what: 'open class C (immediately hazardous) violations',
        cityCount: slowTotal('hpd_class_c'),
      });
      return {
        rate,
        html: `<strong>${nf.format(total)}</strong> open housing code violations: <strong>${nf.format(by.C || 0)}</strong> class C (immediately hazardous, such as no heat or lead paint), ${nf.format(by.B || 0)} class B (hazardous) and ${nf.format(by.A || 0)} class A (non-hazardous).${worst.length ? ` Most class C: ${worst.map((w) => `${esc(`${w.housenumber} ${w.streetname}`)} (${nf.format(Number(w.n))})`).join(', ')}.` : ''}`,
        source: `${cite('wvxf-dwi5', 'Housing Maintenance Code Violations')} (HPD)`,
      };
    },
    async affordable(sh) {
      const rows = await soql('hg8x-zxpr', {
        $select: 'project_name, house_number, street_name, reporting_construction_type, all_counted_units, extremely_low_income_units, very_low_income_units, building_completion_date, latitude, longitude',
        $where: `within_polygon(make_point(latitude, longitude), '${sh.wkt}')`, $limit: 20000,
      });
      const nc = rows.filter((r) => r.reporting_construction_type === 'New Construction'), pres = rows.filter((r) => r.reporting_construction_type !== 'New Construction');
      const units = sumOf(rows, 'all_counted_units'), low = sumOf(rows, 'extremely_low_income_units') + sumOf(rows, 'very_low_income_units');
      const rate = rateHtml(sh, {
        count: units, per: 100, what: 'affordable homes built or preserved since 2014',
        cityCount: cityTotal('affordable', async () => { const [c] = await soql('hg8x-zxpr', { $select: 'sum(all_counted_units) as u' }); return Number(c.u); }),
      });
      return {
        rate,
        pts: rows.length <= MAX_POINTS ? rows.filter((r) => r.latitude).map((r) => ({
          lat: Number(r.latitude), lon: Number(r.longitude), colour: r.reporting_construction_type === 'New Construction' ? '#37b24d' : '#94d82d',
          tip: `${r.house_number || ''} ${r.street_name || ''}: ${nf.format(Number(r.all_counted_units) || 0)} affordable homes (${(r.reporting_construction_type || '').toLowerCase()}${r.building_completion_date ? `, done ${r.building_completion_date.slice(0, 4)}` : ', in progress'})`,
        })) : null,
        html: rows.length
          ? `<strong>${nf.format(units)}</strong> affordable homes since 2014 in ${nf.format(rows.length)} buildings: ${nf.format(sumOf(nc, 'all_counted_units'))} newly built and ${nf.format(sumOf(pres, 'all_counted_units'))} preserved. ${pct(low, units)} are for extremely or very low income households. Dark green dots are new buildings.`
          : 'No affordable housing projects in the shape since 2014.',
        source: `${cite('hg8x-zxpr', 'Affordable Housing Production by Building')} (HPD)`,
      };
    },
    async permits(sh) {
      const geo = `within_polygon(make_point(latitude, longitude), '${sh.wkt}')`;
      const [work, nb] = await Promise.all([
        soql('rbx6-tga4', { $select: 'work_type, count(*) as n', $where: `issued_date > '${ago(365)}' AND filing_reason = 'Initial Permit' AND ${geo}`, $group: 'work_type', $order: 'n DESC', $limit: 50 }),
        soql('w9ak-ipjd', {
          $select: 'job_filing_number, house_no, street_name, proposed_no_of_stories, proposed_dwelling_units, first_permit_date, latitude, longitude',
          $where: `job_type = 'New Building' AND job_filing_number like '%-I1' AND first_permit_date > '${ago(730)}' AND within_polygon(make_point(latitude::number, longitude::number), '${sh.wkt}')`,
          $limit: 5000,
        }),
      ]);
      const total = sumOf(work, 'n');
      const homes = sumOf(nb, 'proposed_dwelling_units');
      const rate = rateHtml(sh, {
        count: homes, per: 100, what: 'new homes permitted in the last 2 years',
        cityCount: cityTotal('permits', async () => { const [c] = await soql('w9ak-ipjd', { $select: 'sum(proposed_dwelling_units::number) as u', $where: `job_type = 'New Building' AND job_filing_number like '%-I1' AND first_permit_date > '${ago(730)}'` }); return Number(c.u); }),
      });
      return {
        rate,
        pts: nb.filter((r) => r.latitude).map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), size: 4 + Math.min(8, Number(r.proposed_no_of_stories) || 0) / 1.5,
          tip: `New building, ${r.house_no} ${r.street_name}: ${r.proposed_no_of_stories || '?'} stories, ${nf.format(Number(r.proposed_dwelling_units) || 0)} homes (first permit ${(r.first_permit_date || '').slice(0, 10)})` })),
        html: `<strong>${nf.format(total)}</strong> construction permits issued in the last 12 months (${work.slice(0, 4).map((w) => `${nf.format(Number(w.n))} ${esc((w.work_type || 'other').toLowerCase())}`).join(', ')}). <strong>${nf.format(nb.length)}</strong> new buildings got their first permit in the last 2 years, with ${nf.format(homes)} homes planned; they are the dots.`,
        source: `${cite('rbx6-tga4', 'DOB NOW: Build – Approved Permits')} and ${cite('w9ak-ipjd', 'Job Application Filings')}`,
      };
    },
    async flood(sh) {
      const [fl, p] = await Promise.all([loadFlood(), sh.pop()]);
      const { counts, cellKm2 } = floodCounts(fl, sh.polys);
      const [, nuis, deep, tide] = counts.map((c) => c * cellKm2);
      const wet = nuis + deep + tide;
      const land = p.landKm2 || p.areaKm2;
      const [W, S, E, N] = fl.meta.bounds;
      let rate = '';
      try {
        const [people, census] = await Promise.all([sh.people(), loadCensus()]);
        if (people.pop >= 200) {
          const here = floodPeople(fl, census.pts, census.stride, people.blocks) / people.pop * 100;
          const city = await cityTotal('flood', async () => floodPeople(fl, census.pts, census.stride, null) / census.total * 100);
          rate = `<div class="nyc-rate"><strong>${here.toFixed(here < 10 ? 1 : 0)}%</strong> of residents live on blocks with flooding at or near their centre<span class="nyc-rate-city">city: ${city.toFixed(1)}% · ${vsCity(here, city)}</span></div>`;
        }
      } catch { /* the rest still shows */ }
      return {
        rate,
        overlay: () => L.imageOverlay('nyc/flood2050.png', [[S, W], [N, E]], { opacity: 0.8, interactive: false, className: 'nyc-flood' }),
        html: `<strong>${pct(wet, land)}</strong> of the land (${wet.toFixed(2)} km²) floods in a moderate storm (2.13 inches of rain an hour) with 2050 sea levels: ${nuis.toFixed(2)} km² of nuisance flooding (4 in to 1 ft, light blue), ${deep.toFixed(2)} km² deep and contiguous (over 1 ft, dark blue) and ${tide.toFixed(2)} km² from future high tides (purple).`,
        source: `${cite('9i7c-xyvv', 'NYC Stormwater Flood Maps')} (Mayor's Office of Climate and Environmental Justice)`,
      };
    },
    async air(sh) {
      if (!fetchers._air) {
        fetchers._air = (async () => {
          const [{ y }] = await soql('c3uy-2p5r', { $select: 'max(time_period) as y', $where: "measure = 'Annual mean' AND name = 'Fine particles (PM 2.5)'" });
          return soql('c3uy-2p5r', { $select: 'name, geo_type_name, geo_join_id, data_value, time_period', $where: `measure = 'Annual mean' AND geo_type_name in ('CD', 'Citywide') AND time_period = '${y}'`, $limit: 500 });
        })();
        fetchers._air.catch(() => { fetchers._air = null; });
      }
      const [rows, { pts, stride, cdOf }] = await Promise.all([fetchers._air, blockCds()]);
      const weights = new Map();
      let people = 0;
      for (let i = 0; i < pts.length; i += stride) {
        const cd = cdOf[i / stride];
        if (!cd || !sh.inside(pts[i], pts[i + 1])) continue;
        weights.set(cd, (weights.get(cd) || 0) + pts[i + 2]);
        people += pts[i + 2];
      }
      const year = rows[0] && rows[0].time_period;
      const line = (name, unit, label) => {
        const city = rows.find((r) => r.name === name && r.geo_type_name === 'Citywide');
        const byCd = new Map(rows.filter((r) => r.name === name && r.geo_type_name === 'CD').map((r) => [String(Number(r.geo_join_id)), Number(r.data_value)]));
        let sum = 0, w = 0;
        for (const [cd, n] of weights) if (byCd.has(cd)) { sum += byCd.get(cd) * n; w += n; }
        if (!w) return null;
        const v = sum / w, c = city ? Number(city.data_value) : null;
        return `${label} <strong>${v.toFixed(1)}</strong> ${unit}${c ? ` (city ${c.toFixed(1)}, ${v > c ? `${Math.round((100 * (v - c)) / c)}% worse` : v < c ? `${Math.round((100 * (c - v)) / c)}% better` : 'the same'})` : ''}`;
      };
      const parts = [line('Fine particles (PM 2.5)', 'µg/m³', 'fine particles (PM2.5)'), line('Nitrogen dioxide (NO2)', 'ppb', 'nitrogen dioxide')].filter(Boolean);
      return {
        html: parts.length
          ? `Average ${year} air: ${parts.join('; ')}. Community district averages, weighted by where the ${nf.format(people)} residents counted in 2020 live.`
          : 'No air survey data for this shape (it needs to include homes in the five boroughs).',
        source: `${cite('c3uy-2p5r', 'Air Quality and Health Impacts')} (NYC Community Air Survey); weights: 2020 Census blocks`,
      };
    },
    async restaurants(sh) {
      // The latest grade of every restaurant graded in the last 3 years.
      const rows = await soql('43nn-pn8j', {
        $select: 'camis, dba, grade, cuisine_description, max(grade_date) as d, max(latitude) as lat, max(longitude) as lon',
        $where: `grade in ('A', 'B', 'C') AND grade_date > '${ago(3 * 365)}' AND within_polygon(location, '${sh.wkt}')`,
        $group: 'camis, dba, grade, cuisine_description', $limit: 50000,
      });
      const latest = new Map();
      for (const r of rows) { const o = latest.get(r.camis); if (!o || r.d > o.d) latest.set(r.camis, r); }
      const all = [...latest.values()];
      const g = { A: 0, B: 0, C: 0 };
      for (const r of all) g[r.grade]++;
      const colours = { A: '#2f9e44', B: '#f59f00', C: '#e03131' };
      const shown = all.filter((r) => r.lat && Number(r.lat) !== 0);
      const rate = rateHtml(sh, {
        count: all.length, per: 100, what: 'restaurants',
        cityCount: cityTotal('restaurants', async () => { const [c] = await soql('43nn-pn8j', { $select: 'count(distinct camis) as n', $where: `grade in ('A', 'B', 'C') AND grade_date > '${ago(3 * 365)}'` }); return Number(c.n); }),
        note: ' <span class="hint small">(places many people visit rank high)</span>',
      });
      return {
        rate,
        pts: shown.length <= MAX_POINTS ? shown.map((r) => ({ lat: Number(r.lat), lon: Number(r.lon), colour: colours[r.grade], tip: `${r.dba} (${(r.cuisine_description || '').trim()}): ${r.grade}, graded ${r.d.slice(0, 10)}` })) : null,
        html: all.length
          ? `<strong>${nf.format(all.length)}</strong> graded restaurants: <strong>${pct(g.A, all.length)}</strong> A (${nf.format(g.A)}), ${pct(g.B, all.length)} B (${nf.format(g.B)}) and ${pct(g.C, all.length)} C (${nf.format(g.C)}). Hover a dot to check a favourite spot.${shown.length > MAX_POINTS ? ' <span class="hint small">Make the shape smaller to see them as dots.</span>' : ''}`
          : 'No graded restaurants in the shape.',
        source: cite('43nn-pn8j', 'DOHMH New York City Restaurant Inspection Results'),
      };
    },
    async wifi(sh) {
      const [hot, links] = await Promise.all([
        // The 2019 hotspot list includes the LinkNYC kiosks of that time; those
        // come from the live kiosk list instead.
        soql('yjub-udmw', { $select: 'name, provider, type, latitude, longitude', $where: `provider not like 'LinkNYC%' AND within_polygon(location_lat_long, '${sh.wkt}')`, $limit: 10000 }),
        soql('s4kf-3yrf', { $select: 'street_address, link_installation_status, latitude, longitude', $where: `within_polygon(location, '${sh.wkt}')`, $limit: 10000 }),
      ]);
      const live = links.filter((k) => /live/i.test(k.link_installation_status || ''));
      const free = hot.filter((h) => /^free$/i.test(h.type || ''));
      const rate = rateHtml(sh, {
        count: live.length, per: 100, what: 'LinkNYC kiosks',
        cityCount: cityTotal('wifi', async () => { const [c] = await soql('s4kf-3yrf', { $select: 'count(*) as n', $where: "link_installation_status = 'Live'" }); return Number(c.n); }),
      });
      return {
        rate,
        pts: [
          ...hot.filter((h) => h.latitude).map((h) => ({ lat: Number(h.latitude), lon: Number(h.longitude), colour: '#7048e8', tip: `${h.name || 'Wi-Fi hotspot'} (${h.provider || ''}, ${(h.type || '').toLowerCase()})` })),
          ...live.filter((k) => k.latitude).map((k) => ({ lat: Number(k.latitude), lon: Number(k.longitude), colour: '#f76707', tip: `LinkNYC kiosk, ${k.street_address || ''}` })),
        ],
        html: `<strong>${nf.format(live.length)}</strong> working LinkNYC kiosks (free Wi-Fi, calls and charging; orange) and <strong>${nf.format(hot.length)}</strong> other public Wi-Fi hotspots, ${nf.format(free.length)} of them fully free (the rest are free for a while), from parks, libraries, subway stations and business districts (purple; that list was last updated in 2019).`,
        source: `${cite('s4kf-3yrf', 'LinkNYC Kiosk Locations')} and ${cite('yjub-udmw', 'NYC Wi-Fi Hotspot Locations')}`,
      };
    },
    async rodents(sh) {
      const where = `inspection_date > '${ago(365)}' AND within_polygon(location, '${sh.wkt}')`;
      const rows = await soql('p937-wjvj', { $select: 'inspection_type, result, count(*) as n', $where: where, $group: 'inspection_type, result', $limit: 200 });
      const total = sumOf(rows, 'n');
      const init = rows.filter((r) => r.inspection_type === 'Initial');
      const initTotal = sumOf(init, 'n'), initRats = sumOf(init.filter((r) => /Rat Activity/.test(r.result || '')), 'n');
      const rats = sumOf(rows.filter((r) => /Rat Activity/.test(r.result || '')), 'n');
      let pts = null;
      if (sh.r <= 2000) {
        const p = await soql('p937-wjvj', { $select: 'house_number, street_name, inspection_date, result, latitude, longitude', $where: `${where} AND result like '%Rat Activity%'`, $limit: MAX_POINTS + 1 });
        if (p.length <= MAX_POINTS) pts = p.filter((r) => r.latitude && Number(r.latitude) !== 0).map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), tip: `${r.house_number || ''} ${r.street_name || ''}: rats found ${r.inspection_date.slice(0, 10)}` }));
      }
      const rate = rateHtml(sh, {
        count: rats, per: 100, what: 'inspections finding rats a year',
        cityCount: slowTotal('rodent_rats'),
      });
      return {
        rate,
        pts,
        html: `<strong>${nf.format(total)}</strong> rodent inspections in the last 12 months; <strong>${nf.format(rats)}</strong> found active rat signs. ${pct(initRats, initTotal)} of first-time inspections (${nf.format(initTotal)}) failed for rats.${pts ? ' Dots are where rats were found.' : rats ? ' <span class="hint small">Make the shape smaller to see where rats were found.</span>' : ''}`,
        source: `${cite('p937-wjvj', 'Rodent Inspection')} (DOHMH)`,
      };
    },
    async c311(sh) {
      const days = sh.r > 4000 ? 7 : sh.r > 1200 ? 14 : 30;
      const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 19);
      const { counts, total, points, grid } = await countAndPoints('erm2-nwe9', {
        where: `created_date > '${since}' AND within_polygon(location, '${sh.wkt}')`,
        groupBy: 'complaint_type',
        pointSelect: 'complaint_type,descriptor,created_date,latitude,longitude',
        wantPoints: sh.r <= 2500,
        gridCol: 'location', sh,
      });
      const pts = points ? points.filter((r) => r.latitude).map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), tip: `${r.complaint_type}${r.descriptor ? `: ${r.descriptor}` : ''} (${r.created_date.slice(0, 10)})` })) : gridDots(grid, 'complaints');
      const rate = rateHtml(sh, {
        count: total, per: 100, what: `311 complaints in ${days} days`,
        cityCount: cityTotal(`311 ${since.slice(0, 13)}`, async () => { const [c] = await soql('erm2-nwe9', { $select: 'count(*) as n', $where: `created_date > '${since}'` }); return Number(c.n); }),
      });
      return {
        rate,
        pts,
        html: `<strong>${nf.format(total)}</strong> 311 complaints in the last ${days} days. Most common: ${counts.slice(0, 5).map(([k, v]) => `${esc(k)} (${nf.format(v)})`).join(', ') || 'none'}.${pointsNote(total, points, grid)}`,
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
      const rows = (await fetchers._schools).filter((r) => r.latitude && sh.inside(Number(r.longitude), Number(r.latitude)));
      const kind = (r) => (r.facsubgrp === 'CHARTER K-12 SCHOOLS' ? 'charter' : (r.factype || 'school').replace(/ - PUBLIC$/, '').toLowerCase());
      const top = topCounts(rows.map((r) => ({ k: kind(r) })), 'k', 5);
      const rate = rateHtml(sh, {
        count: rows.length, per: 100, what: 'schools', basis: 'kids',
        cityCount: fetchers._schools.then((all) => all.filter((r) => r.latitude).length),
        note: ' <span class="hint small">(under 18, 2020 Census)</span>',
      });
      return {
        rate,
        pts: rows.map((r) => ({ lat: Number(r.latitude), lon: Number(r.longitude), tip: `${r.facname} (${kind(r)})` })),
        html: `<strong>${nf.format(rows.length)}</strong> public and charter schools: ${top.map(([k, v]) => `${nf.format(v)} ${esc(k)}`).join(', ') || 'none'}.`,
        source: `${cite('ji82-xba5', 'Facilities Database')} (NYC Planning, from the DOE's school list)`,
      };
    },
    async parks(sh) {
      const gj = await soql('enfh-gkve', { $select: 'signname,typecategory,acres,multipolygon', $where: `intersects(multipolygon, '${sh.wkt}')`, $limit: 3000 }, 'geojson');
      const acres = gj.features.reduce((a, f) => a + (Number(f.properties.acres) || 0), 0);
      const big = gj.features.slice().sort((a, b) => (Number(b.properties.acres) || 0) - (Number(a.properties.acres) || 0)).slice(0, 3);
      // Park acres inside the shape, by sampling a 150 x 150 grid.
      const parks = gj.features.filter((f) => f.geometry).map((f) => {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        let w = Infinity, e = -Infinity, so = Infinity, n = -Infinity;
        for (const rings of polys) for (const [x, y] of rings[0]) { w = Math.min(w, x); e = Math.max(e, x); so = Math.min(so, y); n = Math.max(n, y); }
        return { polys, w, e, s: so, n };
      });
      const G = 150, gx = (sh.e - sh.w) / G, gy = (sh.n - sh.s) / G;
      let hits = 0;
      for (let i = 0; i < G; i++) {
        for (let j = 0; j < G; j++) {
          const x = sh.w + (i + 0.5) * gx, y = sh.s + (j + 0.5) * gy;
          if (!sh.inside(x, y)) continue;
          if (parks.some((q) => x >= q.w && x <= q.e && y >= q.s && y <= q.n && inPolys(x, y, q.polys))) hits++;
        }
      }
      const inAcres = (hits * gx * 111320 * Math.cos((sh.lat * Math.PI) / 180) * gy * 110574) / 4046.86;
      const rate = rateHtml(sh, {
        count: inAcres, per: 100, what: 'acres of parkland',
        cityCount: cityTotal('parks', async () => { const [c] = await soql('enfh-gkve', { $select: 'sum(acres) as a' }); return Number(c.a); }),
        note: ` <span class="hint small">(${nf.format(Math.round(inAcres))} acres inside the shape)</span>`,
      });
      return {
        rate,
        geojson: gj,
        html: `<strong>${nf.format(gj.features.length)}</strong> parks and park properties touch the shape, ${nf.format(acres)} acres in all (whole parks, including any part outside). Largest: ${big.map((f) => esc(f.properties.signname)).join(', ') || 'none'}.`,
        source: cite('enfh-gkve', 'Parks Properties'),
      };
    },
    async trees(sh) {
      // NYC Parks' live tree inventory (updated weekly), living trees only.
      const common = (g) => (g && g.includes(' - ') ? g.split(' - ').slice(1).join(' - ') : g || 'Unknown');
      const { counts, total, points, grid } = await countAndPoints('hn5i-inap', {
        where: `tpstructure = 'Full' AND tpcondition != 'Dead' AND within_polygon(location, '${sh.wkt}')`,
        groupBy: 'genusspecies',
        pointSelect: 'genusspecies,tpcondition,dbh,location',
        wantPoints: sh.r <= 2200, maxPoints: 15000,
        gridCol: 'location', sh,
      });
      const pts = !points ? gridDots(grid, 'trees') : points.filter((r) => r.location).map((r) => ({
        lon: r.location.coordinates[0], lat: r.location.coordinates[1],
        tip: `${common(r.genusspecies)}${r.tpcondition ? ` (${r.tpcondition.toLowerCase()})` : ''}${r.dbh ? `, ${r.dbh} in across` : ''}`,
      }));
      const rate = rateHtml(sh, {
        count: total, per: 100, what: 'trees',
        cityCount: cityTotal('trees', async () => { const [c] = await soql('hn5i-inap', { $select: 'count(*) as n', $where: "tpstructure = 'Full' AND tpcondition != 'Dead'" }); return Number(c.n); }),
      });
      return {
        rate,
        pts,
        html: `<strong>${nf.format(total)}</strong> living street and park trees. Most common: ${counts.slice(0, 5).map(([k, v]) => `${esc(common(k))} (${nf.format(v)})`).join(', ') || 'none'}.${pointsNote(total, points, grid)}`,
        source: cite('hn5i-inap', 'Forestry Tree Points'),
      };
    },
  };

  function render() {
    const out = $('nyc-out');
    const act = active();
    const sh = shapeInfo();
    const key = sh && sh.wkt;
    const line = (l, cls = '') => {
      const r = results[l.id];
      const body = !r ? 'Loading…' : r.error ? esc(r.error) : `${r.html} <span class="hint small">Source: ${r.publisher || 'NYC Open Data'}, ${r.source}.</span>`;
      return `${r && !r.error && r.rate && !cls ? r.rate : ''}<p class="nyc-line ${cls}"><span class="dir-dot" style="background:${l.colour}"></span> ${body}</p>`;
    };
    const earlier = recent.map((id) => LAYERS.find((l) => l.id === id))
      .filter((l) => l && !act.includes(l) && results[l.id] && !results[l.id].error && results[l.id].key === key);
    out.innerHTML = act.map((l) => line(l)).join('')
      + (earlier.length ? `<div class="nyc-earlier"><div class="nyc-group">Earlier answers for this shape</div>${earlier.map((l) => line(l, 'nyc-old')).join('')}</div>` : '');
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
    if (r.overlay) r.overlay().addTo(g);
    const radius = r.pts && r.pts.length > 2000 ? 2.5 : 3.5;
    hoverPts = [];
    for (const p of r.pts || []) {
      const rad = p.size || radius;
      const latlng = L.latLng(p.lat, p.lon);
      L.circleMarker(latlng, { renderer, radius: rad, stroke: rad > 2, color: '#fff', weight: 0.8, fillColor: p.colour || l.colour, fillOpacity: 0.9, interactive: false }).addTo(g);
      hoverPts.push({ latlng, rad, html: `<span class="dir-dot" style="background:${p.colour || l.colour}"></span> ${esc(p.tip)}` });
    }
  }

  async function refreshData() {
    const t = ++dataToken;
    const sh = shapeInfo();
    for (const l of LAYERS) if (!active().includes(l)) { groups[l.id].clearLayers(); map.removeLayer(groups[l.id]); }
    if (!active().length || active().some((l) => !results[l.id])) { hoverPts = []; if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip); }
    if (!on) return;
    if (!sh) { $('nyc-out').innerHTML = active().length ? '<p class="hint small">Draw a circle or shape first.</p>' : ''; return; }
    if (sh.r > 15000) { $('nyc-out').innerHTML = active().length ? '<p class="hint small">Make the circle or shape smaller (up to about 15 km across from its centre) to load NYC Open Data.</p>' : ''; return; }
    // Keep what is already loaded for this same shape; fetch the rest.
    const todo = active().filter((l) => !results[l.id] || results[l.id].key !== sh.wkt || results[l.id].error || l.id === 'citibike'); // Citi Bike is live
    for (const l of todo) delete results[l.id];
    for (const l of active()) if (!todo.includes(l)) { groups[l.id].addTo(map); draw(l); }
    render();
    await Promise.all(todo.map(async (l) => {
      try {
        const r = await fetchers[l.id](sh);
        if (t !== dataToken) return;
        r.key = sh.wkt;
        results[l.id] = r;
        // The headline rate can wait on a citywide count; show the rest first.
        if (r.rate && typeof r.rate.then === 'function') {
          const p = r.rate;
          r.rate = '';
          p.then((h) => { r.rate = h; if (results[l.id] === r) render(); });
        }
      } catch (err) {
        if (t !== dataToken) return;
        results[l.id] = { error: `Could not load: ${err.message}.` };
      }
      groups[l.id].addTo(map);
      draw(l);
      render();
    }));
  }
  let lastLayer = null;
  for (const box of section.querySelectorAll('input[name="nyc-layer"]')) {
    box.addEventListener('change', () => {
      if (lastLayer) recent = [lastLayer, ...recent.filter((id) => id !== lastLayer)].slice(0, RECENT);
      lastLayer = box.value || null;
      recent = recent.filter((id) => id !== lastLayer);
      refreshData();
    });
  }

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
      if (area) return;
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
      showLimits();
      if ($('nyc-boundary').value) showBoundary($('nyc-boundary').value);
      refreshData();
      refreshCompare();
    },
    exit() {
      on = false;
      dataToken++;
      if (area) setArea(null);
      if (limitsLayer) { map.removeLayer(limitsLayer); limitsLayer = null; }
      if (boundaryLayer) { map.removeLayer(boundaryLayer); boundaryLayer = null; }
      for (const g of Object.values(groups)) { g.clearLayers(); map.removeLayer(g); }
      hoverPts = [];
      if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip);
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
