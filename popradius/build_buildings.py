"""Build 3D building tiles with construction years, for the buildings over time view.

    python -m popradius.build_buildings --out history              # every city
    python -m popradius.build_buildings --out history --cities nyc

A few cities publish every building's footprint with the year it was built.
Each one is fetched from the city's open data portal and cut into vector tiles
(tippecanoe, zoom 13 to 15) with three properties per building: y (year built,
0 when unknown), h (height in metres) and n (name, when there is one).  The
site filters them by year, so the slider can run from the oldest recorded
building to today.  Output: <out>/buildings/<slug>/{z}/{x}/{y}.pbf and
<out>/buildings/index.json.  Needs tippecanoe (apt install tippecanoe).
"""
from __future__ import annotations

import argparse
import json
import logging
import shutil
import subprocess
import urllib.parse
import urllib.request
from pathlib import Path

log = logging.getLogger(__name__)

FEET = 0.3048
STOREY = 3.6  # metres per storey, for cities that give storeys only


def _num(v, default=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def nyc(p):
    return int(_num(p.get("construction_year"))), _num(p.get("height_roof")) * FEET, p.get("name")


def chicago(p):
    if p.get("bldg_statu") not in (None, "", "ACTIVE"):
        return None
    storeys = max(_num(p.get("stories")), _num(p.get("no_stories")))
    return int(_num(p.get("year_built"))), storeys * STOREY, (p.get("bldg_name1") or "").strip()


CITIES = {
    "nyc": {
        "name": "New York City",
        "center": [-73.9857, 40.7484], "zoom": 14.2,
        "socrata": "https://data.cityofnewyork.us/resource/5zhs-2jue.geojson",
        "select": "the_geom,construction_year,height_roof,name",
        "convert": nyc,
        "source": "NYC Open Data, Building Footprints (construction year and roof height)",
        "note": "Construction years before about 1930 are often estimates.",
    },
    "chicago": {
        "name": "Chicago",
        "center": [-87.6298, 41.8818], "zoom": 14.4,
        "socrata": "https://data.cityofchicago.org/resource/syp8-uezg.geojson",
        "select": "the_geom,year_built,stories,no_stories,bldg_name1,bldg_statu",
        "convert": chicago,
        "source": "City of Chicago Data Portal, Building Footprints (year built and storeys)",
        "note": "Chicago's data stops at 2015, and about 45% of buildings have no year.",
    },
    "amsterdam": {
        "name": "Amsterdam",
        "center": [4.8936, 52.3728], "zoom": 15.0,
        # Dutch national grid (EPSG:28992) box around the city.
        "dbag": (110000, 476000, 135500, 494500),
        # The BAG records unknown years as 1005; nothing standing is older than about 1300.
        "minValid": 1250,
        "source": "3DBAG (TU Delft) from the Dutch building register BAG (bouwjaar and measured roof height)",
        "note": "Years are as registered in the BAG; very old buildings often carry a rounded year.",
    },
}

DBAG = "https://data.3dbag.nl/latest/"
DBAG_LIVE = ("Pand in gebruik", "Pand in gebruik (niet ingemeten)", "Verbouwing pand", "Pand buiten gebruik")


def fetch_3dbag(city: dict, out: Path, work: Path) -> dict:
    """Write 3DBAG buildings in the city's box as newline GeoJSON; return stats."""
    import gzip

    import pyogrio
    from pyproj import Transformer

    to_wgs = Transformer.from_crs("EPSG:28992", "EPSG:4326", always_xy=True)
    index = work / "3dbag_tile_index.fgb"
    if not index.exists():
        _get(DBAG + "tile_index.fgb", index)
    x0, y0, x1, y1 = city["dbag"]
    _, _, _, fields = pyogrio.raw.read(index, bbox=(x0, y0, x1, y1))
    urls = [u.replace("https://3dbag.fsn1.your-objectstorage.com/", "https://data.3dbag.nl/") for u in fields[2]]
    log.info("3DBAG: %d tiles", len(urls))
    years, n, unknown = [], 0, 0
    with open(out, "w") as f:
        for i, url in enumerate(urls):
            tile = work / "3dbag_tile.json.gz"
            _get(url, tile)
            d = json.load(gzip.open(tile))
            (sx, sy, _), (tx, ty, _) = d["transform"]["scale"], d["transform"]["translate"]
            verts = d["vertices"]
            for obj in d["CityObjects"].values():
                if obj.get("type") != "Building":
                    continue
                a = obj.get("attributes", {})
                if a.get("status") not in DBAG_LIVE:
                    continue
                geom = next((g for g in obj.get("geometry", []) if str(g.get("lod")) == "0"), None)
                if not geom:
                    continue
                polys = []
                for surface in geom["boundaries"]:
                    rings = []
                    for ring in surface:
                        xs = [verts[v][0] * sx + tx for v in ring]
                        ys = [verts[v][1] * sy + ty for v in ring]
                        lon, lat = to_wgs.transform(xs, ys)
                        pts = [[round(a_, 7), round(b_, 7)] for a_, b_ in zip(lon, lat)]
                        pts.append(pts[0])
                        rings.append(pts)
                    polys.append(rings)
                cx = sum(verts[v][0] for v in geom["boundaries"][0][0]) / len(geom["boundaries"][0][0]) * sx + tx
                cy = sum(verts[v][1] for v in geom["boundaries"][0][0]) / len(geom["boundaries"][0][0]) * sy + ty
                if not (x0 <= cx <= x1 and y0 <= cy <= y1):
                    continue
                y = int(_num(a.get("oorspronkelijkbouwjaar")))
                if y < city.get("minValid", 1000) or y > 2100:
                    y = 0
                h = _num(a.get("b3_h_dak_50p")) - _num(a.get("b3_h_maaiveld"))
                g = {"type": "MultiPolygon", "coordinates": polys}
                f.write(json.dumps({"type": "Feature", "geometry": g, "properties": {"y": y, "h": round(max(h, 0.0), 1)}},
                                   separators=(",", ":")) + "\n")
                n += 1
                if y:
                    years.append(y)
                else:
                    unknown += 1
            tile.unlink()
            if i % 20 == 0:
                log.info("  %d/%d tiles, %d buildings", i + 1, len(urls), n)
    return _stats(years, n, unknown)


def _get(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "population-around-a-point build"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=3600) as r, open(dest, "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            return
        except OSError:
            if attempt == 3:
                raise


def _stats(years, n, unknown) -> dict:
    years.sort()
    return {"count": n, "unknown": unknown, "minYear": years[0], "maxYear": years[-1],
            # The year by which 1% of dated buildings stood: a sensible start for play.
            "playFrom": years[len(years) // 100]}


def fetch_socrata(city: dict, dest: Path) -> None:
    q = urllib.parse.urlencode({"$select": city["select"], "$limit": 5_000_000})
    url = f"{city['socrata']}?{q}"
    log.info("downloading %s", url)
    _get(url, dest)


def to_ndjson(city: dict, raw: Path, out: Path) -> dict:
    data = json.loads(raw.read_text())
    years, n, unknown = [], 0, 0
    with open(out, "w") as f:
        for ft in data["features"]:
            g = ft.get("geometry")
            if not g:
                continue
            res = city["convert"](ft.get("properties") or {})
            if res is None:
                continue
            y, h, name = res
            if y < city.get("minValid", 1000) or y > 2100:
                y = 0
            props = {"y": y, "h": round(max(h, 0.0), 1)}
            if name:
                props["n"] = name
            f.write(json.dumps({"type": "Feature", "geometry": g, "properties": props}, separators=(",", ":")) + "\n")
            n += 1
            if y:
                years.append(y)
            else:
                unknown += 1
    return _stats(years, n, unknown)


def build_city(slug: str, out: Path, work: Path) -> dict:
    city = CITIES[slug]
    work.mkdir(parents=True, exist_ok=True)
    raw, nd = work / f"{slug}.geojson", work / f"{slug}.ndjson"
    if "dbag" in city:
        stats = fetch_3dbag(city, nd, work)
    else:
        fetch_socrata(city, raw)
        stats = to_ndjson(city, raw, nd)
        raw.unlink()
    dest = out / "buildings" / slug
    if dest.exists():
        shutil.rmtree(dest)
    subprocess.run(["tippecanoe", "-q", "-e", str(dest), "-Z13", "-z15", "-l", "b",
                    "--no-tile-compression", "--no-feature-limit", "--no-tile-size-limit",
                    "--simplify-only-low-zooms", "--force", str(nd)], check=True)
    meta = json.loads((dest / "metadata.json").read_text())
    bounds = [float(v) for v in meta["bounds"].split(",")]
    nd.unlink()
    size = sum(p.stat().st_size for p in dest.rglob("*.pbf")) / 1e6
    log.info("%s: %d buildings (%d without a year), %d to %d, %.0f MB", slug, stats["count"], stats["unknown"],
             stats["minYear"], stats["maxYear"], size)
    return {"name": city["name"], "center": city["center"], "zoom": city["zoom"], "bounds": bounds,
            "source": city["source"], "note": city["note"], **stats}


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_buildings", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--work", type=Path, default=Path("data") / "buildings-work")
    p.add_argument("--cities", nargs="*", default=list(CITIES))
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    index_path = args.out / "buildings" / "index.json"
    index_path.parent.mkdir(parents=True, exist_ok=True)
    index = json.loads(index_path.read_text()) if index_path.exists() else {"cities": {}}
    failed = []
    for slug in args.cities:
        try:
            index["cities"][slug] = build_city(slug, args.out, args.work)
        except Exception as e:  # keep the other cities
            log.error("%s failed: %s", slug, e)
            failed.append(slug)
        index_path.write_text(json.dumps(index, indent=1))
    if failed:
        raise SystemExit(f"failed: {' '.join(failed)}")


if __name__ == "__main__":
    main()
