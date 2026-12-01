// Buildings over time: a city's buildings in 3D, filtered by the year each
// was built, with a slider that runs from the oldest recorded building to
// today.  Only cities that publish construction years for every building
// have it (see popradius/build_buildings.py); the tiles live on the
// history-data branch next to the population grids.

const OSM_BUILDINGS = ['building', 'building-3d', 'building-3d-custom', 'landmark-models'];
const RECENT = 8; // buildings this many years old or less are highlighted

export function setupBuildingsTime({ view3d, section, dataBase }) {
  const box = document.createElement('div');
  box.className = 'buildings-time';
  box.innerHTML = `
    <h3>Buildings over time</h3>
    <p class="hint small">Watch a city being built, in 3D, from the oldest recorded building to today. Only cities that publish the year every building was built.</p>
    <div class="bt-cities" id="bt-cities"><span class="hint small">Loading cities…</span></div>`;
  section.append(box);

  const bar = document.createElement('div');
  bar.className = 'bt-bar';
  bar.hidden = true;
  bar.innerHTML = `
    <div class="bt-row">
      <button type="button" class="bt-play" aria-label="Play">▶</button>
      <input type="range" class="bt-year" step="1" aria-label="Year">
      <output class="bt-label"></output>
      <button type="button" class="bt-close" aria-label="Stop showing buildings by year">✕</button>
    </div>
    <div class="bt-legend"><span class="bt-swatch bt-new"></span>built in the last ${RECENT} years <span class="bt-swatch bt-old"></span>older (darker is older)</div>
    <div class="bt-note"></div>`;
  view3d.container.append(bar);
  const q = (s) => bar.querySelector(s);
  const slider = q('.bt-year'), label = q('.bt-label'), playBtn = q('.bt-play');

  let index = null, city = null, slug = null, base = null, playing = null;

  (async () => {
    try {
      base = await dataBase();
      const r = await fetch(`${base}buildings/index.json`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      index = (await r.json()).cities;
    } catch (e) {
      box.querySelector('#bt-cities').innerHTML = '<span class="hint small">The buildings data is not available yet. It is still being built; try again later.</span>';
      return;
    }
    const list = box.querySelector('#bt-cities');
    list.textContent = '';
    for (const [s, c] of Object.entries(index)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'secondary';
      b.textContent = `${c.name} (${c.minYear}–${c.maxYear})`;
      b.addEventListener('click', () => start(s));
      list.append(b);
    }
  })();

  const year = () => Number(slider.value);

  function filter(y) {
    return y >= city.maxYear ? ['all'] : ['all', ['>', ['get', 'y'], 0], ['<=', ['get', 'y'], y]];
  }
  function colourExpr(y, dark) {
    const old = dark
      ? ['interpolate', ['linear'], ['get', 'y'], 1650, '#4a3b2c', 1900, '#5b5248', 1960, '#5c6270', 2010, '#7a8496']
      : ['interpolate', ['linear'], ['get', 'y'], 1650, '#6b4a2b', 1900, '#a48a6e', 1960, '#c8c0b5', 2010, '#e6e2dc'];
    return ['case', ['==', ['get', 'y'], 0], dark ? '#4b5563' : '#cfcfcf',
      ['>', ['get', 'y'], y - RECENT], '#f97316', old];
  }

  let styleDark = false;
  function addLayers(glMap, styleName) {
    if (!city) return;
    styleDark = styleName === 'dark';
    for (const id of OSM_BUILDINGS) if (glMap.getLayer(id)) glMap.setLayoutProperty(id, 'visibility', 'none');
    if (glMap.getLayer('bt-buildings')) glMap.removeLayer('bt-buildings');
    if (glMap.getSource('bt')) glMap.removeSource('bt');
    glMap.addSource('bt', {
      type: 'vector',
      tiles: [`${base}buildings/${slug}/{z}/{x}/{y}.pbf`],
      minzoom: 13, maxzoom: 15, bounds: city.bounds,
      attribution: city.source,
    });
    const before = ['3d-landmark-badge', 'shape-fill'].find((id) => glMap.getLayer(id));
    glMap.addLayer({
      id: 'bt-buildings', type: 'fill-extrusion', source: 'bt', 'source-layer': 'b', minzoom: 13,
      filter: filter(year()),
      paint: {
        'fill-extrusion-color': colourExpr(year(), styleDark),
        'fill-extrusion-height': ['max', ['get', 'h'], 4],
        'fill-extrusion-opacity': 0.95,
        'fill-extrusion-vertical-gradient': true,
      },
    }, before);
  }
  view3d.onStyle(addLayers);

  function setYear(y) {
    slider.value = String(y);
    label.textContent = y >= city.maxYear ? `${city.maxYear}` : String(y);
    const glMap = view3d.glMap();
    if (glMap && view3d.isLoaded() && glMap.getLayer('bt-buildings')) {
      glMap.setFilter('bt-buildings', filter(y));
      glMap.setPaintProperty('bt-buildings', 'fill-extrusion-color', colourExpr(y, styleDark));
    }
  }

  function start(s) {
    stopPlay();
    slug = s;
    city = index[s];
    slider.min = String(city.minYear);
    slider.max = String(city.maxYear);
    const unknown = city.unknown ? ` ${Math.round((100 * city.unknown) / city.count)}% have no year and appear only at the end.` : '';
    q('.bt-note').textContent = `${city.count.toLocaleString('en')} buildings standing today, by the year they were built. Buildings since torn down are not included. ${city.note}${unknown} Source: ${city.source}.`;
    bar.hidden = false;
    setYear(city.playFrom);
    view3d.enter({ center: city.center, zoom: city.zoom, pitch: 60, bearing: -25 });
    const glMap = view3d.glMap();
    if (glMap && view3d.isLoaded()) addLayers(glMap, view3d.styleName());
    play();
  }

  function stopShowing() {
    stopPlay();
    bar.hidden = true;
    const glMap = view3d.glMap();
    if (glMap && view3d.isLoaded()) {
      if (glMap.getLayer('bt-buildings')) glMap.removeLayer('bt-buildings');
      if (glMap.getSource('bt')) glMap.removeSource('bt');
      for (const id of OSM_BUILDINGS) if (glMap.getLayer(id)) glMap.setLayoutProperty(id, 'visibility', 'visible');
    }
    city = null;
    slug = null;
  }

  function play() {
    if (!city) return;
    if (year() >= city.maxYear) setYear(city.playFrom);
    playBtn.textContent = '❚❚';
    playBtn.setAttribute('aria-label', 'Pause');
    playing = setInterval(() => {
      const y = year();
      if (y >= city.maxYear) { stopPlay(); return; }
      setYear(Math.min(city.maxYear, y + (y < 1800 ? 10 : y < 1850 ? 3 : 1)));
    }, 130);
  }
  function stopPlay() {
    clearInterval(playing);
    playing = null;
    playBtn.textContent = '▶';
    playBtn.setAttribute('aria-label', 'Play');
  }

  playBtn.addEventListener('click', () => (playing ? stopPlay() : play()));
  slider.addEventListener('input', () => { stopPlay(); setYear(year()); });
  q('.bt-close').addEventListener('click', stopShowing);
  view3d.onExit(stopShowing);

  return { start, stop: stopShowing };
}
