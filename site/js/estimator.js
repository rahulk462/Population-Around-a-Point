// Population inside a circle or polygon, computed in the browser from static
// tiles (see popradius/build_site.py for the tile format).
import {
  circleContainsPole, circleVertexCount, coverageAccumulator, geodesicCircle, mapPolygon, ringAreaKm2,
} from './geometry.js';

export const LEVEL_LABEL = { '3ss': '100 m', '30ss': '1 km', '5m': '9 km', '30m': '55 km' };
const ORDER = ['3ss', '30ss', '5m', '30m'];
// Limits per estimate: cells processed and tiles downloaded.
const MAX_CELLS = 16e6;
const MAX_TILES = { '3ss': 160, '30ss': 160, '5m': 400, '30m': 400 };
const CACHE_TILES = 600;

export class Estimator {
  // extraFine: another folder with 100 m tiles (3ss/index.json and tiles in
  // the same layout) for regions the main folder lacks.
  constructor(baseUrl, fetchImpl = (u) => fetch(u), { extraFine = null } = {}) {
    this.base = baseUrl.replace(/\/$/, '');
    this.extraFine = extraFine ? extraFine.replace(/\/$/, '') : null;
    this.fetch = fetchImpl;
    this.cache = new Map(); // key -> Promise<Float32Array|null>
  }

