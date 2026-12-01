# Derived data

## Satellite population estimate vs the 2020 Census, every NYC neighborhood

`nyc_nta_ghspop_vs_census2020.csv` and `.geojson`: one row per 2020
Neighborhood Tabulation Area (262), comparing the satellite-based population
estimate this site uses (GHS-POP R2023A, epoch 2025, European Commission JRC,
summed by the site's own estimator) with the 2020 Census count (P.L. 94-171
block totals, US Census Bureau, summed for blocks whose interior point is in
the NTA).

| Column | Meaning |
| --- | --- |
| nta2020, name, borough | NTA code, name and borough (NYC Planning) |
| nta_type | 0 = residential; 5 to 9 = jails, airports, cemeteries, parks and other places with few residents |
| census2020 | 2020 Census population |
| ghspop2025 | GHS-POP 2025 estimate |
| diff, diff_pct | ghspop2025 minus census2020, in people and as % of census2020 (blank under 1,000 residents) |
| land_km2 | land area (GHS-LAND) |
| census_density_km2 | census2020 per km² of land |
| res_units | residential units in PLUTO (via 2020 tracts) |
| units_since_2010_share | share of those units in buildings built in 2010 or later |
| people_per_unit | census2020 / res_units |
| bldg_area_m2_per_person | PLUTO floor area per resident |
| nonres_floor_share | share of PLUTO floor area that is not residential |

Rebuild: `python scripts/pluto_by_nta.py` then `node scripts/nyc_nta_compare.mjs`
(needs the site's population tiles in `site/data`, built by `popradius/build_site.py`).

Sources: [GHS-POP](https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php),
[2020 Census blocks](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.2020.html),
[2020 NTAs](https://data.cityofnewyork.us/d/9nt8-h7nd),
[PLUTO](https://data.cityofnewyork.us/d/64uk-42ks),
[2020 census tracts](https://data.cityofnewyork.us/d/63ge-mke6).
