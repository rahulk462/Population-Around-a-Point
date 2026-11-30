// Rail line overlays, drawn from OpenStreetMap vector tiles (OpenFreeMap,
// OpenMapTiles schema) with MapLibre GL on top of the Leaflet map.
//
// The three overlays share one MapLibre layer; each switches its own style
// layers on and off.

const L = window.L;

export const VECTOR_TILES = 'https://tiles.openfreemap.org/planet';
const TRANSIT_DATA = 'https://raw.githubusercontent.com/rahulk462/Population-Around-a-Point/transit-data/';

const lineWidth = (base) => ['interpolate', ['linear'], ['zoom'], 8, base * 0.5, 12, base, 16, base * 1.6];

export const RAIL_LAYERS = [
  {
    id: 'metro',
    name: 'Metro / subway',
    curatedMinZoom: 10,
    color: '#d6336c',
    filter: ['all', ['==', ['get', 'class'], 'transit'], ['match', ['get', 'subclass'], ['subway', 'monorail'], true, false]],
    width: 2.2,
  },
  {
    id: 'heavy',
    name: 'Heavy rail (commuter and intercity)',
    curatedMinZoom: 7,
    color: '#707a86',
    // Main lines only: no sidings, yards, spurs or crossovers.
    filter: ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']],
      ['match', ['get', 'subclass'], ['rail', 'narrow_gauge'], true, false]],
    width: 1.8,
  },
  {
    id: 'light',
    name: 'Light rail and tram',
    curatedMinZoom: 10,
    color: '#0c8a64',
    filter: ['all', ['==', ['get', 'class'], 'transit'], ['match', ['get', 'subclass'], ['light_rail', 'tram'], true, false]],
    width: 1.8,
  },
  {
    id: 'bike',
    name: 'Bike lanes and paths',
    curatedMinZoom: 12,
    lanes: true,
    color: '#1098ad',
    filter: ['any',
      ['all', ['==', ['get', 'class'], 'path'], ['==', ['get', 'subclass'], 'cycleway']],
      ['==', ['get', 'bicycle'], 'designated']],
    width: 1.3,
  },
  {
    id: 'bus',
    name: 'Bus lanes',
    curatedMinZoom: 12,
    lanes: true,
    color: '#e03131',
    filter: ['match', ['get', 'class'], ['busway', 'bus_guideway'], true, false],
    width: 1.8,
  },
];

// Style layers for the rail lines, usable in any MapLibre style that has the
// OpenMapTiles source under ``source``.
export function railStyleLayers(source, visible = {}) {
  const layers = [];
  for (const def of RAIL_LAYERS) {
    // A pale casing keeps the lines readable over satellite imagery.
    layers.push({
      id: `rail-${def.id}-casing`,
      type: 'line',
      source,
      'source-layer': 'transportation',
      filter: def.filter,
      layout: { visibility: visible[def.id] ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.8, 'line-width': lineWidth(def.width + 1.6) },
    });
    layers.push({
      id: `rail-${def.id}`,
      type: 'line',
      source,
      'source-layer': 'transportation',
      filter: def.filter,
      layout: { visibility: visible[def.id] ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': def.color,
        'line-width': lineWidth(def.width),
        // Underground sections a little lighter.
        'line-opacity': ['case', ['==', ['get', 'brunnel'], 'tunnel'], 0.7, 1],
      },
    });
  }
  return layers;
}

// Route colours come from OpenStreetMap: a hex value or a CSS colour name.
export function safeColour(c) {
  if (!c) return null;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  const probe = new Option().style;
  probe.color = c;
  return probe.color ? c : null;
}

// Casings: white on light maps, near-black on the dark map.
export function setRailTheme(glMap, dark) {
  for (const def of RAIL_LAYERS) {
    const id = `rail-${def.id}-casing`;
    if (glMap.getLayer(id)) {
      glMap.setPaintProperty(id, 'line-color', dark ? '#0f1216' : '#ffffff');
      glMap.setPaintProperty(id, 'line-opacity', dark ? 0.6 : 0.8);
    }
  }
}

