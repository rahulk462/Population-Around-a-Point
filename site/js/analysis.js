// Analysis maths, kept free of the DOM so it can be tested in Node.
//
// "cells" is the object Estimator.cells() returns: parallel arrays of cell
// centre lat/lon, population and land area (km^2), already weighted by how
// much of each cell lies inside the shape.

const R = 6371.0088;
const D2R = Math.PI / 180;

export function distanceKm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Least-squares fit of log P = D log r + c over points with P > 0.
export function fitPowerLaw(radii, pops) {
  const xs = [], ys = [];
  radii.forEach((r, i) => { if (pops[i] > 0 && r > 0) { xs.push(Math.log(r)); ys.push(Math.log(pops[i])); } });
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  if (sxx === 0) return null;
  const D = sxy / sxx;
  const r2 = syy > 0 ? (sxy * sxy) / (sxx * syy) : 1;
  return { D, c: my - D * mx, r2, n };
}

// Radii spaced evenly on a log scale.
export function logRadii(minKm, maxKm, n = 14) {
  if (maxKm <= minKm) return [maxKm];
  const out = [];
  for (let i = 0; i < n; i++) out.push(minKm * Math.pow(maxKm / minKm, i / (n - 1)));
  return out;
}

// Population-weighted mean position, averaged on the sphere.
export function weightedCentre(cells) {
  let x = 0, y = 0, z = 0, w = 0;
  for (let i = 0; i < cells.pop.length; i++) {
    const p = cells.pop[i];
    if (!(p > 0)) continue;
    const la = cells.lat[i] * D2R, lo = cells.lon[i] * D2R;
    x += p * Math.cos(la) * Math.cos(lo);
    y += p * Math.cos(la) * Math.sin(lo);
    z += p * Math.sin(la);
    w += p;
  }
  if (w === 0) return null;
  return { lat: Math.atan2(z, Math.hypot(x, y)) / D2R, lon: Math.atan2(y, x) / D2R, total: w };
}

// Radius around (lat, lon) that holds `share` of the people, from a fine
// histogram of distances (accurate to 0.1% of the farthest distance).
export function radiusHolding(cells, lat, lon, share = 0.5) {
  const n = cells.pop.length;
  const d = new Float64Array(n);
  let total = 0, maxD = 0;
  const kx = Math.cos(lat * D2R) * 111.195, ky = 111.195;
  for (let i = 0; i < n; i++) {
    const p = cells.pop[i];
    if (!(p > 0)) continue;
    // Equirectangular distance: plenty accurate at city scale, and fast.
    let dl = cells.lon[i] - lon;
    if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
    const dist = Math.hypot(dl * kx, (cells.lat[i] - lat) * ky);
    d[i] = dist;
    total += p;
    if (dist > maxD) maxD = dist;
  }
  if (total === 0) return null;
  const bins = 1000, hist = new Float64Array(bins + 1);
  for (let i = 0; i < n; i++) {
    const p = cells.pop[i];
    if (p > 0) hist[Math.min(bins, Math.floor((d[i] / (maxD || 1)) * bins))] += p;
  }
  let acc = 0;
  for (let b = 0; b <= bins; b++) {
    acc += hist[b];
    if (acc >= share * total) return ((b + 1) / bins) * maxD;
  }
  return maxD;
}

// Approximately the smallest circle holding half the people: tries the
// weighted centre, the densest cells and a grid around the centre, then
// refines around the best.
export function smallestHalfCircle(cells, share = 0.5) {
  const centre = weightedCentre(cells);
  if (!centre) return null;
  const candidates = [[centre.lat, centre.lon]];
  const order = [...cells.pop.keys()].sort((a, b) => cells.pop[b] / (cells.area[b] || 1) - cells.pop[a] / (cells.area[a] || 1));
  for (const i of order.slice(0, 25)) candidates.push([cells.lat[i], cells.lon[i]]);
  let best = null;
  const tryAt = (la, lo) => {
    const r = radiusHolding(cells, la, lo, share);
    if (r != null && (!best || r < best.radiusKm)) best = { lat: la, lon: lo, radiusKm: r };
  };
  for (const [la, lo] of candidates) tryAt(la, lo);
  // Local refinement: shrink a search grid around the best centre.
  let step = best.radiusKm / 2;
  for (let round = 0; round < 4; round++) {
    const { lat, lon } = best;
    const dLat = step / 111.195, dLon = step / (111.195 * Math.max(Math.cos(lat * D2R), 0.01));
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) if (a || b) tryAt(lat + a * dLat / 2, lon + b * dLon / 2);
    step /= 2;
  }
  return { ...best, centre };
}

// Lorenz curve of population against land area, cells sorted from least to
// most dense, and the Gini coefficient (0 = everyone evenly spread, 1 = all
// in one place).
export function lorenz(cells) {
  const idx = [];
  let totP = 0, totA = 0;
  for (let i = 0; i < cells.pop.length; i++) {
    const a = cells.land[i] > 0 ? cells.land[i] : 0;
    if (a <= 0 && !(cells.pop[i] > 0)) continue;
    idx.push(i);
    totP += cells.pop[i] > 0 ? cells.pop[i] : 0;
    totA += a;
  }
  if (totP === 0 || totA === 0) return null;
  const dens = (i) => (cells.land[i] > 0 ? cells.pop[i] / cells.land[i] : Infinity);
  idx.sort((a, b) => dens(a) - dens(b));
  let x = 0, y = 0, area = 0;
  const pts = [[0, 0]];
  const every = Math.max(1, Math.floor(idx.length / 300));
  idx.forEach((i, k) => {
    const nx = x + Math.max(cells.land[i], 0) / totA, ny = y + Math.max(cells.pop[i], 0) / totP;
    area += (nx - x) * (ny + y);
    x = nx; y = ny;
    if (k % every === 0 || k === idx.length - 1) pts.push([x, y]);
  });
  // Share of people living on the densest 10% of the land.
  let top10 = 0, acc = 0;
  for (let k = idx.length - 1; k >= 0 && acc < 0.1 * totA; k--) {
    const i = idx[k];
    const a = Math.max(cells.land[i], 0);
    const take = Math.min(1, a > 0 ? (0.1 * totA - acc) / a : 1);
    top10 += take * Math.max(cells.pop[i], 0);
    acc += a * take;
  }
  return { gini: 1 - area, points: pts, top10Share: top10 / totP };
}

