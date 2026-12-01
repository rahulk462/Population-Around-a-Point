// Satellite estimate (GHS-POP 2025, the site's own estimator) against the
// 2020 Census for every NYC Neighborhood Tabulation Area.
//
//   node scripts/nyc_nta_compare.mjs [site-data-folder]
//
// Reads the site's population tiles (default site/data, as built by
// popradius/build_site.py), site/nyc/nta.json and site/nyc/census2020.json,
// and with the PLUTO counts in derived/pluto_by_nta.json (made by
// scripts/pluto_by_nta.py) writes:
//   derived/nyc_nta_ghspop_vs_census2020.csv
//   derived/nyc_nta_ghspop_vs_census2020.geojson
//   site/nyc/nta_compare.json (the map in NYC mode)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.argv[2] || path.join(root, 'site', 'data'));
const { Estimator } = await import(path.join(root, 'site', 'js', 'estimator.js'));

const fetchLocal = async (u) => {
  const p = path.join(dataDir, u.replace(/^local:\/?/, ''));
  try { return new Response(fs.readFileSync(p), { status: 200 }); } catch { return new Response(null, { status: 404 }); }
};
const est = await new Estimator('local:', fetchLocal).init();

function inRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPolys = (x, y, polys) => polys.some((rings) => inRing(x, y, rings[0]) && !rings.slice(1).some((h) => inRing(x, y, h)));

const nta = JSON.parse(fs.readFileSync(path.join(root, 'site', 'nyc', 'nta.json')));
const census = JSON.parse(fs.readFileSync(path.join(root, 'site', 'nyc', 'census2020.json')));
const plutoPath = path.join(root, 'derived', 'pluto_by_nta.json');
const pluto = fs.existsSync(plutoPath) ? JSON.parse(fs.readFileSync(plutoPath)) : {};
const pts = census.pts;

const rows = [];
for (const f of nta.features) {
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let ghs = 0, area = 0, land = 0;
  for (const rings of polys) {
    for (let h = 0; h < rings.length; h++) {
      const r = await est.polygon(rings[h].map(([x, y]) => [y, x]));
      const s = h ? -1 : 1;
      ghs += s * r.population; area += s * r.areaKm2; land += s * (r.landKm2 ?? r.areaKm2);
    }
  }
  let w = Infinity, e = -Infinity, so = Infinity, n = -Infinity;
  for (const rings of polys) for (const [x, y] of rings[0]) { w = Math.min(w, x); e = Math.max(e, x); so = Math.min(so, y); n = Math.max(n, y); }
  let cen = 0, kids = 0;
  for (let i = 0; i < pts.length; i += census.stride || 3) {
    const x = pts[i], y = pts[i + 1];
    if (x < w || x > e || y < so || y > n || !inPolys(x, y, polys)) continue;
    cen += pts[i + 2];
    if (census.stride === 4) kids += pts[i + 3];
  }
  const p = f.properties;
  const code = p.nta2020 || p.ntacode || '';
  const pl = pluto[code] || pluto[p.ntaname] || {};
  rows.push({
    nta2020: code, name: p.ntaname, borough: p.boroname, nta_type: p.ntatype ?? '',
    census2020: cen, ghspop2025: Math.round(ghs),
    diff: Math.round(ghs - cen), diff_pct: cen >= 1000 ? +((100 * (ghs - cen)) / cen).toFixed(1) : null,
    land_km2: +land.toFixed(3), census_density_km2: land > 0 ? Math.round(cen / land) : null,
    res_units: pl.units ?? null,
    units_since_2010_share: pl.units ? +((pl.units_since_2010 || 0) / pl.units).toFixed(3) : null,
    people_per_unit: pl.units ? +(cen / pl.units).toFixed(2) : null,
    bldg_area_m2_per_person: pl.bldgarea && cen ? Math.round((pl.bldgarea * 0.092903) / cen) : null,
    nonres_floor_share: pl.bldgarea ? +((1 - (pl.resarea || 0) / pl.bldgarea)).toFixed(3) : null,
    polys,
  });
  process.stdout.write('.');
}
console.log();

const out = path.join(root, 'derived');
fs.mkdirSync(out, { recursive: true });
const cols = Object.keys(rows[0]).filter((k) => k !== 'polys');
const csvCell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
fs.writeFileSync(path.join(out, 'nyc_nta_ghspop_vs_census2020.csv'), [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n');
const features = rows.map(({ polys, ...props }) => ({ type: 'Feature', properties: props, geometry: { type: 'MultiPolygon', coordinates: polys } }));
fs.writeFileSync(path.join(out, 'nyc_nta_ghspop_vs_census2020.geojson'), JSON.stringify({ type: 'FeatureCollection', features }));
fs.writeFileSync(path.join(root, 'site', 'nyc', 'nta_compare.json'), JSON.stringify(Object.fromEntries(rows.map((r) => [r.nta2020, { c: r.census2020, g: r.ghspop2025, p: r.diff_pct }]))));

const tot = rows.reduce((a, r) => [a[0] + r.census2020, a[1] + r.ghspop2025], [0, 0]);
console.log(`NTAs ${rows.length}; census ${tot[0]}; GHS-POP ${tot[1]} (${((100 * (tot[1] - tot[0])) / tot[0]).toFixed(1)}%)`);