export function setRailVisibility(glMap, id, on) {
  for (const suffix of ['-casing', '']) {
    const layer = `rail-${id}${suffix}`;
    if (glMap.getLayer(layer)) glMap.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none');
  }
}

// Adds the three overlays to a Leaflet layers control.  Returns an object
// reporting which are switched on (the 3D view uses it).
export function addRailOverlays(map, layersControl) {
  const active = {};
  const listeners = [];
  let darkTheme = false;
  let gl = null;

  map.createPane('rail');
  map.getPane('rail').style.zIndex = 350; // above the base map, below shapes
  map.getPane('rail').style.pointerEvents = 'none';

  function ensureGl() {
    if (gl) return gl;
    if (!L.maplibreGL || !window.maplibregl) return null;
    gl = L.maplibreGL({
      pane: 'rail',
      interactive: false,
      attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      style: {
        version: 8,
        sources: { omt: { type: 'vector', url: VECTOR_TILES } },
        layers: railStyleLayers('omt', active),
      },
    });
    return gl;
  }

  let glReady = false;
  function applyVisibility() {
    const glMap = gl && gl.getMaplibreMap && gl.getMaplibreMap();
    if (!glMap || !glReady) return;
    for (const def of RAIL_LAYERS) setRailVisibility(glMap, def.id, !!active[def.id]);
    setRailTheme(glMap, darkTheme);
  }

  function update() {
    const any = Object.values(active).some(Boolean);
    const layer = ensureGl();
    if (layer) {
      if (any && !map.hasLayer(layer)) {
        map.addLayer(layer);
        const glMap = layer.getMaplibreMap();
        if (!glReady) {
          glMap.once('load', () => { glReady = true; applyVisibility(); });
        }
      }
      if (!any && map.hasLayer(layer)) map.removeLayer(layer);
      applyVisibility();
    }
    updateHint();
    refreshTransit();
    for (const fn of listeners) fn(active);
  }

  // ----- Pre-built route lines with official colours (major cities) -----
  map.createPane('transit');
  map.getPane('transit').style.zIndex = 360;
  map.getPane('transit').style.pointerEvents = 'none';
  const renderer = L.canvas({ pane: 'transit', padding: 0.3 });
  const transitGroups = Object.fromEntries(RAIL_LAYERS.map((d) => [d.id, L.layerGroup()]));
  const cityData = new Map(); // slug -> Promise<FeatureCollection>
  const drawnCities = new Set();
  let cityIndex = null;
  // A local data/transit folder wins when there is one; otherwise the data
  // comes from the repository's transit-data branch.
  let transitBase = new URL('data/transit/', document.baseURI).href;
  const indexPromise = fetch(`${transitBase}index.json`)
    .then((r) => {
      if (r.ok) return r;
      transitBase = TRANSIT_DATA;
      return fetch(`${transitBase}index.json`);
    })
    .then((r) => (r.ok ? r.json() : { cities: [] }))
    .then((j) => { cityIndex = j.cities || []; return cityIndex; })
    .catch(() => { cityIndex = []; return cityIndex; });

  // Rail routes in <slug>.json; bike and bus lanes in <slug>.lanes.json.
  function loadCity(slug, lanes = false) {
    const file = lanes ? `${slug}.lanes` : slug;
    if (!cityData.has(file)) {
      cityData.set(file, fetch(`${transitBase}${file}.json`)
        .then((r) => (r.ok ? r.json() : null)).catch(() => null));
    }
    return cityData.get(file);
  }
  const drawnLanes = new Set();

  const weights = { metro: 3, light: 2.5, heavy: 2.2, bike: 1.6, bus: 2.2 };
  async function refreshTransit() {
    await indexPromise;
    const z = map.getZoom();
    const view = map.getBounds().pad(0.2);
    for (const def of RAIL_LAYERS) {
      const group = transitGroups[def.id];
      const show = active[def.id] && z >= def.curatedMinZoom;
      if (show && !map.hasLayer(group)) group.addTo(map);
      if (!show && map.hasLayer(group)) group.remove();
    }
    if (!RAIL_LAYERS.some((d) => active[d.id] && z >= d.curatedMinZoom)) return;
    const wantRail = RAIL_LAYERS.some((d) => !d.lanes && active[d.id] && z >= d.curatedMinZoom);
    const wantLanes = RAIL_LAYERS.some((d) => d.lanes && active[d.id] && z >= d.curatedMinZoom);
    for (const city of cityIndex) {
      const [s, w, n, e] = city.bbox;
      if (!view.intersects([[s, w], [n, e]])) continue;
      const hasLanes = (city.modes || []).some((m) => m === 'bike' || m === 'bus');
      let lanes = false;
      if (wantLanes && hasLanes && !drawnLanes.has(city.slug)) { drawnLanes.add(city.slug); lanes = true; }
      else if (!wantRail || drawnCities.has(city.slug)) continue;
      else drawnCities.add(city.slug);
      const fc = await loadCity(city.slug, lanes);
      if (!fc) continue;
      // Lanes first, then heavy rail, so metro and light rail draw on top.
      const order = { bike: -2, bus: -1, heavy: 0, light: 1, metro: 2 };
      const feats = fc.features.slice().sort((a, b) => order[a.properties.m] - order[b.properties.m]);
      for (const f of feats) {
        const def = RAIL_LAYERS.find((d) => d.id === f.properties.m);
        if (!def) continue;
        const line = L.polyline(f.geometry.coordinates.map(([x, y]) => [y, x]), {
          renderer, color: safeColour(f.properties.c) || def.color, weight: weights[def.id], opacity: 0.95, interactive: false,
        });
        transitGroups[def.id].addLayer(line);
      }
      for (const fn of listeners) fn(active);
      if (lanes && wantRail && !drawnCities.has(city.slug)) { refreshTransit(); return; }
    }
  }
  map.on('moveend', refreshTransit);

  // Metro lines are only in the vector tiles at street-level zooms.
  const hint = L.control({ position: 'bottomleft' });
  hint.onAdd = () => {
    const div = L.DomUtil.create('div', 'rail-status');
    div.hidden = true;
    return div;
  };
  hint.addTo(map);
  function updateHint() {
    const el = hint.getContainer();
    const z = map.getZoom();
    const msgs = [];
    const inCity = (cityIndex || []).some((c) => map.getBounds().intersects([[c.bbox[0], c.bbox[1]], [c.bbox[2], c.bbox[3]]]));
    if ((active.bike || active.bus) && z < 12) msgs.push('Zoom in to see bike and bus lanes');
    if ((active.metro || active.light) && z < 10) msgs.push('Zoom in to see metro and light rail lines');
    else if (active.heavy && z < 7) msgs.push('Zoom in to see heavy rail lines');
    else if (active.metro && !inCity && z < 15) msgs.push('Outside the major cities, metro lines appear at street level');
    el.textContent = msgs.slice(0, 2).join(' · ');
    el.hidden = msgs.length === 0;
  }
  map.on('zoomend', updateHint);

  // Raster overlay of every railway, which works at all zoom levels.
  const orm = L.tileLayer('https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png', {
    subdomains: 'abc',
    maxZoom: 19,
    pane: 'rail',
    opacity: 0.9,
    attribution: 'Railways: <a href="https://www.openrailwaymap.org/" target="_blank">OpenRailwayMap</a> (CC-BY-SA)',
  });
  layersControl.addOverlay(orm, '<span class="swatch swatch-multi"></span>All railways (OpenRailwayMap)');

  for (const def of RAIL_LAYERS) {
    const proxy = L.layerGroup();
    proxy.on('add', () => { active[def.id] = true; update(); });
    proxy.on('remove', () => { active[def.id] = false; update(); });
    layersControl.addOverlay(proxy, `<span class="swatch" style="background:${def.color}"></span>${def.name}`);
  }
  // Loaded route lines, as GeoJSON features, for the 3D view.
  async function features() {
    const out = [];
    for (const slug of drawnCities) {
      const fc = await loadCity(slug);
      if (fc) out.push(...fc.features);
    }
    for (const slug of drawnLanes) {
      const fc = await loadCity(slug, true);
      if (fc) out.push(...fc.features);
    }
    return out;
  }
  function setDark(dark) { darkTheme = dark; applyVisibility(); }
  return { active, onChange: (fn) => listeners.push(fn), features, setDark };
}
