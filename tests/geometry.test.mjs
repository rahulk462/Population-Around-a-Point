import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../site/js/geometry.js';
import { Estimator } from '../site/js/estimator.js';

const near = (a, b, rel = 1e-6) => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const sum = (a) => a.reduce((x, y) => x + y, 0);

test('square with half-covered edge cells', () => {
  const c = g.coverage([[0.5, 0.5], [3.5, 0.5], [3.5, 3.5], [0.5, 3.5]], 5, 5);
  near(sum(c), 9);
  near(c[0], 0.25);
  near(c[6], 1);
});

test('circle area in pixel space', () => {
  const r = 10.3, ring = [];
  for (let k = 0; k < 20000; k++) { const t = (2 * Math.PI * k) / 20000; ring.push([20.2 + r * Math.cos(t), 20.7 + r * Math.sin(t)]); }
  near(sum(g.coverage(ring, 45, 45)), Math.PI * r * r, 1e-6);
  // Clipped to a window: rows and columns outside are ignored.
  const full = g.coverage(ring, 45, 45);
  const part = g.coverage(ring.map(([x, y]) => [x - 15, y - 15]), 20, 20);
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) near(part[i * 20 + j], full[(i + 15) * 45 + j + 15], 1e-9);
});

test('geodesic circle matches spherical cap, including around a pole', () => {
  for (const [lat, r] of [[0, 1], [51.5, 100], [80, 2000]]) {
    const cap = 2 * Math.PI * g.EARTH_RADIUS_KM ** 2 * (1 - Math.cos(r / g.EARTH_RADIUS_KM));
    near(g.ringAreaKm2(g.geodesicCircle(lat, 10, r, 4000)), cap, 1e-3);
  }
});

test('polygon across the antimeridian stays continuous', () => {
  const ring = g.mapPolygon([[10, 179], [10, -179], [-10, -179], [-10, 179]]);
  const lons = ring.map((p) => p[0]);
  near(Math.min(...lons), 179);
  near(Math.max(...lons), 181);
});

// A synthetic world: one 30ss-like level with uniform density 100 / km^2,
// served from in-memory tiles in the real tile format.
async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

test('estimator on a uniform world', async () => {
  const T = 240, dx = 0.5, H = 360, W = 720, scale = 16;
  const files = new Map();
  const tiles = [];
  for (let tr = 0; tr < H / T + 1; tr++) {
    for (let tc = 0; tc < W / T; tc++) {
      const n = T * T, planes = new Uint8Array(4 * n);
      let any = false;
      for (let i = 0; i < T; i++) {
        const row = tr * T + i;
        if (row >= H) continue;
        const top = (90 - row * dx) * Math.PI / 180, bot = (90 - (row + 1) * dx) * Math.PI / 180;
        const area = g.EARTH_RADIUS_KM ** 2 * dx * Math.PI / 180 * (Math.sin(top) - Math.sin(bot));
        const q = Math.round(100 * area * scale);
        for (let j = 0; j < T; j++) {
          const k = i * T + j;
          planes[k] = q & 255; planes[n + k] = (q >>> 8) & 255; planes[2 * n + k] = (q >>> 16) & 255; planes[3 * n + k] = (q >>> 24) & 255;
          any = true;
        }
      }
      if (!any) continue;
      files.set(`/d/30ss/${tr}/${tc}.bin`, await deflate(planes));
      tiles.push(`${tr}_${tc}`);
    }
  }
  files.set('/d/meta.json', JSON.stringify({ tile: T, scale, levels: { '30ss': { left: -180, top: 90, dx, dy: dx, height: H, width360: W } } }));
  files.set('/d/30ss/index.json', JSON.stringify({ tiles }));
  const fetchImpl = async (u) => (files.has(u) ? new Response(files.get(u)) : new Response(null, { status: 404 }));
  const e = await new Estimator('/d', fetchImpl).init();
  for (const [lat, lon, r] of [[0, 0, 30], [51.5, -0.1, 200], [-60, 179.9, 800]]) {
    const res = await e.circle(lat, lon, r);
    const cap = 2 * Math.PI * g.EARTH_RADIUS_KM ** 2 * (1 - Math.cos(r / g.EARTH_RADIUS_KM));
    near(res.areaKm2, cap, 2e-3);
    near(res.population, 100 * res.areaKm2, 2e-3);
  }
  const p = await e.polygon([[10, 179], [10, -179], [-10, -179], [-10, 179]]);
  near(p.population, 100 * p.areaKm2, 1e-3);
});
