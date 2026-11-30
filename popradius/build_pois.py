"""Pre-build global point data for Analysis mode: rail stations and hospitals.

    python -m popradius.build_pois                 # both
    python -m popradius.build_pois --only stations

Fetched from OpenStreetMap through the Overpass API in latitude bands, and
written as small JSON files per 10 x 10 degree tile:
site/data/poi/<kind>/<row>_<col>.json  ->  [[lon, lat, "name", "type"], ...]
with site/data/poi/<kind>/index.json listing the tiles that exist.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
from pathlib import Path

from .build_transit import overpass

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parent.parent

QUERIES = {
    # Railway, metro and light rail stations (not tram stops).
    "stations": 'nwr["railway"~"^(station|halt)$"]({b});',
    "hospitals": 'nwr["amenity"="hospital"]({b});',
}
BAND = 10  # degrees of latitude per request; split further on failure


def station_type(tags):
    st = tags.get("station") or ""
    if st in ("subway", "light_rail", "monorail"):
        return st
    if tags.get("subway") == "yes":
        return "subway"
    if tags.get("light_rail") == "yes":
        return "light_rail"
    return "train"


def fetch(kind, s, w, n, e, depth=0):
    q = f"[out:json][timeout:600][maxsize:2147483648];{QUERIES[kind].format(b=f'{s},{w},{n},{e}')}out center tags;"
    try:
        return overpass(q).get("elements", [])
    except Exception as exc:
        if depth >= 3:
            raise
        log.warning("%s %s,%s,%s,%s failed (%s); splitting", kind, s, w, n, e, exc)
        mid_w = (w + e) / 2
        return fetch(kind, s, w, n, mid_w, depth + 1) + fetch(kind, s, mid_w, n, e, depth + 1)


def build(kind, out: Path):
    tiles: dict[str, list] = {}
    seen = set()
    for s in range(-60, 80, BAND):
        for w, e in ((-180, -60), (-60, 60), (60, 180)):
            els = fetch(kind, s, w, s + BAND, e)
            log.info("%s band %d..%d lon %d..%d: %d", kind, s, s + BAND, w, e, len(els))
            for el in els:
                key = (el["type"], el["id"])
                if key in seen:
                    continue
                seen.add(key)
                if "lat" in el:
                    lat, lon = el["lat"], el["lon"]
                elif "center" in el:
                    lat, lon = el["center"]["lat"], el["center"]["lon"]
                else:
                    continue
                tags = el.get("tags", {})
                name = tags.get("name:en") or tags.get("name") or ""
                typ = station_type(tags) if kind == "stations" else (tags.get("emergency") == "yes" and "emergency" or "")
                r, c = int(math.floor((90 - lat) / 10)), int(math.floor((lon + 180) / 10))
                tiles.setdefault(f"{r}_{c}", []).append([round(lon, 5), round(lat, 5), name[:60], typ])
    d = out / kind
    d.mkdir(parents=True, exist_ok=True)
    for key, pts in tiles.items():
        (d / f"{key}.json").write_text(json.dumps(pts, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (d / "index.json").write_text(json.dumps({"tiles": sorted(tiles), "count": len(seen)}))
    log.info("%s: %d points in %d tiles", kind, len(seen), len(tiles))


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_pois", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=Path, default=ROOT / "site" / "data" / "poi")
    p.add_argument("--only", nargs="*", choices=list(QUERIES))
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for kind in args.only or list(QUERIES):
        build(kind, args.out)


if __name__ == "__main__":
    main()
