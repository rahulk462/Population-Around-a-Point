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


def simplify(coords, tol=2e-5):
    """Douglas-Peucker in degrees (2e-5 is about 2 m), keeping the ends."""
    if len(coords) < 3:
        return coords
    keep = [False] * len(coords)
    keep[0] = keep[-1] = True
    stack = [(0, len(coords) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = coords[a], coords[b]
        dx, dy = x2 - x1, y2 - y1
        norm = math.hypot(dx, dy) or 1e-12
        best, idx = -1.0, -1
        for i in range(a + 1, b):
            x, y = coords[i]
            d = abs(dy * (x - x1) - dx * (y - y1)) / norm
            if d > best:
                best, idx = d, i
        if best > tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [c for c, k in zip(coords, keep) if k]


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


# BBBike city extracts (OpenStreetMap, updated weekly): a dependable
# alternative to Overpass, which is often overloaded.  Candidate names per
# city, matched against the BBBike directory listing.
BBBIKE = "https://download.bbbike.org/osm/bbbike/"
BBBIKE_NAMES = {
    "new-york": ["NewYork"], "washington": ["WashingtonDC", "Washington"], "boston": ["Boston"],
    "philadelphia": ["Philadelphia"], "chicago": ["Chicago"], "toronto": ["Toronto"], "montreal": ["Montreal"],
    "san-francisco": ["SanFrancisco"], "los-angeles": ["LosAngeles"], "seattle": ["Seattle"], "atlanta": ["Atlanta"],
    "miami": ["Miami"], "mexico-city": ["MexicoCity", "Mexico"], "sao-paulo": ["SaoPaulo"],
    "rio": ["RiodeJaneiro", "RioDeJaneiro"], "buenos-aires": ["BuenosAires"], "santiago": ["Santiago", "SantiagoDeChile"],
    "london": ["London"], "paris": ["Paris"], "berlin": ["Berlin"], "munich": ["Muenchen", "Munich"],
    "hamburg": ["Hamburg"], "amsterdam": ["Amsterdam"], "brussels": ["Bruxelles", "Brussels"], "madrid": ["Madrid"],
    "barcelona": ["Barcelona"], "lisbon": ["Lisbon", "Lisboa"], "milan": ["Milano", "Milan"], "rome": ["Roma", "Rome"],
    "vienna": ["Wien", "Vienna"], "prague": ["Praha", "Prague"], "budapest": ["Budapest"], "warsaw": ["Warsaw", "Warszawa"],
    "stockholm": ["Stockholm"], "copenhagen": ["Copenhagen", "Kobenhavn", "Koebenhavn"], "athens": ["Athen", "Athens"],
    "istanbul": ["Istanbul"], "moscow": ["Moscow", "Moskau"], "dubai": ["Dubai"], "cairo": ["Cairo", "Kairo"],
    "delhi": ["Delhi", "NewDelhi"], "mumbai": ["Mumbai", "Bombay"], "bangkok": ["Bangkok"], "singapore": ["Singapore"],
    "hong-kong": ["HongKong"], "taipei": ["Taipei"], "shanghai": ["Shanghai"], "beijing": ["Beijing"],
    "guangzhou": ["Guangzhou", "Shenzhen"], "seoul": ["Seoul"], "tokyo": ["Tokyo"], "osaka": ["Osaka"],
    "sydney": ["Sydney"], "melbourne": ["Melbourne"],
}
_bbbike_dirs = None

# Geofabrik region extracts for cities BBBike does not cover (bigger files,
# clipped to the city's box when read).
GEOFABRIK = "https://download.geofabrik.de/"
GEOFABRIK_REGIONS = {
    "boston": "north-america/us/massachusetts", "atlanta": "north-america/us/georgia",
    "sao-paulo": "south-america/brazil/sudeste", "brussels": "europe/belgium", "milan": "europe/italy/nord-ovest",
    "prague": "europe/czech-republic", "athens": "europe/greece", "dubai": "asia/gcc-states",
    "osaka": "asia/japan/kansai",
    # Lists are tried in order; a missing region (404) falls through to the next.
    "hong-kong": ["asia/china/hong-kong", "asia/hong-kong", "asia/china"],
    "taipei": ["asia/taiwan"], "rome": ["europe/italy/centro"],
    "shanghai": ["asia/china/shanghai", "asia/china"],
    "guangzhou": ["asia/china/guangdong", "asia/china"],
}


def bbbike_name(slug: str) -> str | None:
    global _bbbike_dirs
    if _bbbike_dirs is None:
        req = urllib.request.Request(BBBIKE, headers={"User-Agent": "population-around-a-point (GitHub Pages build)"})
        with urllib.request.urlopen(req, timeout=60) as r:
            _bbbike_dirs = {d.lower(): d for d in re.findall(r'href="([A-Za-z]+)/"', r.read().decode("utf-8", "replace"))}
    for cand in BBBIKE_NAMES.get(slug, []):
        if cand.lower() in _bbbike_dirs:
            return _bbbike_dirs[cand.lower()]
    return None


def routes_from_pbf(url: str, bbox, workdir: Path, keep: bool = False) -> dict:
    """Route relations in an OpenStreetMap extract, shaped like Overpass's
    "out tags geom" answer."""
    import osmium  # pip install osmium

    path = workdir / url.rsplit("/", 1)[1]
    if not path.exists():
        part = path.with_suffix(".part")
        # curl over IPv4: some download hosts publish IPv6 addresses that
        # GitHub's runners cannot reach, and Python's downloader gives up.
        import shutil
        import subprocess

        if shutil.which("curl"):
            subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "--connect-timeout", "30",
                            "-A", "population-around-a-point (GitHub Pages build)", "-o", str(part), url], check=True)
        else:
            req = urllib.request.Request(url, headers={"User-Agent": "population-around-a-point (GitHub Pages build)"})
            with urllib.request.urlopen(req, timeout=600) as r, open(part, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
        part.replace(path)
    rels, wanted = [], set()
    for rel in osmium.FileProcessor(str(path), osmium.osm.RELATION):
        if rel.tags.get("type") != "route" or rel.tags.get("route") not in MODES:
            continue
        members = [{"type": "way", "ref": m.ref, "role": m.role} for m in rel.members if m.type == "w"]
        wanted.update(m["ref"] for m in members)
        rels.append({"tags": dict(rel.tags), "members": members})
    s, w, n, e = bbox
    geoms, lanes = {}, []
    fp = osmium.FileProcessor(str(path), osmium.osm.NODE | osmium.osm.WAY).with_locations()
    for obj in fp:
        if not obj.is_way():
            continue
        lane = lane_kind(obj.tags)
        if obj.id not in wanted and not lane:
            continue
        pts = []
        for nd in obj.nodes:
            if not nd.location.valid():
                continue
            lat, lon = nd.location.lat, nd.location.lon
            pts.append({"lat": lat, "lon": lon} if s <= lat <= n and w <= lon <= e else None)
        if obj.id in wanted:
            geoms[obj.id] = pts
        for kind in lane:
            lanes.append((kind, pts))
    for rel in rels:
        for m in rel["members"]:
            m["geometry"] = geoms.get(m["ref"])
    if keep is False:
        path.unlink(missing_ok=True)
    return {"elements": rels, "lanes": lanes}


# Painted lanes, separated tracks and marked shared lanes ("sharrows").
LANE_VALUES = {"lane", "track", "opposite_lane", "opposite_track", "shared_lane", "share_busway", "opposite_share_busway"}
BIKE_PATHS = {"path", "footway", "track", "bridleway", "pedestrian", "service"}


def lane_kind(tags) -> list[str]:
    """Which of "bike" and "bus" a way carries a lane or path for."""
    out = []
    hw = tags.get("highway", "")
    if hw == "cycleway" or any(tags.get(k, "") in LANE_VALUES for k in ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")) \
            or (hw in BIKE_PATHS and tags.get("bicycle") == "designated") \
            or tags.get("bicycle_road") == "yes" or tags.get("cyclestreet") == "yes":
        out.append("bike")
    if hw == "busway" or any(tags.get(k, "") in ("lane", "opposite_lane") for k in ("busway", "busway:left", "busway:right", "busway:both")) \
            or any("designated" in tags.get(k, "") for k in ("bus:lanes", "lanes:bus", "bus:lanes:forward", "bus:lanes:backward", "lanes:psv", "psv:lanes")):
        out.append("bus")
    return out


def lane_features(lanes) -> dict:
    feats = []
    for kind, pts in lanes:
        coords, prev = [], None
        for p in pts + [None]:
            if p is None:
                if len(coords) >= 2:
                    feats.append({"type": "Feature", "properties": {"m": kind},
                                  "geometry": {"type": "LineString", "coordinates": simplify(coords, 4e-5)}})
                coords, prev = [], None
                continue
            pt = [round(p["lon"], 5), round(p["lat"], 5)]
            if pt != prev:
                coords.append(pt)
            prev = pt
    return {"type": "FeatureCollection", "features": feats}


def build_city(city: dict, workdir: Path | None = None) -> dict:
    s, w, n, e = city["bbox"]
    data = None
    if workdir is not None:
        try:
            name = bbbike_name(city["slug"])
            if name:
                log.info("%s: BBBike extract %s", city["slug"], name)
                data = routes_from_pbf(f"{BBBIKE}{name}/{name}.osm.pbf", city["bbox"], workdir)
                if not data.get("elements"):
                    log.warning("%s: BBBike extract has no routes", city["slug"])
                    data = None
        except Exception as exc:
            log.warning("%s: BBBike failed (%s)", city["slug"], exc)
        regions = GEOFABRIK_REGIONS.get(city["slug"]) or []
        for region in [regions] if isinstance(regions, str) else regions:
            if data is not None:
                break
            try:
                log.info("%s: Geofabrik extract %s", city["slug"], region)
                data = routes_from_pbf(f"{GEOFABRIK}{region}-latest.osm.pbf", city["bbox"], workdir)
                if not data.get("elements"):
                    log.warning("%s: Geofabrik %s has no routes", city["slug"], region)
                    data = None
            except Exception as exc:
                log.warning("%s: Geofabrik %s failed (%s)", city["slug"], region, exc)
    if data is None:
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
         "geometry": {"type": "LineString", "coordinates": simplify(coords)}}
        for mode, colour, ref, name, coords in features
    ]}
    if data.get("lanes"):
        fc["lanes"] = lane_features(data["lanes"])
    return fc


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_transit", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cities", type=Path, default=ROOT / "config" / "transit_cities.txt")
    p.add_argument("--out", type=Path, default=ROOT / "site" / "data" / "transit")
    p.add_argument("--only", nargs="*")
    p.add_argument("--pause", type=float, default=10.0, help="seconds between cities, to be kind to Overpass")
    p.add_argument("--overpass-only", action="store_true", help="skip BBBike extracts")
    p.add_argument("--workdir", type=Path, default=ROOT / "data" / "osm")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args.out.mkdir(parents=True, exist_ok=True)
    args.workdir.mkdir(parents=True, exist_ok=True)
    cities = read_cities(args.cities)
    if args.only:
        cities = [c for c in cities if c["slug"] in args.only]
    index_path = args.out / "index.json"
    index = {c["slug"]: c for c in json.loads(index_path.read_text())["cities"]} if index_path.exists() else {}
    # Cities never built (or built longest ago) first, so a run stopped at the
    # time limit picks up where the last one left off.
    cities.sort(key=lambda c: (c["slug"] in index, index.get(c["slug"], {}).get("built", "")))
    failed = []
    for i, city in enumerate(cities):
        try:
            fc = build_city(city, None if args.overpass_only else args.workdir)
        except Exception as exc:
            log.error("%s: %s", city["slug"], exc)
            failed.append(city["slug"])
            continue
        lanes = fc.pop("lanes", None)
        path = args.out / f"{city['slug']}.json"
        path.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
        counts = {}
        for f in fc["features"] + (lanes["features"] if lanes else []):
            counts[f["properties"]["m"]] = counts.get(f["properties"]["m"], 0) + 1
        if lanes:
            lp = args.out / f"{city['slug']}.lanes.json"
            lp.write_text(json.dumps(lanes, separators=(",", ":")), encoding="utf-8")
            log.info("%s: lanes %.1f MB", city["slug"], lp.stat().st_size / 1e6)
        log.info("%s: %s, %.1f MB", city["slug"], counts, path.stat().st_size / 1e6)
        index[city["slug"]] = {**city, "modes": sorted(counts),
                               "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        index_path.write_text(json.dumps({"cities": list(index.values())}, indent=0))
        if i + 1 < len(cities):
            time.sleep(args.pause)
    if failed:
        log.warning("failed: %s", ", ".join(failed))


if __name__ == "__main__":
    main()
