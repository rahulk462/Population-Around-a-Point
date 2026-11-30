// Street-level photos from Mapillary.
//
// "Street view" mode shows where Mapillary has photos (green lines and dots)
// and opens the nearest photo when you click the map.  Needs a Mapillary
// client token in site/config.js.

import { MAPILLARY_TOKEN } from '../config.js';

const L = window.L;
const MLY_JS = 'https://cdn.jsdelivr.net/npm/mapillary-js@4.1.2/dist/mapillary.js';
const MLY_CSS = 'https://cdn.jsdelivr.net/npm/mapillary-js@4.1.2/dist/mapillary.css';
const COVERAGE = 'https://tiles.mapillary.com/maps/vtp/mly1_public/2/{z}/{x}/{y}?access_token=';
const GREEN = '#05cb63';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(s);
  });
}

export function setupStreetView({ map, panel, onToggle }) {
  const token = (MAPILLARY_TOKEN || '').trim();
  let on = false;
  let viewer = null;
  let libs = null;
  let coverage = null;
  const marker = L.circleMarker([0, 0], {
    radius: 7, color: '#fff', weight: 2, fillColor: GREEN, fillOpacity: 1, interactive: false,
  });

  const button = L.control({ position: 'topleft' });
  button.onAdd = () => {
    const b = L.DomUtil.create('button', 'view3d-toggle streetview-toggle');
    b.type = 'button';
    b.textContent = 'Street view';
    b.title = 'Click the map to see street-level photos (Mapillary)';
    L.DomEvent.disableClickPropagation(b);
    b.addEventListener('click', () => (on ? disable() : enable()));
    return b;
  };
  button.addTo(map);

  const status = L.control({ position: 'bottomleft' });
  status.onAdd = () => {
    const d = L.DomUtil.create('div', 'rail-status');
    d.hidden = true;
    return d;
  };
  status.addTo(map);
  const say = (text) => {
    const el = status.getContainer();
    el.textContent = text || '';
    el.hidden = !text;
  };

  const closeBtn = panel.querySelector('.streetview-close');
  closeBtn.addEventListener('click', () => closePanel());

  function ensureLibs() {
    if (!libs) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = MLY_CSS;
      document.head.appendChild(css);
      libs = loadScript(MLY_JS);
    }
    return libs;
  }

  function coverageLayer() {
    if (coverage || !L.maplibreGL) return coverage;
    coverage = L.maplibreGL({
      interactive: false,
      attribution: 'Street photos &copy; <a href="https://www.mapillary.com" target="_blank">Mapillary</a>',
      style: {
        version: 8,
        sources: {
          mly: { type: 'vector', tiles: [COVERAGE + encodeURIComponent(token)], minzoom: 6, maxzoom: 14 },
        },
        layers: [
          { id: 'seq', type: 'line', source: 'mly', 'source-layer': 'sequence', paint: { 'line-color': GREEN, 'line-width': 2, 'line-opacity': 0.7 } },
          { id: 'img', type: 'circle', source: 'mly', 'source-layer': 'image', minzoom: 15, paint: { 'circle-color': GREEN, 'circle-radius': 3, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } },
        ],
      },
    });
    return coverage;
  }

  function enable() {
    if (!token) {
      say('Street view needs a Mapillary client token in site/config.js (see the README).');
      setTimeout(() => say(''), 6000);
      return;
    }
    on = true;
    button.getContainer().classList.add('active');
    map.getContainer().classList.add('streetview-mode');
    const layer = coverageLayer();
    if (layer) map.addLayer(layer);
    say('Click a green line to see street-level photos there.');
    ensureLibs().catch((e) => say(e.message));
    onToggle && onToggle(true);
  }

  function disable() {
    on = false;
    button.getContainer().classList.remove('active');
    map.getContainer().classList.remove('streetview-mode');
    if (coverage && map.hasLayer(coverage)) map.removeLayer(coverage);
    say('');
    closePanel();
    onToggle && onToggle(false);
  }

  function closePanel() {
    panel.hidden = true;
    marker.remove();
    map.invalidateSize();
  }

  async function nearestImage(latlng) {
    // Search a box about 60 pixels across around the click.
    const p = map.latLngToContainerPoint(latlng);
    const a = map.containerPointToLatLng([p.x - 30, p.y + 30]);
    const b = map.containerPointToLatLng([p.x + 30, p.y - 30]);
    const pad = 0.0005;
    const bbox = [Math.min(a.lng, b.lng) - pad, Math.min(a.lat, b.lat) - pad, Math.max(a.lng, b.lng) + pad, Math.max(a.lat, b.lat) + pad];
    const url = `https://graph.mapillary.com/images?access_token=${encodeURIComponent(token)}&fields=id,computed_geometry,geometry&bbox=${bbox.map((v) => v.toFixed(6)).join(',')}&limit=50`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Mapillary search failed (${res.status})`);
    const json = await res.json();
    let best = null, bestD = Infinity;
    for (const img of json.data || []) {
      const g = img.computed_geometry || img.geometry;
      if (!g) continue;
      const d = latlng.distanceTo([g.coordinates[1], g.coordinates[0]]);
      if (d < bestD) { bestD = d; best = img.id; }
    }
    return best;
  }

  async function open(latlng) {
    say('Looking for photos…');
    try {
      const id = await nearestImage(latlng);
      if (!id) { say('No street photos here. Try clicking on a green line.'); return; }
      await ensureLibs();
      panel.hidden = false;
      map.invalidateSize();
      if (!viewer) {
        viewer = new window.mapillary.Viewer({
          accessToken: token,
          container: panel.querySelector('.streetview-viewer'),
          imageId: id,
          component: { cover: false },
        });
        viewer.on('image', (ev) => {
          const ll = ev.image && ev.image.lngLat;
          if (ll) marker.setLatLng([ll.lat, ll.lng]).addTo(map);
        });
      } else {
        viewer.resize();
        await viewer.moveTo(id);
      }
      say('');
    } catch (err) {
      say(err.message || String(err));
    }
  }

  map.on('click', (ev) => { if (on) open(ev.latlng); });
  return { isOn: () => on };
}
