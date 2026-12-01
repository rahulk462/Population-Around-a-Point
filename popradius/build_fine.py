"""Build 100 m tiles for the regions that do not fit on GitHub Pages.

    python -m popradius.build_fine --data-dir D --out fine --skip-index pages-3ss.json

GitHub Pages holds the 100 m data for as many regions as its size budget
allows (config/fine_tiles.txt, in order).  This writes every other region's
100 m tiles, in the same layout (<out>/3ss/...), most people per megabyte
first.  The site loads them from the repository's fine-data branch for any
region its own data lacks.  The index is saved after each region, so a build
that is stopped part way can be published and resumed.
"""
from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path

from . import build_site, data

ROOT = Path(__file__).resolve().parent.parent


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_fine", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=None)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--skip-index", type=Path, default=None,
                   help="the site's 3ss/index.json: its regions are left out")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    data_dir = args.data_dir or data.default_data_dir()
    tile_dir = data_dir / "fine"
    tile_dir.mkdir(parents=True, exist_ok=True)
    ghsl = data.load_tile_index(tile_dir) or data.fetch_tile_index(tile_dir)
    ordered = [line.split()[0] for line in (ROOT / "config" / "fine_tiles.txt").read_text().splitlines()
               if line.strip() and not line.startswith("#")]
    keys = list(dict.fromkeys([*ordered, *sorted(ghsl)]))
    skip = set()
    if args.skip_index and args.skip_index.exists():
        skip = set(json.loads(args.skip_index.read_text()).get("coverage", []))
    keys = [k for k in keys if k in ghsl and k not in skip]
    logging.info("%d regions to build (%d already on the site)", len(keys), len(skip))
    build_site.main(["--data-dir", str(data_dir), "--out", str(args.out), "--skip-coarse", "--delete-raw",
                     "--fine", *keys])


if __name__ == "__main__":
    main()
