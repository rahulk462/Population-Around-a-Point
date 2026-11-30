// Rail line overlays, drawn from OpenStreetMap vector tiles (OpenFreeMap,
// OpenMapTiles schema) with MapLibre GL on top of the Leaflet map.
//
// The three overlays share one MapLibre layer; each switches its own style
// layers on and off.

const L = window.L;

export const VECTOR_TILES = 'https://tiles.openfreemap.org/planet';

const lineWidth = (base) => ['interpolate', ['linear'], ['zoom'], 8, base * 0.5, 12, base, 16, base * 1.6];

export const RAIL_LAYERS = [
  {
    id: 'metro',
    name: 'Metro / subway',
    color: '#d6336c',
    filter: ['all', ['==', ['get', 'class'], 'transit'], ['match', ['get', 'subclass'], ['subway', 'monorail'], true, false]],
    width: 2.2,
  },
  {
    id: 'heavy',
    name: 'Heavy rail (commuter and intercity)',
    color: '#343a40',
    // Main lines only: no sidings, yards, spurs or crossovers.
    filter: ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']],
      ['match', ['get', 'subclass'], ['rail', 'narrow_gauge'], true, false]],
    width: 1.8,
  },
  {
    id: 'light',
    name: 'Light rail and tram',
    color: '#0c8a64',
    filter: ['all', ['==', ['get', 'class'], 'transit'], ['match', ['get', 'subclass'], ['light_rail', 'tram'], true, false]],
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
    for (const fn of listeners) fn(active);
  }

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
    if (active.metro && z < 15) msgs.push('Zoom in to street level to see metro lines, or turn on "All railways"');
    else if ((active.heavy || active.light) && z < 10) msgs.push('Zoom in to see rail lines');
    el.textContent = msgs.join(' · ');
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
  return { active, onChange: (fn) => listeners.push(fn) };
}
