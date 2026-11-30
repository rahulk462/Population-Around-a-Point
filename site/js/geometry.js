// Shapes and exact fractional cell coverage.  Mirrors popradius/geometry.py.
//
// Rings are arrays of [lon, lat] in degrees with *unwrapped* longitudes
// (consecutive vertices never jump by more than 180 degrees).  The coverage
// rasteriser works in pixel space: x grows east in cells, y grows south, and
// cell (i, j) is the unit square [j, j+1) x [i, i+1).

export const EARTH_RADIUS_KM = 6371.0088;
const MERC_MAX_LAT = 85.05112878;
const D2R = Math.PI / 180;

export function circleVertexCount(radiusKm, cellKm) {
  const tol = Math.max(0.01 * cellKm, 1e-4);
  const n = Math.PI * Math.sqrt(Math.max(radiusKm, 1e-9) / (2 * tol));
  return Math.min(Math.max(Math.ceil(n), 64), 16384);
}

function poleOf(lat, delta) {
  if (delta > (90 - lat) * D2R) return 1;
  if (delta > (90 + lat) * D2R) return -1;
  return 0;
}

export function circleContainsPole(lat, radiusKm) {
  return poleOf(lat, radiusKm / EARTH_RADIUS_KM) !== 0;
}

// Ring of points at great-circle distance radiusKm from (lat, lon).
export function geodesicCircle(lat, lon, radiusKm, n = 720) {
  const delta = radiusKm / EARTH_RADIUS_KM;
  if (!(radiusKm > 0)) throw new Error('radius must be positive');
  if (delta >= Math.PI) throw new Error("radius is larger than half the Earth's circumference");
  const phi1 = lat * D2R;
  const lam1 = lon * D2R;
  const sp1 = Math.sin(phi1), cp1 = Math.cos(phi1);
  const sd = Math.sin(delta), cd = Math.cos(delta);
  const ring = [];
  let prev = null;
  let offset = 0;
  for (let k = 0; k < n; k++) {
    const th = (2 * Math.PI * k) / n;
    const sp2 = Math.min(1, Math.max(-1, sp1 * cd + cp1 * sd * Math.cos(th)));
    const phi2 = Math.asin(sp2);
    let lam2 = lam1 + Math.atan2(Math.sin(th) * sd * cp1, cd - sp1 * sp2);
    let lonDeg = lam2 / D2R + offset;
    if (prev !== null) {
      while (lonDeg - prev > 180) { lonDeg -= 360; offset -= 360; }
      while (lonDeg - prev < -180) { lonDeg += 360; offset += 360; }
    }
    prev = lonDeg;
    ring.push([lonDeg, phi2 / D2R]);
  }
  const pole = poleOf(lat, delta);
  if (pole) {
    // Longitudes sweep through 360 degrees; close along the pole's latitude.
    const plat = pole > 0 ? 90 : -90;
    const first = ring[0];
    const endLon = first[0] + 360 * Math.sign(ring[n - 1][0] - first[0]);
    ring.push([endLon, first[1]], [endLon, plat], [first[0], plat]);
  }
  return ring;
}

const mercY = (lat) => {
  const l = Math.min(MERC_MAX_LAT, Math.max(-MERC_MAX_LAT, lat));
  return Math.log(Math.tan(Math.PI / 4 + (l * D2R) / 2));
};
const mercLat = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / D2R;

// Vertices clicked on a web map ([lat, lng] pairs) -> dense [lon, lat] ring.
// Each segment follows the straight line the map draws (in Web Mercator), so
// the population is counted inside exactly the shape on screen.
export function mapPolygon(latlngs, maxStepDeg = 0.05) {
  let pts = latlngs.map(([a, b]) => [Number(a), Number(b)]);
  if (pts.length >= 2) {
    const f = pts[0], l = pts[pts.length - 1];
    if (f[0] === l[0] && f[1] === l[1]) pts = pts.slice(0, -1);
  }
  if (pts.length < 3) throw new Error('a polygon needs at least three points');
  if (pts.some(([a, b]) => !Number.isFinite(a) || !Number.isFinite(b))) throw new Error('bad coordinates');
  const lats = pts.map((p) => Math.min(MERC_MAX_LAT, Math.max(-MERC_MAX_LAT, p[0])));
  const lons = [pts[0][1]];
  for (let k = 1; k < pts.length; k++) {
    const d = ((((pts[k][1] - pts[k - 1][1]) + 180) % 360) + 360) % 360 - 180;
    lons.push(lons[k - 1] + d);
  }
  const back = ((((lons[0] - lons[lons.length - 1]) + 180) % 360) + 360) % 360 - 180;
  lons.push(lons[lons.length - 1] + back);
  lats.push(lats[0]);
  if (Math.abs(lons[lons.length - 1] - lons[0]) > 1e-6) throw new Error('polygon wraps all the way around the world');
  const ring = [];
  for (let k = 0; k < lons.length - 1; k++) {
    const span = Math.max(Math.abs(lons[k + 1] - lons[k]), Math.abs(lats[k + 1] - lats[k]));
    const steps = Math.min(Math.max(Math.ceil(span / maxStepDeg), 1), 2000);
    const y0 = mercY(lats[k]), y1 = mercY(lats[k + 1]);
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      ring.push([lons[k] + t * (lons[k + 1] - lons[k]), mercLat(y0 + t * (y1 - y0))]);
    }
  }
  return ring;
}

