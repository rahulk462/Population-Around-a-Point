// Change over time (Free exploration): population for any GHS-POP epoch from
// 1975 to 2030, drawn as a coloured density layer over the map, with the
// number of people in view.  The 1 km grids live on the repository's
// history-data branch (see popradius/build_history.py).

import { Estimator } from './estimator.js';

const L = window.L;
const HISTORY_DATA = 'https://raw.githubusercontent.com/rahulk462/Population-Around-a-Point/history-data/';
const YEARS = [1975, 1980, 1985, 1990, 1995, 2000, 2005, 2010, 2015, 2020, 2025, 2030];
const MAX_PIXELS = 1.2e6;
const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

// Density (people per km²) to colour, on a log scale from 20 to 50,000.
const STOPS = [[0, [253, 230, 138]], [0.25, [251, 146, 60]], [0.5, [239, 68, 68]], [0.75, [190, 24, 93]], [1, [88, 28, 135]]];
function colour(t) {
  for (let k = 1; k < STOPS.length; k++) {
    if (t <= STOPS[k][0]) {
      const [t0, c0] = STOPS[k - 1], [t1, c1] = STOPS[k];
      const f = (t - t0) / (t1 - t0);
      return c0.map((v, i) => Math.round(v + (c1[i] - v) * f));
    }
  }
  return STOPS[STOPS.length - 1][1];
}

function fmtPop(p) {
  if (p >= 1e9) return `${(p / 1e9).toFixed(2)} billion`;
  if (p >= 1e6) return `${(p / 1e6).toFixed(p >= 1e8 ? 0 : 2)} million`;
  return nf.format(Math.round(p));
}

