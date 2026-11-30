// Landmarks overlay: well-known places (sights, museums, stadiums, parks...)
// as coloured badges with labels, from OpenStreetMap points of interest in
// the OpenFreeMap vector tiles.  Lower "rank" means more important, so the
// most notable places win when labels would overlap.

import { VECTOR_TILES } from './rail.js';

const L = window.L;
const SPRITE = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

// [colour, OpenMapTiles POI classes]
const CATEGORIES = [
  ['#e8590c', ['attraction', 'monument', 'castle', 'lighthouse', 'amusement_park']], // sights
  ['#ae3ec9', ['museum', 'art_gallery', 'theatre', 'music']], // culture
  ['#1c7ed6', ['stadium', 'aquarium']], // venues
  ['#2f9e44', ['park', 'zoo', 'garden']], // parks
];
const CLASSES = CATEGORIES.flatMap(([, cls]) => cls);

const colourExpr = ['match', ['get', 'class'], ...CATEGORIES.flatMap(([c, cls]) => [cls, c]), '#868e96'];
const nameExpr = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];

export function landmarkLayers(source) {
  const filter = ['all',
    ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
    ['match', ['get', 'class'], CLASSES, true, false],
    ['has', 'name'],
    // Fewer, more important places when zoomed out.
    ['<=', ['get', 'rank'], ['step', ['zoom'], 10, 14, 25, 15, 45, 16, 100]],
  ];
  return [
    {
      id: 'landmark-badge',
      type: 'symbol',
      source,
      'source-layer': 'poi',
      filter,
      layout: {
        'icon-image': ['match', ['get', 'class'], CLASSES, ['get', 'class'], 'star'],
        'icon-size': 1.05,
        'icon-allow-overlap': false,
        'symbol-sort-key': ['get', 'rank'],
        'text-field': nameExpr,
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 17, 13],
        'text-max-width': 8,
        'text-anchor': 'top',
        'text-offset': [0, 0.9],
        'text-optional': true,
      },
      paint: {
        'icon-halo-color': '#ffffff',
        'text-color': colourExpr,
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.6,
      },
    },
  ];
}

export function addLandmarks(map, layersControl) {
  map.createPane('landmarks');
  map.getPane('landmarks').style.zIndex = 450; // above shapes, below markers
  map.getPane('landmarks').style.pointerEvents = 'none';
  if (!L.maplibreGL) return;
  const layer = L.maplibreGL({
    pane: 'landmarks',
    interactive: false,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    style: {
      version: 8,
      sprite: SPRITE,
      glyphs: GLYPHS,
      sources: { omt: { type: 'vector', url: VECTOR_TILES } },
      layers: [
        ...landmarkLayers('omt'),
      ],
    },
  });
  layersControl.addOverlay(layer, '<span class="swatch swatch-landmark"></span>Landmarks');
  return layer;
}
