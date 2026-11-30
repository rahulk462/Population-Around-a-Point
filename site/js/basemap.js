// Vector base maps (OpenFreeMap) with roads toned down so rail lines and
// shapes stand out.

export const STYLE_URLS = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const ROAD_COLOURS = {
  light: { fill: '#fdfcfa', casing: '#d8d3ca' },
  dark: { fill: '#343a44', casing: '#262b33' },
};

// Make motorways and main roads quiet: pale (or dark) and thinner-looking,
// without hiding them.
export function muteRoads(glMap, theme) {
  const c = ROAD_COLOURS[theme] || ROAD_COLOURS.light;
  for (const layer of glMap.getStyle().layers) {
    if (layer['source-layer'] !== 'transportation' || layer.type !== 'line') continue;
    const id = layer.id;
    if (/rail|transit|ferry|aerialway|path|pedestrian|pier/.test(id)) continue;
    const major = /motorway|trunk|primary|major/.test(id);
    const casing = /casing/.test(id);
    try {
      if (major) glMap.setPaintProperty(id, 'line-color', casing ? c.casing : c.fill);
      glMap.setPaintProperty(id, 'line-opacity', casing ? 0.6 : 0.75);
    } catch (e) { /* layer without these properties */ }
  }
}

export function vectorBase(theme) {
  const L = window.L;
  if (!L.maplibreGL) return null;
  const layer = L.maplibreGL({
    style: STYLE_URLS[theme],
    interactive: false,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  layer.on('add', () => {
    const gl = layer.getMaplibreMap();
    const apply = () => muteRoads(gl, theme);
    if (gl.isStyleLoaded()) apply(); else gl.once('load', apply);
  });
  return layer;
}
