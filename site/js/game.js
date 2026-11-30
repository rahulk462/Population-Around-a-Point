// Play mode: "Guess the population".  Each round shows a circle somewhere in
// the chosen region; the player guesses how many people live inside it and
// scores up to 100 points by how close the guess is (on a log scale).  Rounds
// get harder: smaller or bigger circles, quieter places, and the map labels
// give way to bare satellite imagery.

import { inRings } from './analysis.js';

const L = window.L;
const ROUNDS = 10;
const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

// Continents as a few rough rectangles each: [south, west, north, east].
const CONTINENTS = {
  Africa: [[-35, -18, 37.5, 52]],
  Asia: [[-11, 60, 55, 150], [12, 35, 42, 60], [36, 26, 42, 35], [55, 60, 75, 180]],
  Europe: [[43, -10, 71, 40], [37.5, -10, 43, 28], [50, -11, 59, -5]],
  'North America': [[7, -170, 72, -52]],
  'South America': [[-56, -82, 13, -34]],
  Oceania: [[-48, 110, -10, 180], [-25, -180, 0, -140]],
};
const COUNTRIES = ['Argentina', 'Australia', 'Bangladesh', 'Brazil', 'Canada', 'Chile', 'China', 'Colombia', 'Democratic Republic of the Congo',
  'Egypt', 'Ethiopia', 'France', 'Germany', 'Ghana', 'Greece', 'India', 'Indonesia', 'Iran', 'Ireland', 'Italy', 'Japan', 'Kenya', 'Malaysia',
  'Mexico', 'Morocco', 'Netherlands', 'New Zealand', 'Nigeria', 'Norway', 'Pakistan', 'Peru', 'Philippines', 'Poland', 'Portugal', 'Russia',
  'Saudi Arabia', 'South Africa', 'South Korea', 'Spain', 'Sweden', 'Switzerland', 'Tanzania', 'Thailand', 'Turkey', 'Ukraine',
  'United Kingdom', 'United States', 'Vietnam'];

// Radius (km) and base map for each round; later rounds are harder.
const PLAN = [
  [25, 'Map'], [50, 'Map'], [10, 'Map'], [100, 'Map'],
  [5, 'Satellite with labels'], [250, 'Satellite with labels'], [20, 'Satellite with labels'],
  [2, 'Satellite'], [500, 'Satellite'], [1, 'Satellite'],
];

export function score(guess, actual) {
  if (!(guess >= 0)) return 0;
  const g = Math.max(guess, 1), a = Math.max(actual, 1);
  return Math.max(0, Math.round(100 - 50 * Math.abs(Math.log10(g / a))));
}

// "2.5m", "300k", "1,200" and "1e6" all work.
export function parseGuess(text) {
  const t = String(text).trim().toLowerCase().replace(/[, _]/g, '');
  const m = t.match(/^(\d*\.?\d+(?:e\d+)?)(k|m|b|thousand|million|billion)?$/);
  if (!m) return NaN;
  const mult = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 }[m[2]] || 1;
  return Number(m[1]) * mult;
}

