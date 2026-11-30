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

export function setup3D({ map, container, getShape, rail, colour, landmarksOn, isDark }) {
  const L = window.L;
  let glMap = null;
  let on = false;
  let loaded = false;
  let styleName = null;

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
  hint.textContent = 'Right-drag or Ctrl-drag to tilt and turn. Buildings appear where OpenStreetMap has them.';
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
    addLandmarkModels(glMap, '3d-landmark-badge').catch((e) => console.warn('3D landmark models:', e.message));
    glMap.addLayer({ id: 'shape-fill', type: 'fill', source: 'shape', paint: { 'fill-color': colour(), 'fill-opacity': 0.12 } });
    glMap.addLayer({ id: 'shape-line', type: 'line', source: 'shape', paint: { 'line-color': colour(), 'line-width': 3 } });
    loaded = true;
    refresh();
  }

  function enter() {
    if (!window.maplibregl) {
      alertBox('The 3D view could not load (MapLibre GL is unavailable in this browser).');
      return;
    }
    on = true;
    container.hidden = false;
    map.getContainer().classList.add('hidden-for-3d');
    const c = map.getCenter();
    // Leaflet uses 256-pixel tiles and MapLibre 512, hence the -1.
    const zoom = Math.max(map.getZoom() - 1, MIN_3D_ZOOM);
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
        pitch: 60,
        bearing: -20,
        maxPitch: 80,
        attributionControl: { compact: true },
      });
      glMap.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
      glMap.on('load', addOverlays);
      glMap.on('error', (e) => console.warn('3D view:', e && e.error && e.error.message));
    } else {
      glMap.resize();
      glMap.jumpTo({ center: [c.lng, c.lat], zoom, pitch: Math.max(glMap.getPitch(), 45) });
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
  }

  async function refresh() {
    if (!glMap || !loaded || !on) return;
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
  return { refresh, isOn: () => on, exit, glMap: () => glMap };
}
