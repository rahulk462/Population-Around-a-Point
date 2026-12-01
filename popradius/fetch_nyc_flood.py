"""NYC Stormwater Flood Map (moderate storm, 2.13 in/hr, with 2050 sea level
rise) as a small paletted PNG for NYC mode: site/nyc/flood2050.png and
site/nyc/flood2050.json (its bounds and palette).

Each pixel is about 22 m.  Palette index 0 is dry, 1 is nuisance flooding
(4 in to 1 ft), 2 is deep and contiguous flooding (over 1 ft) and 3 is
future high tides.  NYC mode draws the PNG on the map and counts its pixels
inside a circle or shape to say how much of it floods.

Source: NYC Open Data, NYC Stormwater Flood Maps (9i7c-xyvv), NYC Mayor's
Office of Climate and Environmental Justice.

    python -m popradius.fetch_nyc_flood [--zip NYCFloodStormwaterFloodMaps.zip]
Needs pyogrio, pyproj and Pillow.
"""
from __future__ import annotations

import argparse
import glob
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

URL = ("https://data.cityofnewyork.us/api/views/9i7c-xyvv/files/"
       "6ce7b252-a38c-47ae-a823-680f443227e5?filename=NYCFloodStormwaterFloodMaps.zip")
OUT = Path(__file__).resolve().parent.parent / "site" / "nyc"
W, S, E, N = -74.2600, 40.4950, -73.6990, 40.9160
DLON, DLAT = 0.00026, 0.0002
PALETTE = [(0, 0, 0), (96, 165, 250), (29, 78, 216), (124, 58, 237)]
LABELS = ["dry", "nuisance flooding (4 in to 1 ft)", "deep and contiguous flooding (over 1 ft)", "future high tides"]


def main(argv=None) -> None:
    import numpy as np
    from PIL import Image, ImageDraw
    from pyogrio.raw import read
    from pyproj import Transformer
    import shapely

    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", type=Path)
    args = ap.parse_args(argv)
    work = Path(tempfile.mkdtemp())
    zpath = args.zip
    if not zpath:
        zpath = work / "flood.zip"
        subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(zpath), URL], check=True)
    with zipfile.ZipFile(zpath) as z:
        z.extractall(work)
    gdb = glob.glob(str(work / "**" / "*Moderate*2050*.gdb"), recursive=True)[0]
    meta, _, geoms, fields = read(gdb)
    cats = fields[list(meta["fields"]).index("Flooding_Category")]

    w = round((E - W) / DLON)
    h = round((N - S) / DLAT)
    to_ll = Transformer.from_crs(meta["crs"], "EPSG:4326", always_xy=True)
    out = np.zeros((h, w), dtype=np.uint8)
    for cat in (1, 2, 3):  # later categories win where they overlap
        mask = Image.new("1", (w, h), 0)
        draw = ImageDraw.Draw(mask)
        for g, c in zip(geoms, cats):
            if int(c) != cat:
                continue
            geom = shapely.force_2d(shapely.from_wkb(g))
            parts = geom.geoms if hasattr(geom, "geoms") else [geom]
            for poly in parts:
                for k, ring in enumerate([poly.exterior, *poly.interiors]):
                    xs, ys = ring.xy
                    lon, lat = to_ll.transform(np.asarray(xs), np.asarray(ys))
                    px = list(zip(((lon - W) / DLON).tolist(), ((N - lat) / DLAT).tolist()))
                    if len(px) >= 3:
                        draw.polygon(px, fill=1 if k == 0 else 0)
        out[np.asarray(mask, dtype=bool)] = cat
        print("category", cat, int((out == cat).sum()), "pixels")
    img = Image.fromarray(out, mode="P")
    img.putpalette([v for rgb in PALETTE for v in rgb] + [0] * (768 - 3 * len(PALETTE)))
    img.info["transparency"] = 0
    img.save(OUT / "flood2050.png", optimize=True, transparency=0)
    (OUT / "flood2050.json").write_text(json.dumps({
        "bounds": [W, S, E, N], "width": w, "height": h, "palette": PALETTE, "labels": LABELS,
        "source": "NYC Stormwater Flood Map - Moderate Flood (2.13 inches per hr) with 2050 Sea Level Rise",
    }))
    print(f"{w}x{h} -> {OUT / 'flood2050.png'} ({(OUT / 'flood2050.png').stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