  async init() {
    const meta = await (await this.fetch(`${this.base}/meta.json`)).json();
    this.meta = meta;
    this.T = meta.tile;
    this.scale = meta.scale;
    this.landScale = meta.land_scale || 250;
    this.levels = [];
    // The extra 100 m index is large, so fetch it alongside and merge it in
    // when it arrives rather than holding up the first estimate.
    const extraP = this.extraFine
      ? this.fetch(`${this.extraFine}/3ss/index.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      : Promise.resolve(null);
    for (const name of ORDER) {
      const m = meta.levels[name];
      if (!m) continue;
      const idx = await (await this.fetch(`${this.base}/${name}/index.json`)).json();
      if (name === '3ss' && !(idx.coverage && idx.coverage.length)) continue;
      this.levels.push({
        name, ...m,
        cellKm: m.dy * 111.195,
        tiles: new Set(idx.tiles),
        landTiles: idx.land ? new Set(idx.land) : null,
        landCoverage: new Set(idx.land_coverage || []),
        coverage: new Set(idx.coverage || []),
        ghsl: new Set(idx.ghsl || []),
      });
    }
    this.extraReady = extraP.then((extra) => this._mergeExtra(extra, meta));
    return this;
  }

  _mergeExtra(extra, meta) {
    if (!extra || !meta.levels['3ss']) return;
    let lv = this.levels.find((l) => l.name === '3ss');
    if (!lv) {
      const m = meta.levels['3ss'];
      lv = { name: '3ss', ...m, cellKm: m.dy * 111.195, tiles: new Set(), landTiles: new Set(), landCoverage: new Set(), coverage: new Set(), ghsl: new Set() };
      this.levels.unshift(lv);
    }
    // Tiles the main folder has win; the rest load from the extra folder.
    this.extraTiles = new Set(extra.tiles.filter((k) => !lv.tiles.has(k)));
    this.extraLand = new Set((extra.land || []).filter((k) => !(lv.landTiles && lv.landTiles.has(k))));
    if (!lv.landTiles) lv.landTiles = new Set();
    for (const k of this.extraTiles) lv.tiles.add(k);
    for (const k of this.extraLand) lv.landTiles.add(k);
    for (const k of extra.coverage || []) lv.coverage.add(k);
    for (const k of extra.land_coverage || []) lv.landCoverage.add(k);
    if (!lv.ghsl.size) for (const k of extra.ghsl || []) lv.ghsl.add(k);
  }

  // Regions (GHSL 10-degree tiles) where 100 m data is available, as
  // [[south, west], [north, east]] bounds for drawing on the map.
  fineCoverageBounds() {
    const lv = this.levels.find((l) => l.name === '3ss');
    if (!lv) return [];
    const deg = lv.ghsl_tile * lv.dx;
    return [...lv.coverage].map((k) => {
      const [r, c] = k.slice(1).split('_C').map(Number);
      const north = lv.top - (r - 1) * deg, west = lv.left + (c - 1) * deg;
      return [[north - deg, west], [north, west + deg]];
    });
  }

  window(lv, ring) {
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    const pix = new Array(ring.length);
    for (let k = 0; k < ring.length; k++) {
      const x = (ring[k][0] - lv.left) / lv.dx;
      const y = (lv.top - ring[k][1]) / lv.dy;
      pix[k] = [x, y];
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
    }
    const r0 = Math.floor(miny), r1 = Math.ceil(maxy);
    const c0 = Math.floor(minx), c1 = Math.ceil(maxx);
    const r0c = Math.max(r0, 0), r1c = Math.min(r1, lv.height);
    return { pix, r0, r1, c0, c1, r0c, r1c };
  }

  tilesFor(lv, w) {
    const T = this.T, W = lv.width360;
    const out = [];
    if (w.r1c <= w.r0c) return out;
    const nCols = Math.ceil(W / T);
    for (let tr = Math.floor(w.r0c / T); tr <= Math.floor((w.r1c - 1) / T); tr++) {
      for (let tcu = Math.floor(w.c0 / T); tcu <= Math.floor((w.c1 - 1) / T); tcu++) {
        const tc = ((tcu % nCols) + nCols) % nCols;
        out.push([tr, tc, tcu]);
      }
    }
    return out;
  }

  fineAvailable(lv, w) {
    // Every GHSL tile under the window must either not exist (open ocean) or
    // be one we built.
    const G = lv.ghsl_tile;
    for (let r = Math.floor(w.r0c / G); r <= Math.floor((w.r1c - 1) / G); r++) {
      for (let cu = Math.floor(w.c0 / G); cu <= Math.floor((w.c1 - 1) / G); cu++) {
        const c = ((cu % lv.ghsl_cols) + lv.ghsl_cols) % lv.ghsl_cols;
        const key = `R${r + 1}_C${c + 1}`;
        if (lv.ghsl.has(key) && !lv.coverage.has(key)) return false;
      }
    }
    return true;
  }

  pickLevel(ring, minLevel, maxCells = MAX_CELLS) {
    const notes = [];
    let start = minLevel ? this.levels.findIndex((l) => l.name === minLevel) : 0;
    if (start < 0) start = 0;
    for (const lv of this.levels.slice(start)) {
      const w = this.window(lv, ring);
      const cells = Math.max(w.r1c - w.r0c, 0) * (w.c1 - w.c0);
      if (cells > maxCells) continue;
      const tiles = this.tilesFor(lv, w).filter(([tr, tc]) => lv.tiles.has(`${tr}_${tc}`));
      if (tiles.length > MAX_TILES[lv.name]) continue;
      if (lv.name === '3ss' && !this.fineAvailable(lv, w)) {
        notes.push('100 m data is not loaded for this area, so the 1 km grid is used.');
        continue;
      }
      return { lv, w, notes };
    }
    throw new Error('This shape is too large to estimate.');
  }

  async tile(lv, tr, tc) {
    const key = `${lv.name}/${tr}/${tc}`;
    let p = this.cache.get(key);
    if (p) {
      this.cache.delete(key);
      this.cache.set(key, p); // LRU: move to the end
      return p;
    }
    p = this._loadTile(lv, tr, tc).catch((e) => { this.cache.delete(key); throw e; });
    this.cache.set(key, p);
    while (this.cache.size > CACHE_TILES) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  async landTile(lv, tr, tc) {
    const key = `${lv.name}/land/${tr}/${tc}`;
    let p = this.cache.get(key);
    if (p) { this.cache.delete(key); this.cache.set(key, p); return p; }
    p = (async () => {
      if (!lv.landTiles.has(`${tr}_${tc}`)) return null;
      const from = this.extraLand && lv.name === '3ss' && this.extraLand.has(`${tr}_${tc}`) ? this.extraFine : this.base;
      const res = await this.fetch(`${from}/${lv.name}/land/${tr}/${tc}.bin`);
      if (!res.ok) throw new Error(`could not load land tile ${lv.name}/${tr}/${tc} (${res.status})`);
      const stream = res.body.pipeThrough(new DecompressionStream('deflate'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    })().catch((e) => { this.cache.delete(key); throw e; });
    this.cache.set(key, p);
    while (this.cache.size > CACHE_TILES) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  hasLand(lv, w) {
    if (!lv.landTiles) return false;
    if (lv.name !== '3ss') return true;
    // 100 m land must exist for every GHSL tile the window touches.
    const G = lv.ghsl_tile;
    for (let r = Math.floor(w.r0c / G); r <= Math.floor((w.r1c - 1) / G); r++) {
      for (let cu = Math.floor(w.c0 / G); cu <= Math.floor((w.c1 - 1) / G); cu++) {
        const c = ((cu % lv.ghsl_cols) + lv.ghsl_cols) % lv.ghsl_cols;
        const key = `R${r + 1}_C${c + 1}`;
        if (lv.ghsl.has(key) && !lv.landCoverage.has(key)) return false;
      }
    }
    return true;
  }

  async _loadTile(lv, tr, tc) {
    if (!lv.tiles.has(`${tr}_${tc}`)) return null;
    const from = this.extraTiles && lv.name === '3ss' && this.extraTiles.has(`${tr}_${tc}`) ? this.extraFine : this.base;
    const res = await this.fetch(`${from}/${lv.name}/${tr}/${tc}.bin`);
    if (!res.ok) throw new Error(`could not load data tile ${lv.name}/${tr}/${tc} (${res.status})`);
    const stream = res.body.pipeThrough(new DecompressionStream('deflate'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const n = this.T * this.T;
    const out = new Float32Array(n);
    const s = 1 / this.scale;
    for (let i = 0; i < n; i++) {
      out[i] = (bytes[i] | (bytes[n + i] << 8) | (bytes[2 * n + i] << 16) | (bytes[3 * n + i] << 24)) >>> 0;
      out[i] *= s;
    }
    return out;
  }

  // Every populated or land cell inside a ring, for analysis: cell centres,
  // population and land area, each already weighted by how much of the cell
  // is inside.  Uses a grid coarse enough to stay under maxCells.
  async cells(ring, { maxCells = 2e6 } = {}) {
    const { lv, w } = this.pickLevel(ring, null, maxCells);
    const T = this.T, W = lv.width360, nCols = Math.ceil(W / T);
    const h = w.r1c - w.r0c, width = w.c1 - w.c0;
    const out = { level: lv.name, resolution: LEVEL_LABEL[lv.name], cellKm: lv.cellKm, dx: lv.dx, dy: lv.dy, lat: [], lon: [], pop: [], land: [], area: [] };
    if (h <= 0 || width <= 0) return out;
    const needed = this.tilesFor(lv, w);
    const withLand = this.hasLand(lv, w);
    const tiles = new Map(), lands = new Map();
    await Promise.all(needed.map(async ([tr, tc]) => {
      const [t, l] = await Promise.all([this.tile(lv, tr, tc), withLand ? this.landTile(lv, tr, tc) : null]);
      tiles.set(`${tr}_${tc}`, t);
      lands.set(`${tr}_${tc}`, l);
    }));
    const local = w.pix.map(([x, y]) => [x - w.c0, y - w.r0c]);
    const acc = coverageAccumulator(local, h, width);
    const w1 = width + 1, R = 6371.0088, dxr = lv.dx * Math.PI / 180, ls = 1 / this.landScale;
    for (let i = 0; i < h; i++) {
      const g = w.r0c + i;
      const latTop = lv.top - g * lv.dy, latBot = latTop - lv.dy;
      const cellArea = R * R * dxr * (Math.sin(Math.min(latTop, 90) * Math.PI / 180) - Math.sin(Math.max(latBot, -90) * Math.PI / 180));
      const tr = Math.floor(g / T), inRow = (g - tr * T) * T;
      let c = 0;
      for (let j = 0; j < width; j++) {
        c += acc[i * w1 + j];
        let f = c < 0 ? -c : c;
        if (f < 1e-9) continue;
        if (f > 1) f = 1;
        const gc = w.c0 + j, tcu = Math.floor(gc / T), tc = ((tcu % nCols) + nCols) % nCols;
        const t = tiles.get(`${tr}_${tc}`), l = lands.get(`${tr}_${tc}`);
        const idx = inRow + (gc - tcu * T);
        const pop = t ? t[idx] * f : 0;
        const land = withLand ? (l ? l[idx] * ls : 0) * cellArea * f : cellArea * f;
        if (pop <= 0 && land <= 0) continue;
        out.lat.push((latTop + latBot) / 2);
        out.lon.push(lv.left + (gc + 0.5) * lv.dx);
        out.pop.push(pop);
        out.land.push(land);
        out.area.push(cellArea * f);
      }
    }
    return out;
  }

  async estimateRing(ring, { minLevel } = {}) {
    const t0 = performance.now();
    const { lv, w, notes } = this.pickLevel(ring, minLevel);
    const T = this.T, W = lv.width360, nCols = Math.ceil(W / T);
    const h = w.r1c - w.r0c, width = w.c1 - w.c0;
    const result = { resolution: LEVEL_LABEL[lv.name], level: lv.name, cellKm: lv.cellKm, notes };
    if (h <= 0 || width <= 0) return { ...result, population: 0, areaKm2: ringAreaKm2(ring), landKm2: null, ms: 0, cells: 0 };

    // Download the tiles in parallel.
    const needed = this.tilesFor(lv, w);
    const tiles = new Map();
    const lands = new Map();
    const withLand = this.hasLand(lv, w);
    await Promise.all(needed.map(async ([tr, tc]) => {
      const [t, l] = await Promise.all([this.tile(lv, tr, tc), withLand ? this.landTile(lv, tr, tc) : null]);
      tiles.set(`${tr}_${tc}`, t);
      lands.set(`${tr}_${tc}`, l);
    }));
    const tFetched = performance.now();

    const local = w.pix.map(([x, y]) => [x - w.c0, y - w.r0c]);
    const acc = coverageAccumulator(local, h, width);
    const w1 = width + 1;
    const R = 6371.0088, dxr = lv.dx * Math.PI / 180;
    let pop = 0, area = 0, land = 0;
    const ls = 1 / this.landScale;
    for (let i = 0; i < h; i++) {
      const g = w.r0c + i;
      const latTop = (lv.top - g * lv.dy) * Math.PI / 180;
      const latBot = (lv.top - (g + 1) * lv.dy) * Math.PI / 180;
      const cellArea = R * R * dxr * (Math.sin(Math.min(latTop, Math.PI / 2)) - Math.sin(Math.max(latBot, -Math.PI / 2)));
      const tr = Math.floor(g / T), inRow = (g - tr * T) * T;
      let c = 0, rowCov = 0, rowPop = 0, rowLand = 0;
      let curTcu = null, cur = null, curLand = null;
      const base = i * w1;
      for (let j = 0; j < width; j++) {
        c += acc[base + j];
        if (c === 0) continue;
        let f = c < 0 ? -c : c;
        if (f < 1e-12) continue;
        if (f > 1) f = 1;
        rowCov += f;
        const gc = w.c0 + j;
        const tcu = Math.floor(gc / T);
        if (tcu !== curTcu) {
          curTcu = tcu;
          const tc = ((tcu % nCols) + nCols) % nCols;
          cur = tiles.get(`${tr}_${tc}`);
          curLand = lands.get(`${tr}_${tc}`);
        }
        const idx = inRow + (gc - tcu * T);
        if (cur) rowPop += f * cur[idx];
        if (curLand) rowLand += f * curLand[idx];
      }
      pop += rowPop;
      area += rowCov * cellArea;
      land += rowLand * ls * cellArea;
    }
    // Rows outside the data grid (near the poles) have area but no people.
    if (w.r0 < w.r0c || w.r1 > w.r1c) area = ringAreaKm2(ring);
    const t1 = performance.now();
    return {
      ...result,
      population: pop,
      areaKm2: area,
      landKm2: withLand ? land : null,
      cells: h * width,
      tilesLoaded: needed.length,
      ms: t1 - t0,
      msCompute: t1 - tFetched,
    };
  }

  async circle(lat, lon, radiusKm, opts = {}) {
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;
    const coarse = geodesicCircle(lat, lon, radiusKm, 256);
    const { lv } = this.pickLevel(coarse, opts.minLevel);
    const ring = geodesicCircle(lat, lon, radiusKm, circleVertexCount(radiusKm, lv.cellKm));
    const res = await this.estimateRing(ring, opts);
    if (circleContainsPole(lat, radiusKm)) res.notes.push('This circle contains a pole.');
    return res;
  }

  async polygon(latlngs, opts = {}) {
    return this.estimateRing(mapPolygon(latlngs), opts);
  }
}
