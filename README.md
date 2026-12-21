# Population Around a Point

**Open the app: https://rahulk462.github.io/Population-Around-a-Point/**

Estimate how many people live within any distance of a point, or inside any
shape you draw on a map. It runs entirely in the browser, so it can be hosted
on GitHub Pages with no server.

Inspired by Tom Forth's
[circle population tool](https://tomforth.co.uk/circlepopulations/), which uses
a 1 km grid and limits the radius to 3 to 50 km. This version:

- **Accepts any radius from 10 m to over 5,000 km.** Small shapes use a 100 m
  grid where it is loaded; large shapes switch to coarser grids (1 km, 9 km,
  55 km) so they still take well under a second to calculate.
- **Counts edge cells in proportion to how much of each cell is inside the
  shape**, so a 300 m circle on a 1 km grid gives a sensible answer instead of
  0 or a whole cell's population.
- **Lets you draw a shape point by point** (like Google Earth's polygon tool),
  then drag, insert and remove points, and see its population, area and
  perimeter update.
- **Measures density over land only**, using GHSL's land/water layer, so a
  circle that is half sea is not reported as half as dense. The land area is
  shown next to the total area.
- **Base maps**: a light map and a dark map (OpenFreeMap vector styles with
  roads toned down so rail lines stand out), the classic OpenStreetMap map,
  satellite imagery (Esri World Imagery) and satellite with labels.
- **Population area on/off**: untick "Population area" in the layer list to
  hide the circle or shape and explore the map freely.
- **Rail overlays**: turn on metro/subway, heavy rail and light rail/tram lines. In about 50 major
  cities the lines are pre-built from OpenStreetMap route relations with
  their official line colours and show from further out (heavy rail from
  region level, metro and light rail from city level; see
  `config/transit_cities.txt` and `popradius/build_transit.py`). Elsewhere
  they come from OpenFreeMap vector tiles at closer zooms. There is also
  every railway at any zoom from OpenRailwayMap. Rail lines and landmarks
  also show in the 3D view.
- **Landmarks**: a layer of sights, museums, theatres, stadiums and parks
  from OpenStreetMap, colour-coded by type. More appear as you zoom in.
- **Street view**: the Street view button shows where Mapillary has
  street-level photos (green lines) and opens the nearest photo where you
  click. The Mapillary client token lives in `site/config.js`.
- **3D view**: the 3D button tilts the map and extrudes buildings to their
  heights (OpenStreetMap buildings via OpenFreeMap), with the current circle
  or shape drawn on it. Works wherever OpenStreetMap has buildings, which
  includes most large cities.
- **Start screen**: each time it opens, choose Population around a point,
  Analysis, or Free exploration (just the map). "Change mode" brings it back.
- **Bike and bus lanes**: layer toggles from zoom 12. Separate bike paths and
  bus-only roads come from the map tiles everywhere; in about 50 major cities,
  lanes painted on ordinary streets come from the weekly transit data too.
- **3D landmarks**: in the 3D view, simple models of 18 famous landmarks
  (Eiffel Tower, Statue of Liberty, Big Ben, Colosseum, Sydney Opera House, Taj
  Mahal, the Giza pyramids, Gateway Arch and more), built from basic shapes in
  `site/js/models3d.js`, replace OpenStreetMap's block buildings there.
- **Night lights**: NASA's Black Marble (2016) as a base map.
- **Population spikes (3D)**: a layer that opens the 3D view with a column per
  grid cell, its height and colour set by people per km² of land.
- **Change over time** (Free exploration): a 1975–2030 slider, with a play
  button, colours the map by density for each GHS-POP epoch and counts the
  people in view. The 1 km grids are built by
  `.github/workflows/history-data.yml` (`popradius/build_history.py`) into the
  `history-data` branch.
- **Buildings over time** (Free exploration): New York (from 1652), Chicago
  and Amsterdam (from the 1300s) in 3D, every building shown from the year it
  was built, with a slider and play button. Built from each city's open data by
  `popradius/build_buildings.py` (`.github/workflows/buildings-data.yml`) into
  the `history-data` branch.
- **100 m everywhere**: GitHub Pages only has room for 100 m data in some
  regions; `.github/workflows/fine-data.yml` (`popradius/build_fine.py`) puts
  the rest on the `fine-data` branch, and the site uses it wherever its own
  data has only 1 km.
- **NYC mode**: everything above, opened on Manhattan, plus New York's own
  boundaries (community districts, council districts, 2020 NTAs, school
  districts, elementary school zones; click one for its population) and NYC
  Open Data inside the circle, shape or a clicked district, each cited:
  collisions, subway ridership (data.ny.gov), live Citi Bike, PLUTO land use and
  building age, HPD violations, affordable housing, DOB permits and new
  buildings, stormwater flood risk (`site/nyc/flood2050.png`, refresh with
  `python -m popradius.fetch_nyc_flood`), air quality, restaurant grades, 311,
  public and charter schools, Wi-Fi and LinkNYC, rodent inspections, parks and
  living trees. 311 and trees are counted by NYC Open Data itself
  (`within_polygon` with `count(*)` grouped by type), and points are only
  downloaded when the shape is small. Every estimate is shown next to the 2020
  Census count, summed from block populations in `site/nyc/census2020.json`
  (refresh with `python -m popradius.fetch_nyc_census`). Boundaries are
  simplified copies in `site/nyc/` (refresh with
  `python -m popradius.fetch_nyc_boundaries`); the rest is read live from
  data.cityofnewyork.us.
  **Jobs within reach**: jobs in the circle, shape, district or address circle,
  and within 10 to 60 minutes of its centre by subway and walking, on foot, by
  bike or by car, with industry and pay splits and residents in the same area.
  Jobs are LODES block counts (`site/nyc/jobs.json`, refresh with
  `python -m popradius.fetch_nyc_jobs --year YYYY`). Subway trips use a graph
  of the weekday MTA schedule (`site/nyc/subway.json`, refresh with
  `python -m popradius.fetch_nyc_subway`); the other modes use Valhalla
  isochrones. LODES was picked over CTPP (tracts, older) and the UMN
  Accessibility Observatory (block groups, licensed); NYC publishes no
  block-level jobs data of its own.
- **Directions**: a route by car, bike or on foot (Valhalla, from
  OpenStreetMap) with turn-by-turn steps, and restaurants, toilets, gas
  stations and more along it (read from OpenFreeMap's map tiles), toggled by
  category.
- **Play: guess the population**: ten circles from the world, a continent or
  any country. Guess the population of each; a perfect guess scores 100, a
  guess off by 10× scores 50. Later rounds use odd sizes, quieter places and
  bare satellite imagery.
- **Compares radii**: population and density at 13 radii from 100 m to 1,000 km
  around the same centre.
- **Analysis mode**: tick "Analysis mode" under the results for six tools that
  work on the current circle or shape:
  - *Population vs radius*: population in 14 circles on a log scale, with the
    fitted exponent D (P ∝ r^D; about 2 means evenly spread).
  - *Centre of population*: the population-weighted centre and the smallest
    circle that holds half the people, drawn on the map.
  - *How concentrated people are*: the Lorenz curve of people against land,
    the Gini coefficient, and the share living on the densest 10% of land.
  - *Within a travel time*: the area reachable in 5 to 60 minutes on foot, by
    bike or by car (Valhalla routing on OpenStreetMap, FOSSGIS public server),
    and the people in it.
  - *Near a station*: people within 400 m, 800 m or 1.2 km (straight line) of
    a railway, metro or tram station in OpenStreetMap.
  - *People in a zone*: draw a zone, or import GeoJSON (Polygon or
    MultiPolygon), to count the people in it and how many of them are in your
    circle or shape.
  - *Far from a hospital*: people farther than a chosen number of miles from
    every hospital in OpenStreetMap.
- Uses true geodesic circles, handles shapes that cross the antimeridian or
  contain a pole, and keeps the current shape in the URL so you can share it.

## Using it

Open https://rahulk462.github.io/Population-Around-a-Point/ (or run it
locally, see below).

- **Circle**: click the map to place the centre. Type a radius (metres, km or
  miles), use the slider or presets, or drag the white handle on the edge.
- **Draw a shape**: click to add points. Click the first point, double-click,
  or press Finish to close the shape. Then drag points to move them, drag a
  faint midpoint to add one, and right-click a point to remove it.

## Data

[GHS-POP R2023A](https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php)
from the European Commission's Joint Research Centre: residential population
for 2025, on a WGS84 grid.

| Grid | Cell size | Coverage on the Pages site | Used for |
|------|-----------|----------------------------|----------|
| 3 arc-seconds | ~100 m | Regions listed in `config/fine_tiles.txt`, up to the size budget | Shapes up to roughly 150 km across |
| 30 arc-seconds | ~1 km | Whole world | Shapes up to a few thousand km across, and anywhere 100 m data is not loaded |
| 5 arc-minutes | ~9 km | Whole world | Continental shapes |
| 30 arc-minutes | ~55 km | Whole world | The largest shapes |

Land and water come from
[GHS-LAND R2022A](https://human-settlement.emergency.copernicus.eu/download.php?ds=land)
(100 m, Mollweide projection), resampled onto each of the grids above as the
fraction of each cell that is land.

The 9 km and 55 km grids are exact sums of the 1 km grid. The tool always picks
the finest grid that is loaded for the whole shape and needs no more than 16
million cells; the result card says which grid it used.

**Why not 100 m everywhere on Pages?** The whole world at 100 m comes to about
1.5 GB of tiles, and a GitHub Pages site must stay under 1 GB. The Pages build
adds 100 m regions in the order of `config/fine_tiles.txt` until it has used
650 MB (New York and London first, then the regions with the most people per
megabyte, which covers roughly three quarters of the world's population). To
change which regions are included, reorder that file. To change the budget,
run the workflow by hand with a different `fine_budget_mb`. A local copy can
have 100 m data everywhere (see below).

## Method

1. The shape becomes a ring of longitude/latitude points. A circle is traced at
   the true great-circle distance from the centre, with enough points that it
   is within 1% of a cell of the real circle. A drawn shape follows the
   straight lines the map draws between your points.
2. The ring is converted to grid cell coordinates, and an exact area-coverage
   rasteriser (the technique font renderers use) finds the fraction of every
   cell inside the shape.
3. Population is the sum over cells of cell population x covered fraction.
   Area uses each cell's true area on a sphere, and land area also multiplies
   by each cell's land fraction. Density is population / land area.

The main source of error is the data itself: within a cell, people are assumed
to be spread evenly. For shapes only a few cells across, that matters, so the
page warns you when the shape is small next to the grid it used.

The browser code is in `site/js/`. A Python version of the same calculation
(`popradius/`) is used for building the data and as a reference in tests.

## Running it on your own computer

You need Python 3.10+.

```sh
pip install -r requirements.txt

# 1 km global grid and land/water data: downloads ~2.6 GB, needs ~10 GB of
# disk while building, and takes 20 to 40 minutes (add --no-land to skip land)
python -m popradius.fetch base

# Build the web tiles (1 km, 9 km, 55 km) plus 100 m data near a point
python -m popradius.build_site --fine-near 40.7128,-74.0060

# or 100 m data for the whole world (downloads ~9 GB, ~1.5 GB of tiles)
python -m popradius.build_site --fine-all --delete-raw

# Serve the site and open http://localhost:8000
python -m http.server 8000 -d site
```

`--fine-near` can be repeated, and `python -m popradius.build_site --skip-coarse
--fine R5_C11` adds 100 m tiles by their GHSL name without rebuilding the rest.
Data downloads go to `./data` (or `$POP_DATA_DIR`) and the tiles to
`site/data`; both are ignored by git.

## Deploying to GitHub Pages

The workflow in `.github/workflows/pages.yml` downloads the data, builds the
tiles and publishes the site on every push to `main`, in two stages: a quick
deploy with the 1 km, 9 km and 55 km grids (about 5 minutes), then a full
deploy that adds the 100 m regions. The first full build takes an hour or two
because it downloads about 6 GB from the JRC; later builds reuse cached tiles.

One-time setup: in the repository's **Settings > Pages**, set **Source** to
**GitHub Actions**.

Coloured rail routes and bike/bus lanes for the cities in
`config/transit_cities.txt` are built by `.github/workflows/transit-data.yml`
from [BBBike](https://download.bbbike.org/osm/bbbike/) OpenStreetMap city
extracts, and published to the `transit-data` branch (kept out of Pages, which
is near its 1 GB limit). It runs every Monday; to run it by hand, open
**Actions > Build transit data > Run workflow**, optionally listing cities
(for example `london paris`), or run
`gh workflow run transit-data.yml -f cities="london paris"`.

## Deploying to Vercel

`vercel.json` serves the app in `site/` from Vercel with no build step.  The
data tiles stay where they are: `/data/...` is rewritten to the GitHub Pages
copy, which the Pages workflow keeps building, and the transit, history and
buildings data still load from their branches.  So GitHub Pages must keep
running for the Vercel site to have data.

Why the tiles are not on Vercel: a Hobby (free) deployment can upload at most
100 MB of files and builds stop after 45 minutes, and the tiles are close to
1 GB and take an hour or more to build.

To set it up: sign in at vercel.com with GitHub, choose Add New > Project,
import this repository, leave every setting as it is and press Deploy.  Every
push to main then redeploys, and every pull request gets a preview link.

When the data outgrows GitHub Pages, move `site/data` to a Cloudflare R2
bucket (10 GB free, no charge for downloads, then $0.015 per GB a month) and
point the rewrite in `vercel.json` at the bucket's public URL.

## Tests

```sh
pip install pytest
python -m pytest -q          # Python geometry and estimator
node --test tests/*.test.mjs # browser code (Node 20+)
```

## Credits

Population data: Schiavina M., Freire S., Carioli A., MacManus K. (2023):
GHS-POP R2023A - GHS population grid multitemporal (1975-2030). European
Commission, Joint Research Centre (JRC). Map tiles and place search:
&copy; OpenStreetMap contributors.
