// Jobs for NYC mode: LODES job counts by census block (site/nyc/jobs.json,
// popradius/fetch_nyc_jobs.py), summed inside any area, and the area a
// subway trip reaches (site/nyc/subway.json, popradius/fetch_nyc_subway.py).
// No DOM here, so it can be tested in Node.

// Walking: 4.8 km/h, and streets add about 30% to the straight-line distance.
export const WALK_M_PER_MIN = 80;
export const DETOUR = 1.3;
// The longest walk to the first station.
export const MAX_ACCESS_MIN = 20;

const KX = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);
const KY = 110574;

// Jobs in the blocks whose point passes inside(lon, lat), within the box
// { w, e, s, n } when given.  Gives the total, the earnings split, the
// industry groups, and the biggest block (for the one-office warning).
export function sumJobs(data, inside, box) {
  const { pts, stride } = data;
  const ng = data.groups.length;
  const out = { jobs: 0, earn: [0, 0, 0], groups: new Array(ng).fill(0), blocks: 0, biggest: null };
  for (let i = 0; i < pts.length; i += stride) {
    const x = pts[i], y = pts[i + 1];
    if (box && (x < box.w || x > box.e || y < box.s || y > box.n)) continue;
    if (!inside(x, y)) continue;
    const n = pts[i + 2];
    out.jobs += n;
    out.blocks++;
    for (let k = 0; k < 3; k++) out.earn[k] += pts[i + 3 + k];
    for (let k = 0; k < ng; k++) out.groups[k] += pts[i + 6 + k];
    if (!out.biggest || n > out.biggest.jobs) {
      let g = 0;
      for (let k = 1; k < ng; k++) if (pts[i + 6 + k] > pts[i + 6 + g]) g = k;
      out.biggest = { lon: x, lat: y, jobs: n, group: g, groupJobs: pts[i + 6 + g] };
    }
  }
  return out;
}

// The city's own totals, for "share of the city's jobs".
export function cityJobs(data) {
  return sumJobs(data, () => true);
}

// A block that looks like an employer reporting every worker at one office:
// many thousands of jobs, almost all in one industry group.
export function oneOfficeBlock(s, { min = 10000, share = 0.9 } = {}) {
  const b = s && s.biggest;
  return b && b.jobs >= min && b.groupJobs >= share * b.jobs ? b : null;
}

// A test for "inside any of these circles" ({ lat, lon, rM }), with its box.
export function circlesTest(circles) {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  const cs = circles.map((c) => {
    const kx = KX(c.lat);
    const dx = c.rM / kx, dy = c.rM / KY;
    if (c.lon - dx < w) w = c.lon - dx;
    if (c.lon + dx > e) e = c.lon + dx;
    if (c.lat - dy < s) s = c.lat - dy;
    if (c.lat + dy > n) n = c.lat + dy;
    return { ...c, kx, dx, dy, r2: c.rM * c.rM };
  });
  const inside = (x, y) => {
    for (const c of cs) {
      if (Math.abs(x - c.lon) > c.dx || Math.abs(y - c.lat) > c.dy) continue;
      const ex = (x - c.lon) * c.kx, ey = (y - c.lat) * KY;
      if (ex * ex + ey * ey <= c.r2) return true;
    }
    return false;
  };
  return { inside, box: { w, e, s, n } };
}

// A tiny binary heap of [cost, node].
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(v) {
    const a = this.a;
    a.push(v);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

// The subway file as adjacency lists over (station, route) nodes.
export function subwayGraph(g) {
  if (g._graph) return g._graph;
  const key = (s, r) => `${s}|${r}`;
  const wait = new Map(g.waits.map(([s, r, w]) => [key(s, r), w]));
  const routesAt = new Map();
  for (const [s, r] of g.waits) {
    if (!routesAt.has(s)) routesAt.set(s, []);
    routesAt.get(s).push(r);
  }
  const ride = new Map();
  for (const [a, b, r, t] of g.edges) {
    const k = key(a, r);
    if (!ride.has(k)) ride.set(k, []);
    ride.get(k).push([b, t]);
  }
  const xfer = new Map();
  for (const [a, b, t] of g.transfers) {
    if (!xfer.has(a)) xfer.set(a, []);
    xfer.get(a).push([b, t]);
  }
  g._graph = { key, wait, routesAt, ride, xfer };
  return g._graph;
}

// The places a trip of `minutes` reaches from (lat, lon) by walking and the
// subway: a walking circle around the start, plus one around every station
// reached in time, sized by the minutes left to walk.  Waits are half the
// usual gap between trains on weekday mornings; changing lines costs MTA's
// transfer time plus a new wait.
export function subwayReach(g, lat, lon, minutes, { walk = WALK_M_PER_MIN, detour = DETOUR, maxAccess = MAX_ACCESS_MIN } = {}) {
  const G = subwayGraph(g);
  const T = minutes * 60;
  const mPerSec = walk / 60 / detour; // straight-line metres per second of walking
  const kx = KX(lat);
  const best = new Map(); // node -> seconds
  const heap = new Heap();
  const seed = (node, t) => { if (t <= T && t < (best.get(node) ?? Infinity)) { best.set(node, t); heap.push([t, node]); } };
  const access = Math.min(T, maxAccess * 60);
  g.stations.forEach(([, x, y], s) => {
    const d = Math.hypot((x - lon) * kx, (y - lat) * KY);
    const t = d / mPerSec;
    if (t > access) return;
    for (const r of G.routesAt.get(s) || []) seed(G.key(s, r), t + (G.wait.get(G.key(s, r)) || 0));
  });
  const arrive = new Map(); // station -> earliest seconds there
  while (heap.size) {
    const [t, node] = heap.pop();
    if (t > (best.get(node) ?? Infinity)) continue;
    const [s, r] = node.split('|').map(Number);
    if (t < (arrive.get(s) ?? Infinity)) arrive.set(s, t);
    for (const [b, dt] of G.ride.get(node) || []) seed(G.key(b, r), t + dt);
    for (const [b, dt] of G.xfer.get(s) || []) {
      for (const r2 of G.routesAt.get(b) || []) {
        if (b === s && r2 === r) continue;
        seed(G.key(b, r2), t + dt + (G.wait.get(G.key(b, r2)) || 0));
      }
    }
  }
  const circles = [{ lat, lon, rM: T * mPerSec, start: true }];
  const stations = [];
  for (const [s, t] of arrive) {
    // The station counts once you are off the train; the time left is walked.
    const left = T - t;
    if (left <= 0) continue;
    const [name, x, y] = g.stations[s];
    stations.push({ s, name, lat: y, lon: x, min: t / 60 });
    circles.push({ lat: y, lon: x, rM: left * mPerSec });
  }
  stations.sort((a, b) => a.min - b.min);
  return { circles, stations };
}

// Jobs in polygons (lists of [lon, lat] rings, outline then holes).
export function polysTest(polys, inRing) {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const rings of polys) for (const [x, y] of rings[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const inside = (x, y) => polys.some((rings) => inRing(x, y, rings[0]) && !rings.slice(1).some((h) => inRing(x, y, h)));
  return { inside, box: { w, e, s, n } };
}
