import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as a from '../site/js/analysis.js';

const near = (x, y, tol) => assert.ok(Math.abs(x - y) <= tol, `${x} vs ${y}`);

// A grid of 1 km cells around (0, 0) with population from a function of distance.
function grid(popAt, half = 30) {
  const c = { lat: [], lon: [], pop: [], land: [], area: [] };
  const d = 1 / 111.195;
  for (let i = -half; i <= half; i++) for (let j = -half; j <= half; j++) {
    c.lat.push(i * d); c.lon.push(j * d); c.pop.push(popAt(Math.hypot(i, j), i, j)); c.land.push(1); c.area.push(1);
  }
  return c;
}

test('power law fit recovers the exponent', () => {
  const radii = a.logRadii(0.1, 100, 10);
  const fit = a.fitPowerLaw(radii, radii.map((r) => 3 * r ** 1.7));
  near(fit.D, 1.7, 1e-9);
  near(fit.r2, 1, 1e-9);
  assert.equal(a.fitPowerLaw([1], [1]), null);
});

test('weighted centre and half circle on a symmetric city', () => {
  const c = grid((r) => Math.exp(-r / 5) * 1000);
  const w = a.weightedCentre(c);
  near(w.lat, 0, 1e-9); near(w.lon, 0, 1e-9);
  const half = a.smallestHalfCircle(c);
  near(half.lat, 0, 0.02); near(half.lon, 0, 0.02);
  // For exp(-r/5) in 2D, half the mass is within about 8.4 km.
  near(half.radiusKm, 8.4, 0.8);
});

test('Gini is 0 for even spread and high for one dense cell', () => {
  assert.ok(a.lorenz(grid(() => 10)).gini < 1e-9);
  const one = a.lorenz(grid((r) => (r === 0 ? 1e6 : 0)));
  assert.ok(one.gini > 0.99);
  near(one.top10Share, 1, 1e-9);
});

test('catchment and facility gaps', () => {
  const c = grid(() => 1, 10);
  const res = a.catchment(c, [[0, 0, 'Central', 'station']], 3.01);
  // Cells within 3 km of the centre: 29 lattice points.
  near(res.inside, 29, 1e-9);
  const gaps = a.facilityGaps(c, [[0, 0]], 3.01);
  near(gaps.far, c.pop.length - 29, 1e-9);
  near(a.facilityGaps(c, [], 1).share, 1, 1e-9);
});

test('zones with holes, and GeoJSON parsing', () => {
  const c = grid(() => 1, 10);
  const d = 1 / 111.195;
  const sq = (k) => [[-k * d, -k * d], [k * d, -k * d], [k * d, k * d], [-k * d, k * d]];
  const gj = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [sq(5.5), sq(2.5)] } }] };
  const polys = a.geojsonPolygons(gj);
  assert.equal(polys.length, 1);
  near(a.zoneShare(c, polys).inside, 11 * 11 - 5 * 5, 1e-9);
});
