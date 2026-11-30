"""Pre-build rail route lines, with their line colours, for major cities.

    python -m popradius.build_transit                # every city in config/transit_cities.txt
    python -m popradius.build_transit --only london  # just one

For each city, OpenStreetMap route relations (subway, monorail, light rail,
tram and train) inside the city's box are fetched from the Overpass API and
written to site/data/transit/<slug>.json as compact GeoJSON, one line per
track section and colour.  site/data/transit/index.json lists the cities.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parent.parent
ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
MODES = {"subway": "metro", "monorail": "metro", "light_rail": "light", "tram": "light", "train": "heavy"}
HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")


def read_cities(path: Path):
    cities = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        slug, lat, lon, half_km, name = line.split("\t")
        lat, lon, half_km = float(lat), float(lon), float(half_km)
        dlat = half_km / 111.195
        dlon = dlat / math.cos(math.radians(lat))
        cities.append({"slug": slug, "name": name,
                       "bbox": [round(lat - dlat, 4), round(lon - dlon, 4), round(lat + dlat, 4), round(lon + dlon, 4)]})
    return cities


def overpass(query: str) -> dict:
    last = None
    for attempt in range(6):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            data = urllib.parse.urlencode({"data": query}).encode()
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "population-around-a-point (GitHub Pages build)"})
            with urllib.request.urlopen(req, timeout=400) as r:
                return json.load(r)
        except Exception as exc:  # busy servers: back off and try another
            last = exc
            log.warning("overpass %s failed: %s", url, exc)
            time.sleep(20 * (attempt + 1))
    raise RuntimeError(f"Overpass failed: {last}")


def colour_of(tags: dict) -> str | None:
    c = (tags.get("colour") or tags.get("color") or "").strip()
    if not c:
        return None
    m = HEX.match(c)
    if m:
        h = m.group(1)
        if len(h) == 3:
            h = "".join(ch * 2 for ch in h)
        return "#" + h.lower()
    if re.fullmatch(r"[a-zA-Z]+", c):
        return c.lower()  # a CSS colour name
    return None


def build_city(city: dict) -> dict:
    s, w, n, e = city["bbox"]
    q = (f'[out:json][timeout:360][maxsize:1073741824];'
         f'relation["type"="route"]["route"~"^(subway|monorail|light_rail|tram|train)$"]({s},{w},{n},{e});'
         f'out tags geom({s},{w},{n},{e});')
    data = overpass(q)
    seen = set()
    features = []
    for rel in data.get("elements", []):
        tags = rel.get("tags", {})
        mode = MODES.get(tags.get("route"))
        if not mode:
            continue
        colour = colour_of(tags)
        ref = tags.get("ref") or ""
        name = tags.get("name:en") or tags.get("name") or ""
        for m in rel.get("members", []):
            if m.get("type") != "way" or m.get("role") in ("platform", "stop", "platform_entry_only", "platform_exit_only"):
                continue
            geom = m.get("geometry")
            if not geom or len(geom) < 2:
                continue
            key = (m["ref"], colour, mode)
            if key in seen:
                continue
            seen.add(key)
            coords, prev = [], None
            for p in geom:
                if p is None:  # outside the box
                    if len(coords) >= 2:
                        features.append((mode, colour, ref, name, coords))
                    coords, prev = [], None
                    continue
                pt = [round(p["lon"], 5), round(p["lat"], 5)]
                if pt != prev:
                    coords.append(pt)
                prev = pt
            if len(coords) >= 2:
                features.append((mode, colour, ref, name, coords))
    fc = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"m": mode, "c": colour, "r": ref, "n": name},
         "geometry": {"type": "LineString", "coordinates": coords}}
        for mode, colour, ref, name, coords in features
    ]}
    return fc


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_transit", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cities", type=Path, default=ROOT / "config" / "transit_cities.txt")
    p.add_argument("--out", type=Path, default=ROOT / "site" / "data" / "transit")
    p.add_argument("--only", nargs="*")
    p.add_argument("--pause", type=float, default=10.0, help="seconds between cities, to be kind to Overpass")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args.out.mkdir(parents=True, exist_ok=True)
    cities = read_cities(args.cities)
    if args.only:
        cities = [c for c in cities if c["slug"] in args.only]
    index_path = args.out / "index.json"
    index = {c["slug"]: c for c in json.loads(index_path.read_text())["cities"]} if index_path.exists() else {}
    failed = []
    for i, city in enumerate(cities):
        try:
            fc = build_city(city)
        except Exception as exc:
            log.error("%s: %s", city["slug"], exc)
            failed.append(city["slug"])
            continue
        path = args.out / f"{city['slug']}.json"
        path.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
        counts = {}
        for f in fc["features"]:
            counts[f["properties"]["m"]] = counts.get(f["properties"]["m"], 0) + 1
        log.info("%s: %s, %.1f MB", city["slug"], counts, path.stat().st_size / 1e6)
        index[city["slug"]] = {**city, "modes": sorted(counts)}
        index_path.write_text(json.dumps({"cities": list(index.values())}, indent=0))
        if i + 1 < len(cities):
            time.sleep(args.pause)
    if failed:
        log.warning("failed: %s", ", ".join(failed))


if __name__ == "__main__":
    main()