function fmtPop(p) {
  if (p >= 1e9) return `${(p / 1e9).toFixed(2)} billion`;
  if (p >= 1e6) return `${(p / 1e6).toFixed(p >= 1e8 ? 0 : 2)} million`;
  return nf.format(Math.round(p));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function setupGame({ map, panel, ready, setBase, getBase }) {
  const section = document.createElement('section');
  section.className = 'game-panel';
  section.id = 'game-section';
  section.innerHTML = `
    <div class="game-setup">
      <h2>Guess the population</h2>
      <p class="hint">Ten circles, one at a time. Guess how many people live in each. A perfect guess scores 100; being off by a factor of 10 scores 50. Rounds get harder as you go.</p>
      <label class="field-label" for="game-scope">Where should the circles come from?</label>
      <select id="game-scope">
        <option value="world">The whole world</option>
        <optgroup label="Continent">${Object.keys(CONTINENTS).map((c) => `<option value="c:${c}">${c}</option>`).join('')}</optgroup>
        <optgroup label="Country">${COUNTRIES.map((c) => `<option value="n:${c}">${c}</option>`).join('')}<option value="other">Another country…</option></optgroup>
      </select>
      <input id="game-country" type="text" placeholder="Type a country" hidden autocomplete="off">
      <button type="button" id="game-start">Start</button>
      <p class="hint small" id="game-best"></p>
    </div>
    <div class="game-play" hidden>
      <div class="game-head"><span id="game-round"></span><span id="game-total"></span></div>
      <p class="game-q" id="game-q"></p>
      <form class="game-guess" id="game-form">
        <input id="game-input" type="text" inputmode="decimal" placeholder="e.g. 250k or 1.2m" autocomplete="off" aria-label="Your guess">
        <button type="submit">Guess</button>
      </form>
      <input id="game-slider" type="range" min="0" max="900" step="1" value="450" aria-label="Guess on a log scale">
      <div class="slider-scale"><span>1</span><span>1,000</span><span>1M</span><span>1B</span></div>
      <div class="game-reveal" id="game-reveal" aria-live="polite"></div>
      <div class="button-row"><button type="button" id="game-next" hidden>Next round</button><button type="button" class="secondary" id="game-quit">Quit</button></div>
    </div>
    <div class="game-end" hidden>
      <h2>Final score</h2>
      <p class="game-final" id="game-final"></p>
      <ol class="game-list" id="game-list"></ol>
      <div class="button-row"><button type="button" id="game-again">Play again</button><button type="button" class="secondary" id="game-share">Copy result</button></div>
    </div>`;
  panel.append(section);
  const $ = (id) => section.querySelector(`#${id}`);
  const views = { setup: section.querySelector('.game-setup'), play: section.querySelector('.game-play'), end: section.querySelector('.game-end') };
  const show = (v) => { for (const [k, el] of Object.entries(views)) el.hidden = k !== v; };

  const layer = L.layerGroup();
  let state = null, prevBase = null, active = false;

  $('game-scope').addEventListener('change', () => {
    $('game-country').hidden = $('game-scope').value !== 'other';
    showBest();
  });
  function scopeKey() {
    const v = $('game-scope').value;
    return v === 'other' ? `n:${$('game-country').value.trim()}` : v;
  }
  function showBest() {
    let best = null;
    try { best = localStorage.getItem(`game-best:${scopeKey()}`); } catch (e) { /* storage unavailable */ }
    $('game-best').textContent = best ? `Your best here: ${best} / ${ROUNDS * 100}` : '';
  }

  // Where circles may go: a pool of grid cells (centre, population, land)
  // and a test for whether a point is inside the region.
  async function regionPool(key) {
    const e = await ready;
    let rects, inside, name;
    if (key === 'world') {
      rects = [[-56, -180, 72, 180]]; inside = () => true; name = 'the world';
    } else if (key.startsWith('c:')) {
      name = key.slice(2);
      rects = CONTINENTS[name];
      inside = (lat, lon) => rects.some(([s, w, n, ea]) => lat >= s && lat <= n && lon >= w && lon <= ea);
    } else {
      const q = key.slice(2);
      if (!q) throw new Error('Type a country first.');
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&featuretype=country&polygon_geojson=1&polygon_threshold=0.02&q=${encodeURIComponent(q)}`;
      const res = await (await fetch(url)).json();
      const hit = res && res[0];
      if (!hit || !hit.geojson) throw new Error(`Couldn't find a country called "${q}".`);
      name = hit.display_name.split(',')[0];
      const g = hit.geojson;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      if (!polys.length) throw new Error(`No outline found for ${name}.`);
      const [s, n, w, ea] = hit.boundingbox.map(Number);
      rects = [[s, w, n, ea]];
      inside = (lat, lon) => polys.some((rings) => inRings(lon, lat, rings));
    }
    const pool = { lat: [], lon: [], pop: [], land: [], cellDeg: 0.5 };
    for (const [s, w, n, ea] of rects) {
      const ring = [[w, s], [ea, s], [ea, n], [w, n]];
      const c = await e.cells(ring, { maxCells: 250000 });
      pool.cellDeg = Math.min(pool.cellDeg, c.dx || 0.5);
      for (let i = 0; i < c.pop.length; i++) {
        if (!inside(c.lat[i], c.lon[i])) continue;
        pool.lat.push(c.lat[i]); pool.lon.push(c.lon[i]); pool.pop.push(c.pop[i]); pool.land.push(c.land[i]);
      }
    }
    if (!pool.pop.length) throw new Error(`No populated land found in ${name}.`);
    // Rough size of the region, to keep circles from dwarfing small countries.
    const landKm2 = pool.land.reduce((a, b) => a + b, 0);
    return { name, inside, pool, sizeKm: Math.sqrt(landKm2) };
  }

  function pickPoint(region, round) {
    const { pool } = region;
    // Early rounds favour busy places; later ones are often quieter.
    const uniform = Math.random() < (round < 4 ? 0.1 : 0.35);
    const weights = pool.pop.map((p, i) => (uniform ? (pool.land[i] > 0 ? pool.land[i] : 0) : Math.pow(Math.max(p, 0), 0.75)));
    const sum = weights.reduce((a, b) => a + b, 0);
    for (let tries = 0; tries < 50; tries++) {
      let r = Math.random() * sum, i = 0;
      while (i < weights.length - 1 && r > weights[i]) r -= weights[i++];
      const lat = pool.lat[i] + (Math.random() - 0.5) * pool.cellDeg;
      const lon = pool.lon[i] + (Math.random() - 0.5) * pool.cellDeg;
      if (region.inside(lat, lon)) return [lat, lon];
    }
    return [pool.lat[0], pool.lon[0]];
  }

  async function start() {
    const key = scopeKey();
    $('game-start').disabled = true;
    $('game-start').textContent = 'Getting the map ready…';
    try {
      const region = await regionPool(key);
      state = { key, region, round: 0, total: 0, results: [] };
      show('play');
      await nextRound();
    } catch (err) {
      $('game-best').textContent = err.message || String(err);
    } finally {
      $('game-start').disabled = false;
      $('game-start').textContent = 'Start';
    }
  }

  async function nextRound() {
    const s = state;
    const [plannedKm, base] = PLAN[s.round];
    const radiusKm = Math.max(0.5, Math.min(plannedKm, s.region.sizeKm / 3));
    const [lat, lon] = pickPoint(s.region, s.round);
    s.current = { lat, lon, radiusKm, guessed: false };
    setBase(base);
    layer.clearLayers();
    const circle = L.circle([lat, lon], { radius: radiusKm * 1000, color: '#ffd23f', weight: 3, fillColor: '#ffd23f', fillOpacity: 0.12, interactive: false }).addTo(layer);
    L.circle([lat, lon], { radius: radiusKm * 1000, color: '#1d2330', weight: 1, fill: false, interactive: false, dashArray: '4 6' }).addTo(layer);
    map.fitBounds(circle.getBounds(), { padding: [40, 40], animate: false });
    $('game-round').textContent = `Round ${s.round + 1} of ${ROUNDS}`;
    $('game-total').textContent = `${s.total} points`;
    const r = radiusKm < 1 ? `${Math.round(radiusKm * 1000)} m` : `${nf.format(radiusKm)} km (${nf.format(radiusKm / 1.609344)} mi)`;
    $('game-q').textContent = `How many people live within ${r} of the centre of this circle?`;
    $('game-input').value = '';
    $('game-reveal').innerHTML = '';
    $('game-next').hidden = true;
    $('game-form').querySelector('button').disabled = false;
    $('game-input').disabled = false;
    $('game-input').focus();
    // Work out the answer while the player thinks.
    s.current.answer = ready.then((e) => e.circle(lat, lon, radiusKm));
  }

  async function guess(value) {
    const s = state;
    if (!s || s.current.guessed) return;
    if (!(value >= 0)) { $('game-reveal').innerHTML = '<p class="an-warn">Enter a number, like 250k or 1.2m.</p>'; return; }
    s.current.guessed = true;
    $('game-form').querySelector('button').disabled = true;
    $('game-input').disabled = true;
    const res = await s.current.answer;
    const actual = res.population;
    const pts = score(value, actual);
    s.total += pts;
    s.results.push({ guess: value, actual, pts, ...s.current });
    const ratio = Math.max(value, 1) / Math.max(actual, 1);
    const how = pts >= 95 ? 'Spot on!' : pts >= 80 ? 'Very close.' : pts >= 60 ? 'Not bad.' : ratio > 1 ? 'Too high.' : 'Too low.';
    const place = await placeName(s.current.lat, s.current.lon);
    $('game-reveal').innerHTML = `
      <p class="game-answer">${fmtPop(actual)} people</p>
      <p class="an-line">You guessed ${fmtPop(value)}. ${how} <strong>+${pts}</strong></p>
      ${place ? `<p class="hint small">Near ${esc(place)}.</p>` : ''}`;
    $('game-total').textContent = `${s.total} points`;
    $('game-next').hidden = false;
    $('game-next').textContent = s.round + 1 < ROUNDS ? 'Next round' : 'See final score';
    $('game-next').focus();
  }

  async function placeName(lat, lon) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&lat=${lat}&lon=${lon}`);
      const j = await r.json();
      return j && j.display_name ? j.display_name.split(',').slice(0, 3).join(',') : null;
    } catch (e) { return null; }
  }

  function finish() {
    const s = state;
    show('end');
    $('game-final').textContent = `${s.total} / ${ROUNDS * 100} in ${s.region.name}`;
    $('game-list').innerHTML = s.results.map((r) => `<li>${fmtPop(r.actual)} people (you said ${fmtPop(r.guess)}): +${r.pts}</li>`).join('');
    try {
      const k = `game-best:${s.key}`;
      const best = Number(localStorage.getItem(k) || 0);
      if (s.total > best) localStorage.setItem(k, String(s.total));
    } catch (e) { /* storage unavailable */ }
    layer.clearLayers();
    for (const r of s.results) {
      L.circle([r.lat, r.lon], { radius: r.radiusKm * 1000, color: '#ffd23f', weight: 2, fillOpacity: 0.1, interactive: false }).addTo(layer);
    }
    setBase(prevBase || 'Map');
    const b = L.latLngBounds(s.results.map((r) => [r.lat, r.lon]));
    map.fitBounds(b.pad(0.2), { maxZoom: 8, animate: false });
  }

  $('game-start').addEventListener('click', start);
  $('game-form').addEventListener('submit', (ev) => { ev.preventDefault(); guess(parseGuess($('game-input').value)); });
  $('game-slider').addEventListener('input', () => {
    const v = 10 ** (Number($('game-slider').value) / 100);
    $('game-input').value = v >= 1e6 ? `${(v / 1e6).toPrecision(3)}m` : v >= 1e3 ? `${(v / 1e3).toPrecision(3)}k` : String(Math.round(v));
  });
  $('game-next').addEventListener('click', () => {
    state.round++;
    if (state.round >= ROUNDS) finish(); else nextRound();
  });
  $('game-quit').addEventListener('click', () => { state = null; layer.clearLayers(); setBase(prevBase || 'Map'); show('setup'); showBest(); });
  $('game-again').addEventListener('click', () => { show('setup'); showBest(); });
  $('game-share').addEventListener('click', async () => {
    const s = state;
    const text = `Guess the population (${s.region.name}): ${s.total}/${ROUNDS * 100}\n${s.results.map((r) => (r.pts >= 90 ? '🟩' : r.pts >= 60 ? '🟨' : '🟥')).join('')}\n${location.origin}${location.pathname}`;
    try { await navigator.clipboard.writeText(text); $('game-share').textContent = 'Copied'; } catch (e) { $('game-share').textContent = 'Copy failed'; }
    setTimeout(() => { $('game-share').textContent = 'Copy result'; }, 1500);
  });

  return {
    enter() {
      if (active) return;
      active = true;
      prevBase = getBase();
      layer.addTo(map);
      show('setup');
      showBest();
    },
    exit() {
      if (!active) return;
      active = false;
      state = null;
      layer.clearLayers();
      layer.remove();
      if (prevBase) setBase(prevBase);
    },
  };
}
