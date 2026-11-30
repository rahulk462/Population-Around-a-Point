"""Download population data.

    python -m popradius.fetch base                      # 1 km global grid and land/water data
                                                        # (~2.6 GB download, ~6 GB on disk)
    python -m popradius.fetch fine --near 51.5,-0.12    # 100 m tiles around a point
    python -m popradius.fetch fine --bbox -1,51,1,52    # 100 m tiles covering lon/lat box
    python -m popradius.fetch fine --all                # every 100 m tile (~12 GB download, ~150 GB on disk)

Data goes to ./data, or to $POP_DATA_DIR if set.
"""
from __future__ import annotations

import argparse
import logging
import math
from pathlib import Path

from . import data


def tiles_for_bbox(min_lon, min_lat, max_lon, max_lat, index):
    top = 89.0995833
    size_deg = 10.0
    keys = []
    r_lo = max(int(math.floor((top - max_lat) / size_deg)), 0)
    r_hi = int(math.floor((top - min_lat) / size_deg))
    c_lo = int(math.floor((min_lon + 180.0079) / size_deg))
    c_hi = int(math.floor((max_lon + 180.0079) / size_deg))
    for r in range(r_lo, r_hi + 1):
        for c in range(c_lo, c_hi + 1):
            key = f"R{r + 1}_C{c % data.TILE_COLS + 1}"
            if key in index:
                keys.append(key)
    return keys


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.fetch", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=None)
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("base", help="download the 1 km global grid and build coarser grids")
    b.add_argument("--zip", type=Path, help="use an already-downloaded 30ss zip")
    b.add_argument("--no-land", action="store_true", help="skip the land/water data (2.1 GB download)")
    f = sub.add_parser("fine", help="download 100 m tiles")
    g = f.add_mutually_exclusive_group(required=True)
    g.add_argument("--near", help="LAT,LON: the tiles within --radius km of a point")
    g.add_argument("--bbox", help="MIN_LON,MIN_LAT,MAX_LON,MAX_LAT")
    g.add_argument("--all", action="store_true")
    f.add_argument("--radius", type=float, default=100.0, help="km, with --near (default 100)")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    data_dir = args.data_dir or data.default_data_dir()

    if args.cmd == "base":
        data.build_base(data_dir, args.zip)
        if not args.no_land:
            from . import land

            land.build_land_levels(data_dir)
        tile_dir = data_dir / "fine"
        data.fetch_tile_index(tile_dir)
        print(f"Done. Data in {data_dir}")
        return

    tile_dir = data_dir / "fine"
    index = data.load_tile_index(tile_dir) or data.fetch_tile_index(tile_dir)
    if args.all:
        keys = sorted(index)
    elif args.near:
        lat, lon = (float(v) for v in args.near.split(","))
        dlat = args.radius / 111.195
        dlon = dlat / max(math.cos(math.radians(lat)), 0.01)
        keys = tiles_for_bbox(lon - dlon, lat - dlat, lon + dlon, lat + dlat, index)
    else:
        keys = tiles_for_bbox(*(float(v) for v in args.bbox.split(",")), index)
    for i, k in enumerate(keys, 1):
        print(f"[{i}/{len(keys)}] {k}", flush=True)
        data.fetch_tile(tile_dir, k)
    print("Done.")


if __name__ == "__main__":
    main()