export function setupHistory({ map, panel, localBase }) {
  const section = document.createElement('section');
  section.className = 'history';
  section.id = 'history-section';
  section.innerHTML = `
    <!-- Population by year was removed from the page (2026-12-01); the
         controls stay hidden so the code below still has its elements. -->
    <div class="history-pop" hidden>
    <h2>Change over time</h2>
    <p class="hint small">Population from 1975 to 2030 (GHS-POP estimates and projections), coloured by people per km². Drag the slider or press play.</p>
    <label class="toggle"><input type="checkbox" id="history-on"> Show population by year</label>
    <div class="history-controls">
      <button type="button" class="secondary" id="history-play" aria-label="Play">▶</button>
      <input type="range" id="history-year" min="0" max="${YEARS.length - 1}" step="1" value="${YEARS.indexOf(2025)}" aria-label="Year">
      <output id="history-label">2025</output>
    </div>
    <div class="history-scale"><span>20</span><span class="bar"></span><span>50,000 per km²</span></div>
    <p class="history-stats" id="history-stats" aria-live="polite"></p>
    </div>`;
  panel.append(section);
  const $ = (id) => section.querySelector(`#${id}`);

  const estimators = new Map();
  let base = null; // where the history data is: a local folder or the branch
  async function findBase() {
    if (base) return base;
    try {
      const r = await fetch(`${localBase}index.json`);
      if (r.ok) { base = localBase; return base; }
    } catch (e) { /* no local copy */ }
    base = HISTORY_DATA;
    return base;
  }
  function estimatorFor(year) {
    if (!estimators.has(year)) {
      const p = findBase().then((b) => new Estimator(`${b}E${year}`).init());
      p.catch(() => estimators.delete(year));
      estimators.set(year, p);
    }
    return estimators.get(year);
  }

  let on = false, overlay = null, token = 0, playing = null;
  const year = () => YEARS[Number($('history-year').value)];

  function viewRing() {
    const b = map.getBounds();
    const s = Math.max(b.getSouth(), -85), n = Math.min(b.getNorth(), 85);
    let w = b.getWest(), e = b.getEast();
    if (e - w >= 360) { w = -180; e = 180; }
    return [[w, s], [e, s], [e, n], [w, n]];
  }

  // Population in the view and a density image of it, for one year.
  async function render(y) {
    const e = await estimatorFor(y);
    const ring = viewRing();
    const { lv, w } = e.pickLevel(ring, null, MAX_PIXELS);
    const T = e.T, W = lv.width360, nCols = Math.ceil(W / T);
    const h = w.r1c - w.r0c, width = w.c1 - w.c0;
    const tiles = new Map();
    await Promise.all(e.tilesFor(lv, w).map(async ([tr, tc]) => {
      tiles.set(`${tr}_${tc}`, lv.tiles.has(`${tr}_${tc}`) ? await e.tile(lv, tr, tc) : null);
    }));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(width, 1); canvas.height = Math.max(h, 1);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(canvas.width, canvas.height);
    const R = 6371.0088, dxr = (lv.dx * Math.PI) / 180;
    const lo = Math.log10(20), span = Math.log10(50000) - lo;
    let total = 0;
    for (let i = 0; i < h; i++) {
      const g = w.r0c + i;
      const latTop = lv.top - g * lv.dy, latBot = latTop - lv.dy;
      const area = R * R * dxr * (Math.sin((latTop * Math.PI) / 180) - Math.sin((latBot * Math.PI) / 180));
      const tr = Math.floor(g / T), inRow = (g - tr * T) * T;
      for (let j = 0; j < width; j++) {
        const gc = w.c0 + j, tcu = Math.floor(gc / T), tc = ((tcu % nCols) + nCols) % nCols;
        const t = tiles.get(`${tr}_${tc}`);
        const p = t ? t[inRow + (gc - tcu * T)] : 0;
        if (!(p > 0)) continue;
        total += p;
        const d = p / area;
        if (d < 20) continue;
        const [r, gg, b] = colour(Math.min(1, (Math.log10(d) - lo) / span));
        const o = (i * canvas.width + j) * 4;
        img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const north = lv.top - w.r0c * lv.dy, south = lv.top - w.r1c * lv.dy;
    const west = lv.left + w.c0 * lv.dx, east = lv.left + w.c1 * lv.dx;
    return { url: canvas.toDataURL(), bounds: [[south, west], [north, east]], total, resolution: lv.cellKm };
  }

  async function update() {
    if (!on) return;
    const t = ++token, y = year();
    $('history-label').textContent = String(y);
    $('history-stats').textContent = 'Loading…';
    try {
      const [res, ref] = await Promise.all([render(y), y === 2025 ? null : render(2025).catch(() => null)]);
      if (t !== token || !on) return;
      const next = L.imageOverlay(res.url, res.bounds, { opacity: 0.72, interactive: false, className: 'history-image' });
      next.addTo(map);
      if (overlay) overlay.remove();
      overlay = next;
      let text = `${fmtPop(res.total)} people in view in ${y}`;
      if (ref && ref.total > 0) {
        const ch = res.total / ref.total - 1;
        text += ` (${ch >= 0 ? '+' : ''}${(100 * ch).toFixed(0)}% compared with 2025)`;
      }
      const cell = res.resolution < 2 ? '1 km' : res.resolution < 20 ? '9 km' : '55 km';
      $('history-stats').textContent = `${text}. ${cell} cells.`;
    } catch (err) {
      if (t !== token) return;
      $('history-stats').textContent = /too large/.test(err.message)
        ? 'Zoom in a little to see this.'
        : 'The history data is not available yet. It is still being built; try again later.';
    }
  }

  function setOn(v) {
    on = v;
    $('history-on').checked = v;
    if (!v) {
      token++;
      if (overlay) { overlay.remove(); overlay = null; }
      $('history-stats').textContent = '';
      stop();
    } else update();
  }
  function stop() {
    clearInterval(playing);
    playing = null;
    $('history-play').textContent = '▶';
    $('history-play').setAttribute('aria-label', 'Play');
  }
  $('history-on').addEventListener('change', () => setOn($('history-on').checked));
  $('history-year').addEventListener('input', () => { $('history-label').textContent = String(year()); if (!on) setOn(true); else update(); });
  $('history-play').addEventListener('click', () => {
    if (playing) { stop(); return; }
    if (!on) setOn(true);
    if (year() === YEARS[YEARS.length - 1]) $('history-year').value = 0;
    $('history-play').textContent = '❚❚';
    $('history-play').setAttribute('aria-label', 'Pause');
    update();
    playing = setInterval(() => {
      const i = Number($('history-year').value);
      if (i >= YEARS.length - 1) { stop(); return; }
      $('history-year').value = i + 1;
      update();
    }, 1400);
  });
  map.on('moveend', () => { if (on) update(); });

  return { setOn, section, dataBase: findBase };
}
