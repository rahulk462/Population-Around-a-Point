"""Refresh the simplified NYC boundary files used by NYC mode (site/nyc/*.json).

    python -m popradius.fetch_nyc_boundaries

Each comes from NYC Open Data, simplified on the server to about 5 m and
rounded to 5 decimal places, so the five files total about 2 MB.  The city
limits outline (citylimits.json) is merged from the borough boundaries and
needs shapely.
"""
from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "site" / "nyc"
BOUNDARIES = {
    "cd": ("5crt-au7u", "boro_cd"),
    "council": ("872g-cjhh", "coundist"),
    "nta": ("9nt8-h7nd", "nta2020,ntaname,boroname,ntatype"),
    "schooldist": ("8ugf-3d8u", "schooldist"),
    "eszone": ("cmjf-yawu", "label,dbn,schooldist"),
}


def _round(c):
    return [_round(x) for x in c] if isinstance(c[0], list) else [round(c[0], 5), round(c[1], 5)]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for key, (dataset, fields) in BOUNDARIES.items():
        q = urllib.parse.urlencode({"$select": f"{fields},simplify_preserve_topology(the_geom,0.00005) as g", "$limit": 5000})
        url = f"https://data.cityofnewyork.us/resource/{dataset}.geojson?{q}"
        with urllib.request.urlopen(url, timeout=120) as r:
            d = json.load(r)
        d["features"] = [f for f in d["features"] if f.get("geometry")]
        for f in d["features"]:
            f["geometry"]["coordinates"] = _round(f["geometry"]["coordinates"])
        (OUT / f"{key}.json").write_text(json.dumps(d, separators=(",", ":")))
        print(key, len(d["features"]))
    city_limits()


def city_limits():
    """The city's legal limits (the five boroughs with their water areas,
    NYC Open Data wh2p-dxnf) merged into one outline: citylimits.json."""
    from shapely.geometry import mapping, shape  # pip install shapely
    from shapely.ops import unary_union

    q = urllib.parse.urlencode({"$select": "boroname,the_geom", "$limit": 10})
    with urllib.request.urlopen(f"https://data.cityofnewyork.us/resource/wh2p-dxnf.geojson?{q}", timeout=120) as r:
        d = json.load(r)
    merged = unary_union([shape(f["geometry"]).buffer(0) for f in d["features"]]).simplify(0.00005)
    geom = mapping(merged)
    geom["coordinates"] = _round(json.loads(json.dumps(geom["coordinates"])))
    out = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"name": "New York City limits"}, "geometry": geom}]}
    (OUT / "citylimits.json").write_text(json.dumps(out, separators=(",", ":")))
    print("citylimits", geom["type"])


if __name__ == "__main__":
    main()
