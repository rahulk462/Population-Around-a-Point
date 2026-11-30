"""Build 1 km population grids for every GHS-POP epoch, 1975 to 2030.

    python -m popradius.build_history --out history             # all 12 epochs
    python -m popradius.build_history --out history --years 1975 2025

For each year, the global 30 arc-second (~1 km) grid is downloaded from the
JRC and written as web tiles at 1 km, 9 km and 55 km, in the same format as
site/data but counted in whole people (scale 1) to keep the files small:
<out>/E<year>/meta.json and <out>/E<year>/<level>/....  The site's change
over time slider reads them from the repository's history-data branch.
"""
from __future__ import annotations

import argparse
import json
import logging
import shutil
from pathlib import Path

import numpy as np

from . import build_site, data

log = logging.getLogger(__name__)
YEARS = list(range(1975, 2031, 5))


def build_year(year: int, out: Path, work: Path) -> float:
    data_dir = work / f"E{year}"
    raw = data_dir / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    url = data.URL_30SS.replace("E2025", f"E{year}")
    zip_path = raw / url.rsplit("/", 1)[1]
    if not zip_path.exists():
        data._download(url, zip_path)
    data.build_base(data_dir, zip_path)
    zip_path.unlink(missing_ok=True)
    meta_in = json.loads((data_dir / "base" / "meta.json").read_text())
    dest = out / f"E{year}"
    if dest.exists():
        shutil.rmtree(dest)
    levels = {}
    build_site.SCALE = 1  # whole people
    for name in ("30ss", *data.COARSE_FACTORS):
        m = meta_in["levels"][name]
        arr = np.memmap(data_dir / "base" / m["file"], dtype=np.float32, mode="r", shape=(m["height"], m["width360"]))
        keys = build_site.write_array_level(arr, dest / name)
        (dest / name / "index.json").write_text(json.dumps({"tiles": keys}))
        levels[name] = {k: m[k] for k in ("left", "top", "dx", "dy", "height", "width360")}
        del arr
    meta = {
        "source": f"GHS-POP R2023A, epoch {year}, EPSG:4326 (JRC)",
        "year": year,
        "total_population": meta_in["total_population"],
        "tile": build_site.TILE,
        "scale": 1,
        "levels": levels,
    }
    (dest / "meta.json").write_text(json.dumps(meta, indent=2))
    shutil.rmtree(data_dir)
    return meta_in["total_population"]


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_history", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--work", type=Path, default=Path("data") / "history-work")
    p.add_argument("--years", type=int, nargs="*", default=YEARS)
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args.out.mkdir(parents=True, exist_ok=True)
    index_path = args.out / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {"years": {}}
    for year in args.years:
        log.info("== %d", year)
        total = build_year(year, args.out, args.work)
        index["years"][str(year)] = {"total_population": total}
        index_path.write_text(json.dumps(index, indent=1))
        log.info("%d: %.0f people, %.0f MB so far", year, total,
                 sum(f.stat().st_size for f in args.out.rglob("*") if f.is_file()) / 1e6)


if __name__ == "__main__":
    main()