// Bucket points into a grid of `sizeKm` squares for quick nearby lookups.
export function pointGrid(points, sizeKm) {
  const dLat = sizeKm / 111.195;
  const grid = new Map();
  for (const p of points) {
    const lat = p[1], lon = p[0];
    const r = Math.floor(lat / dLat);
    const dLon = sizeKm / (111.195 * Math.max(Math.cos(lat * D2R), 0.01));
    // Column size depends on latitude; store by row with per-row column size.
    const c = Math.floor(lon / dLon);
    const key = `${r}:${c}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(p);
  }
  return { grid, dLat, sizeKm };
}

function nearestWithin(g, lat, lon, limitKm) {
  const r = Math.floor(lat / g.dLat);
  let best = Infinity;
  for (let dr = -1; dr <= 1; dr++) {
    const rowLat = (r + dr + 0.5) * g.dLat;
    const dLon = g.sizeKm / (111.195 * Math.max(Math.cos(rowLat * D2R), 0.01));
    // Points in this row were bucketed with their own latitude's column size,
    // so check a slightly wider span of columns.
    const c = Math.floor(lon / dLon);
    for (let dc = -2; dc <= 2; dc++) {
      const list = g.grid.get(`${r + dr}:${c + dc}`);
      if (!list) continue;
      for (const p of list) {
        const d = distanceKm(lat, lon, p[1], p[0]);
        if (d < best) best = d;
      }
    }
  }
  return best <= limitKm ? best : Infinity;
}

// People within `walkKm` of any station.
export function catchment(cells, stations, walkKm) {
  const g = pointGrid(stations, walkKm);
  let inside = 0, total = 0, land = 0, landIn = 0;
  for (let i = 0; i < cells.pop.length; i++) {
    const p = cells.pop[i] > 0 ? cells.pop[i] : 0;
    total += p;
    land += cells.land[i] > 0 ? cells.land[i] : 0;
    if (nearestWithin(g, cells.lat[i], cells.lon[i], walkKm) <= walkKm) {
      inside += p;
      landIn += cells.land[i] > 0 ? cells.land[i] : 0;
    }
  }
  return { inside, total, share: total ? inside / total : 0, landIn, land };
}

// People farther than `limitKm` from every facility.
export function facilityGaps(cells, facilities, limitKm) {
  const g = pointGrid(facilities, limitKm);
  let far = 0, total = 0;
  for (let i = 0; i < cells.pop.length; i++) {
    const p = cells.pop[i] > 0 ? cells.pop[i] : 0;
    total += p;
    if (p > 0 && nearestWithin(g, cells.lat[i], cells.lon[i], limitKm) > limitKm) far += p;
  }
  return { far, total, share: total ? far / total : 0 };
}

// Even-odd test against a list of rings ([[lon, lat], ...]), so holes work.
export function inRings(lon, lat, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// People in `cells` whose cell centre falls inside any of `polygons`
// (each a list of rings: outer ring first, then holes).
export function zoneShare(cells, polygons) {
  const boxes = polygons.map((rings) => {
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
    return { w, e, s, n };
  });
  let inside = 0, total = 0;
  for (let i = 0; i < cells.pop.length; i++) {
    const p = cells.pop[i] > 0 ? cells.pop[i] : 0;
    total += p;
    if (!p) continue;
    const lat = cells.lat[i];
    hit: for (let k = 0; k < polygons.length; k++) {
      const b = boxes[k];
      if (lat < b.s || lat > b.n) continue;
      // Try the cell on each copy of the world, for zones drawn across 180°.
      for (const lon of [cells.lon[i], cells.lon[i] + 360, cells.lon[i] - 360]) {
        if (lon >= b.w && lon <= b.e && inRings(lon, lat, polygons[k])) { inside += p; break hit; }
      }
    }
  }
  return { inside, total, share: total ? inside / total : 0 };
}

// Polygons ([[ring, hole, ...], ...] in lon/lat) from GeoJSON of any shape:
// FeatureCollection, Feature, GeometryCollection, Polygon or MultiPolygon.
export function geojsonPolygons(gj) {
  const out = [];
  const visit = (g) => {
    if (!g) return;
    if (g.type === 'FeatureCollection') g.features.forEach((f) => visit(f));
    else if (g.type === 'Feature') visit(g.geometry);
    else if (g.type === 'GeometryCollection') g.geometries.forEach(visit);
    else if (g.type === 'Polygon') out.push(g.coordinates);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach((c) => out.push(c));
  };
  visit(gj);
  return out
    .map((rings) => rings.map((r) => r.map((p) => [Number(p[0]), Number(p[1])])).filter((r) => r.length >= 3))
    .filter((rings) => rings.length);
}
