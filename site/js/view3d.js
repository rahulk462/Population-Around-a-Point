// A tilted 3D view of the area on screen, with buildings extruded to their
// heights from OpenStreetMap (OpenFreeMap "Liberty" style, MapLibre GL).
// Buildings show where OpenStreetMap has them, which covers most cities.

import { railStyleLayers, RAIL_LAYERS, setRailTheme, setRailVisibility } from './rail.js';
import { landmarkLayers } from './landmarks.js';
import { muteRoads } from './basemap.js';
import { addLandmarkModels } from './models3d.js';

const STYLES = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};
const MIN_3D_ZOOM = 14.5; // MapLibre zoom at which buildings are clear

export function setup3D({ map, container, getShape, rail, colour, landmarksOn, isDark, getCells, layersControl }) {
  const L = window.L;
  let glMap = null;
  let on = false;
  let loaded = false;
  let styleName = null;
  let spikesOn = false;
  const styleHooks = [], exitHooks = [];

  const button = L.control({ position: 'topleft' });
  button.onAdd = () => {
    const b = L.DomUtil.create('button', 'view3d-toggle view3d-button');
    b.type = 'button';
    b.textContent = '3D';
    b.title = 'Show a 3D view with buildings';
    L.DomEvent.disableClickPropagation(b);
    b.addEventListener('click', () => (on ? exit() : enter()));
    return b;
  };
  button.addTo(map);

  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'view3d-back';
  back.textContent = 'Back to 2D map';
  back.addEventListener('click', () => exit());
  const hint = document.createElement('div');
  hint.className = 'view3d-hint';
  const HINT = 'Right-drag or Ctrl-drag to tilt and turn. Buildings appear where OpenStreetMap has them.';
  hint.textContent = HINT;
  container.append(back, hint);

  function shapeData() {
    const ring = getShape();
    const features = [];
    if (ring && ring.length >= 3) {
      const coords = ring.map(([lng, lat]) => [lng, lat]);
      coords.push(coords[0]);
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [coords] } });
    }
    return { type: 'FeatureCollection', features };
  }

  const FALLBACK = Object.fromEntries(RAIL_LAYERS.map((d) => [d.id, d.color]));

  function addOverlays() {
    const dark = styleName === 'dark';
    muteRoads(glMap, styleName);
    // The dark style has flat buildings only, so add 3D ones.
    if (!glMap.getLayer('building-3d')) {
      if (glMap.getLayer('building')) glMap.setLayoutProperty('building', 'visibility', 'none');
      glMap.addLayer({
        id: 'building-3d-custom', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 13,
        filter: ['!', ['has', 'hide_3d']],
        paint: {
          'fill-extrusion-color': dark ? '#3b4252' : '#d9d4cc',
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.9,
        },
      });
    }
    glMap.addSource('shape', { type: 'geojson', data: shapeData() });
    glMap.addSource('transit', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    // Rail lines from the vector tiles, matching the 2D toggles.
    for (const layer of railStyleLayers('openmaptiles', rail.active)) glMap.addLayer(layer);
    setRailTheme(glMap, dark);
    // Coloured route lines for major cities.
    for (const def of RAIL_LAYERS) {
      glMap.addLayer({
        id: `transit-${def.id}`, type: 'line', source: 'transit',
        filter: ['==', ['get', 'm'], def.id],
        layout: { visibility: rail.active[def.id] ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['to-color', ['coalesce', ['get', 'c'], FALLBACK[def.id]], FALLBACK[def.id]],
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 4, 17, 7],
        },
      });
    }
    // Landmarks on top, with halos to suit the style.
    for (const layer of landmarkLayers('openmaptiles')) {
      layer.id = `3d-${layer.id}`;
      layer.layout.visibility = landmarksOn() ? 'visible' : 'none';
      if (dark) layer.paint['text-halo-color'] = '#1d2330';
      glMap.addLayer(layer);
    }
    // 3D models of famous landmarks, under the labels.
    // Population spikes: one column per grid cell, height and colour by density.
    glMap.addSource('spikes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    glMap.addLayer({
      id: 'spikes', type: 'fill-extrusion', source: 'spikes',
      layout: { visibility: spikesOn ? 'visible' : 'none' },
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['get', 't'],
          0, '#fde68a', 0.25, '#fb923c', 0.5, '#ef4444', 0.75, '#be185d', 1, '#581c87'],
        'fill-extrusion-height': ['get', 'h'],
        'fill-extrusion-opacity': 0.92,
      },
    }, glMap.getLayer('3d-landmark-badge') ? '3d-landmark-badge' : undefined);
    glMap.on('moveend', () => scheduleSpikes());
    glMap.on('click', 'spikes', (ev) => {
      const f = ev.features && ev.features[0];
      if (!f) return;
      const { d, p } = f.properties;
      new window.maplibregl.Popup({ closeButton: false })
        .setLngLat(ev.lngLat)
        .setHTML(`<strong>${Number(d).toLocaleString('en')}</strong> people per km² (${Math.round(d * 2.589988).toLocaleString('en')} per sq mi)<br>${Number(p).toLocaleString('en')} people in this cell`)
        .addTo(glMap);
    });
    glMap.on('mouseenter', 'spikes', () => { glMap.getCanvas().style.cursor = 'pointer'; });
    glMap.on('mouseleave', 'spikes', () => { glMap.getCanvas().style.cursor = ''; });
    addLandmarkModels(glMap, '3d-landmark-badge').catch((e) => console.warn('3D landmark models:', e.message));
    glMap.addLayer({ id: 'shape-fill', type: 'fill', source: 'shape', paint: { 'fill-color': colour(), 'fill-opacity': 0.12 } });
    glMap.addLayer({ id: 'shape-line', type: 'line', source: 'shape', paint: { 'line-color': colour(), 'line-width': 3 } });
    loaded = true;
    for (const fn of styleHooks) fn(glMap, styleName);
    refresh();
  }

  // place: optional { center: [lng, lat], zoom, pitch, bearing } to open at.
  function enter(place) {
    if (!window.maplibregl) {
      alertBox('The 3D view could not load (MapLibre GL is unavailable in this browser).');
      return;
    }
    on = true;
    container.hidden = false;
    map.getContainer().classList.add('hidden-for-3d');
    if (place && place.center) map.setView([place.center[1], place.center[0]], Math.round(place.zoom + 1), { animate: false });
    const c = place && place.center ? { lng: place.center[0], lat: place.center[1] } : map.getCenter();
    // Leaflet uses 256-pixel tiles and MapLibre 512, hence the -1.
    const zoom = place && place.zoom ? place.zoom : Math.max(map.getZoom() - 1, spikesOn ? 2 : MIN_3D_ZOOM);
    const pitch = place && place.pitch ? place.pitch : 60, bearing = place && place.bearing !== undefined ? place.bearing : -20;
    const wantStyle = isDark() ? 'dark' : 'light';
    if (glMap && styleName !== wantStyle) {
      // Switch styles by starting a fresh map.
      glMap.remove();
      glMap = null;
      loaded = false;
    }
    if (!glMap) {
      styleName = wantStyle;
      container.classList.toggle('dark', wantStyle === 'dark');
      glMap = new window.maplibregl.Map({
        container: container.querySelector('.view3d-map'),
        style: STYLES[wantStyle],
        center: [c.lng, c.lat],
        zoom,
        pitch,
        bearing,
        maxPitch: 80,
        attributionControl: { compact: true },
      });
      glMap.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
      glMap.on('load', addOverlays);
      glMap.on('error', (e) => console.warn('3D view:', e && e.error && e.error.message));
    } else {
      glMap.resize();
      glMap.jumpTo(place ? { center: [c.lng, c.lat], zoom, pitch, bearing } : { center: [c.lng, c.lat], zoom, pitch: Math.max(glMap.getPitch(), 45) });
      refresh();
    }
    button.getContainer().classList.add('active');
  }

  function exit() {
    if (!on) return;
    on = false;
    container.hidden = true;
    map.getContainer().classList.remove('hidden-for-3d');
    if (glMap) {
      const c = glMap.getCenter();
      map.setView([c.lat, c.lng], Math.round(glMap.getZoom() + 1), { animate: false });
    }
    map.invalidateSize();
    button.getContainer().classList.remove('active');
    for (const fn of exitHooks) fn();
  }

  // ---- Population spikes -------------------------------------------------
  let spikeTimer = null, spikeToken = 0;
  function scheduleSpikes() {
    clearTimeout(spikeTimer);
    spikeTimer = setTimeout(updateSpikes, 250);
  }
  async function updateSpikes() {
    if (!glMap || !loaded) return;
    glMap.setLayoutProperty('spikes', 'visibility', spikesOn ? 'visible' : 'none');
    if (!spikesOn || !on) return;
    const token = ++spikeToken;
    const b = glMap.getBounds();
    let s = Math.max(b.getSouth(), -85), n = Math.min(b.getNorth(), 85);
    let w = b.getWest(), e = b.getEast();
    if (e - w > 360) { w = -180; e = 180; }
    // A tilted view reaches the horizon, so keep to a box around the centre
    // (wider when zoomed out); that lets close views use the 100 m grid.
    const c = glMap.getCenter();
    const halfKm = (40000 / 2 ** glMap.getZoom()) * 1.6;
    const dLat = halfKm / 111.195, dLon = dLat / Math.max(Math.cos((c.lat * Math.PI) / 180), 0.05);
    s = Math.max(s, c.lat - dLat); n = Math.min(n, c.lat + dLat);
    w = Math.max(w, c.lng - dLon); e = Math.min(e, c.lng + dLon);
    const ring = [[w, s], [e, s], [e, n], [w, n]];
    let cells;
    try { cells = await getCells(ring, 40000); } catch (err) { console.warn('spikes:', err.message); return; }
    if (token !== spikeToken || !glMap) return;
    let max = 0;
    const dens = cells.pop.map((p, i) => {
      const a = cells.land[i] > 0.05 * cells.area[i] ? cells.land[i] : cells.area[i];
      const d = a > 0 ? p / a : 0;
      if (d > max) max = d;
      return d;
    });
    // Fixed scale, the same at every zoom: 1 m of height per 200 people per
    // km², so 100,000 per km² stands 500 m tall.  Colour is density on a log
    // scale from 20 to 100,000 per km².
    const lo = Math.log10(20), span = Math.log10(100000) - lo;
    const hx = (cells.dx / 2) * 0.82, hy = (cells.dy / 2) * 0.82;
    const features = [];
    for (let i = 0; i < dens.length; i++) {
      const d = dens[i];
      if (!(d > 1)) continue;
      const x = cells.lon[i], y = cells.lat[i];
      features.push({
        type: 'Feature',
        properties: { h: d / 200, t: Math.min(1, Math.max(0, (Math.log10(d) - lo) / span)), d: Math.round(d), p: Math.round(cells.pop[i]) },
        geometry: { type: 'Polygon', coordinates: [[[x - hx, y - hy], [x + hx, y - hy], [x + hx, y + hy], [x - hx, y + hy], [x - hx, y - hy]]] },
      });
    }
    glMap.getSource('spikes').setData({ type: 'FeatureCollection', features });
    hint.textContent = `Population spikes on ${cells.resolution} cells. Height: 500 m per 100,000 people per km² of land, the same at every zoom. Densest here: ${Math.round(max).toLocaleString('en')} per km². Click a column for its numbers.`;
  }
  const spikesButton = document.createElement('button');
  spikesButton.type = 'button';
  spikesButton.className = 'view3d-spikes';
  container.append(spikesButton);
  const syncSpikesButton = () => { spikesButton.textContent = spikesOn ? 'Hide population spikes' : 'Show population spikes'; };
  syncSpikesButton();
  if (layersControl) {
    const proxy = L.layerGroup();
    spikesButton.addEventListener('click', () => (map.hasLayer(proxy) ? map.removeLayer(proxy) : map.addLayer(proxy)));
    proxy.on('add', () => { spikesOn = true; if (!on) enter(); else { glMap.jumpTo({ pitch: Math.max(glMap.getPitch(), 50) }); updateSpikes(); } });
    proxy.on('remove', () => { spikesOn = false; updateSpikes(); hint.textContent = HINT; syncSpikesButton(); });
    proxy.on('add', syncSpikesButton);
    layersControl.addOverlay(proxy, '<span class="swatch swatch-spikes"></span>Population spikes (3D)');
  }

  async function refresh() {
    if (!glMap || !loaded || !on) return;
    updateSpikes();
    glMap.getSource('shape').setData(shapeData());
    glMap.setPaintProperty('shape-fill', 'fill-color', colour());
    glMap.setPaintProperty('shape-line', 'line-color', colour());
    for (const def of RAIL_LAYERS) {
      setRailVisibility(glMap, def.id, !!rail.active[def.id]);
      glMap.setLayoutProperty(`transit-${def.id}`, 'visibility', rail.active[def.id] ? 'visible' : 'none');
    }
    for (const layer of landmarkLayers('openmaptiles')) {
      glMap.setLayoutProperty(`3d-${layer.id}`, 'visibility', landmarksOn() ? 'visible' : 'none');
    }
    const feats = await rail.features();
    if (glMap && loaded) glMap.getSource('transit').setData({ type: 'FeatureCollection', features: feats });
  }

  function alertBox(text) {
    hint.textContent = text;
  }

  rail.onChange(() => refresh());
  // Other modules add their own layers: fn(glMap, styleName) runs each time
  // a map style finishes loading (and now, if one has).
  function onStyle(fn) {
    styleHooks.push(fn);
    if (glMap && loaded) fn(glMap, styleName);
  }
  const onExit = (fn) => exitHooks.push(fn);
  const isLoaded = () => !!glMap && loaded;
  return { refresh, isOn: () => on, enter, exit, glMap: () => glMap, onStyle, onExit, isLoaded, container, styleName: () => styleName };
}
