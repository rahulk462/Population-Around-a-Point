// Rail line overlays drawn from OpenStreetMap through the Overpass API.
//
// Lines are fetched for the area on screen (plus a margin) when an overlay is
// switched on and whenever the map moves outside the area already loaded.

const L = window.L;
const OVERPASS = 'https://overpass-api.de/api/interpreter';

export const RAIL_LAYERS = [
  {
    name: 'Metro / subway',
    color: '#d6336c',
    weight: 3,
    minZoom: 8,
    query: 'way["railway"="subway"]',
  },
  {
    name: 'Heavy rail (commuter and intercity)',
    color: '#343a40',
    weight: 2.5,
    minZoom: 8,
    // Passenger and mixed main lines; leaves out sidings, yards and freight spurs.
    query: 'way["railway"="rail"]["usage"~"^(main|branch)$"][!"service"]',
  },
  {
    name: 'Light rail and tram',
    color: '#0c8a64',
    weight: 2.5,
    minZoom: 9,
    query: 'way["railway"~"^(light_rail|tram)$"]',
  },
];

export function addRailOverlays(map, layersControl) {
  map.createPane('rail');
  map.getPane('rail').style.zIndex = 350; // above the base map, below shapes
  const renderer = L.canvas({ pane: 'rail' });

  const status = L.control({ position: 'bottomleft' });
  status.onAdd = () => {
    const div = L.DomUtil.create('div', 'rail-status');
    div.hidden = true;
    return div;
  };
  status.addTo(map);
  const statusEl = status.getContainer();
  const messages = new Map();
  const showStatus = (key, text) => {
    if (text) messages.set(key, text); else messages.delete(key);
    statusEl.textContent = [...messages.values()].join(' · ');
    statusEl.hidden = messages.size === 0;
  };

  for (const def of RAIL_LAYERS) {
    const group = L.layerGroup();
    let loaded = null; // L.LatLngBounds already fetched
    let inflight = null;
    let seen = new Set();

    async function refresh() {
      if (!map.hasLayer(group)) { showStatus(def.name, null); return; }
      if (map.getZoom() < def.minZoom) {
        showStatus(def.name, `Zoom in to see ${def.name.toLowerCase()}`);
        return;
      }
      const view = map.getBounds();
      if (loaded && loaded.contains(view)) { showStatus(def.name, null); return; }
      const want = view.pad(0.4);
      const s = Math.max(want.getSouth(), -85), n = Math.min(want.getNorth(), 85);
      const w = Math.max(want.getWest(), -180), e = Math.min(want.getEast(), 180);
      const q = `[out:json][timeout:25];${def.query}(${s},${w},${n},${e});out geom;`;
      if (inflight) inflight.abort();
      const ctrl = new AbortController();
      inflight = ctrl;
      showStatus(def.name, `Loading ${def.name.toLowerCase()}…`);
      try {
        const res = await fetch(OVERPASS, {
          method: 'POST',
          body: new URLSearchParams({ data: q }),
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(res.status === 429 || res.status === 504 ? 'busy' : `HTTP ${res.status}`);
        const json = await res.json();
        for (const el of json.elements || []) {
          if (seen.has(el.id) || !el.geometry) continue;
          seen.add(el.id);
          L.polyline(el.geometry.map((p) => [p.lat, p.lon]), {
            color: def.color, weight: def.weight, opacity: 0.9, renderer, interactive: false,
          }).addTo(group);
        }
        // Too many lines slow the map down; start afresh when it gets large.
        if (seen.size > 20000) { group.clearLayers(); seen = new Set(); loaded = null; }
        loaded = L.latLngBounds([s, w], [n, e]);
        showStatus(def.name, null);
      } catch (err) {
        if (err.name === 'AbortError') return;
        showStatus(def.name, err.message === 'busy'
          ? 'The rail data service is busy; move the map to try again'
          : `Could not load ${def.name.toLowerCase()}`);
      } finally {
        if (inflight === ctrl) inflight = null;
      }
    }

    let timer = null;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 400); };
    map.on('moveend', schedule);
    const credit = 'Rail lines &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
    group.on('add', () => { map.attributionControl.addAttribution(credit); schedule(); });
    group.on('remove', () => {
      map.attributionControl.removeAttribution(credit);
      if (inflight) inflight.abort();
      showStatus(def.name, null);
    });
    layersControl.addOverlay(group, `<span class="swatch" style="background:${def.color}"></span>${def.name}`);
  }
}