// Area of a [lon, lat] ring, edges straight in lon/lat.
export function ringAreaKm2(ring) {
  let s = 0;
  const n = ring.length;
  for (let k = 0; k < n; k++) {
    const l1 = ring[k][0] * D2R, p1 = ring[k][1] * D2R;
    const l2 = ring[(k + 1) % n][0] * D2R, p2 = ring[(k + 1) % n][1] * D2R;
    const dl = l2 - l1, dp = p2 - p1;
    s += Math.abs(dp) > 1e-12 ? (dl * (Math.cos(p1) - Math.cos(p2))) / dp : dl * Math.sin(p1);
  }
  return Math.abs(s) * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
}

// Great-circle length of a list of [lat, lng] points, in km.
export function pathLengthKm(latlngs, closed = false) {
  let s = 0;
  const n = latlngs.length;
  const m = closed ? n : n - 1;
  for (let k = 0; k < m; k++) {
    const [a1, b1] = latlngs[k], [a2, b2] = latlngs[(k + 1) % n];
    const p1 = a1 * D2R, p2 = a2 * D2R, dl = (b2 - b1) * D2R;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    s += 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return s;
}

// Signed-area accumulation for a polygon over a height x width window.
//
// Returns a Float64Array of height * (width + 1) values.  A running sum along
// each row gives, after taking the absolute value and capping at 1, the exact
// fraction of each cell covered by the polygon (the technique font
// rasterisers use).  Every edge is cut where it crosses a grid line, so each
// piece lies within one cell; the piece deposits the area between itself and
// the right-hand side of the row.
export function coverageAccumulator(ringXY, height, width) {
  const w1 = width + 1;
  const acc = new Float64Array(height * w1);
  const n = ringXY.length;
  const ts = [];
  for (let k = 0; k < n; k++) {
    const x0 = ringXY[k][0], y0 = ringXY[k][1];
    const x1 = ringXY[(k + 1) % n][0], y1 = ringXY[(k + 1) % n][1];
    const dx = x1 - x0, dy = y1 - y0;
    if (dy === 0) continue; // horizontal edges deposit nothing
    ts.length = 0;
    ts.push(0, 1);
    if (dx !== 0) {
      const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
      for (let g = Math.floor(lo) + 1; g < hi; g++) ts.push((g - x0) / dx);
    }
    {
      const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
      // Only rows inside the window matter.
      const gStart = Math.max(Math.floor(lo) + 1, 0);
      for (let g = gStart; g < hi && g <= height; g++) ts.push((g - y0) / dy);
    }
    ts.sort((a, b) => a - b);
    for (let q = 0; q + 1 < ts.length; q++) {
      const ta = ts[q], tb = ts[q + 1];
      if (tb <= ta) continue;
      const ya = y0 + ta * dy, yb = y0 + tb * dy;
      const row = Math.floor(0.5 * (ya + yb));
      if (row < 0 || row >= height) continue;
      const xm = x0 + 0.5 * (ta + tb) * dx;
      let col = Math.floor(xm);
      let frac = xm - col;
      if (col < 0) { col = 0; frac = 0; }
      if (col >= width) continue;
      const pdy = yb - ya;
      const base = row * w1 + col;
      acc[base] += pdy * (1 - frac);
      acc[base + 1] += pdy * frac;
    }
  }
  return acc;
}

// Dense coverage array (height * width), for tests.
export function coverage(ringXY, height, width) {
  const acc = coverageAccumulator(ringXY, height, width);
  const out = new Float64Array(height * width);
  for (let i = 0; i < height; i++) {
    let c = 0;
    for (let j = 0; j < width; j++) {
      c += acc[i * (width + 1) + j];
      const v = Math.min(Math.abs(c), 1);
      out[i * width + j] = v < 1e-12 ? 0 : v;
    }
  }
  return out;
}
