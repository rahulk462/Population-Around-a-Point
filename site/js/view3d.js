// A tilted 3D view of the area on screen, with buildings extruded to their
// heights from OpenStreetMap (OpenFreeMap "Liberty" style, MapLibre GL).
// Buildings show where OpenStreetMap has them, which covers most cities.

import { railStyleLayers, RAIL_LAYERS, setRailVisibility } from './rail.js';

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const MIN_3D_ZOOM = 14.5; // MapLibre zoom at which buildings are clear

export function setup3D({ map, container, getShape, rail, colour }) {
  const L = window.L;
  let glMap = null;
  let on = false;
  let loaded = false;

  const button = L.control({ position: 'topleft' });
  button.onAdd = () => {
    const b = L.DomUtil.create('button', 'view3d-toggle');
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

  function addOverlays() {
    glMap.addSource('shape', { type: 'geojson', data: shapeData() });
    // Rail lines from the same tiles, matching the 2D toggles.
    for (const layer of railStyleLayers('openmaptiles', rail.active)) glMap.addLayer(layer);
    glMap.addLayer({ id: 'shape-fill', type: 'fill', source: 'shape', paint: { 'fill-color': colour(), 'fill-opacity': 0.12 } });
    glMap.addLayer({ id: 'shape-line', type: 'line', source: 'shape', paint: { 'line-color': colour(), 'line-width': 3 } });
    loaded = true;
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
    if (!glMap) {
      glMap = new window.maplibregl.Map({
        container: container.querySelector('.view3d-map'),
        style: STYLE,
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

  function refresh() {
    if (!glMap || !loaded) return;
    glMap.getSource('shape').setData(shapeData());
    glMap.setPaintProperty('shape-fill', 'fill-color', colour());
    glMap.setPaintProperty('shape-line', 'line-color', colour());
    for (const def of RAIL_LAYERS) setRailVisibility(glMap, def.id, !!rail.active[def.id]);
  }

  function alertBox(text) {
    hint.textContent = text;
  }

  rail.onChange(() => refresh());
  return { refresh, isOn: () => on, exit };
}
