"""Write the population grids as small static tiles the web page can fetch.

    python -m popradius.build_site                         # 1 km, 9 km and 55 km grids
    python -m popradius.build_site --fine R5_C11 R4_C18    # plus these 100 m GHSL tiles
    python -m popradius.build_site --fine-near 40.71,-74.0 # plus the 100 m tiles around a point

Run ``python -m popradius.fetch base`` first.  Output goes to ./site/data.

Tile format
-----------
Each level is cut into 240 x 240 cell tiles, named ``<level>/<row>/<col>.bin``
where row/col count tiles from the grid origin.  A tile holds 240*240
unsigned 32-bit integers, the population of each cell in 1/16ths of a person,
stored as four byte planes (all low bytes, then the next byte, ...) and
compressed with zlib.  Tiles that are entirely empty are not written; each
level's ``index.json`` lists the tiles that exist.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import zlib
from pathlib import Path

import numpy as np

from . import data
from .fetch import tiles_for_bbox

TILE = 240
SCALE = 16  # fixed-point steps per person

log = logging.getLogger(__name__)


def encode_tile(block: np.ndarray) -> bytes:
    full = np.zeros((TILE, TILE), dtype=np.float64)
    full[: block.shape[0], : block.shape[1]] = block
    q = np.round(np.maximum(full, 0) * SCALE).astype(np.uint32)
    planes = np.frombuffer(q.astype("<u4").tobytes(), np.uint8).reshape(-1, 4).T.copy()
    return zlib.compress(planes.tobytes(), 9)


def decode_tile(buf: bytes) -> np.ndarray:
    planes = np.frombuffer(zlib.decompress(buf), np.uint8).reshape(4, -1)
    q = planes.T.copy().view("<u4").reshape(TILE, TILE)
    return q.astype(np.float64) / SCALE


def encode_land(block: np.ndarray) -> bytes:
    full = np.zeros((TILE, TILE), dtype=np.uint8)
    full[: block.shape[0], : block.shape[1]] = block
    return zlib.compress(full.tobytes(), 9)


def write_land_level(arr: np.ndarray, out_dir: Path) -> list[str]:
    """Land fraction tiles (uint8, 0..250), same tiling as the population."""
    h, w = arr.shape
    keys = []
    for tr in range(math.ceil(h / TILE)):
        rows = np.asarray(arr[tr * TILE : (tr + 1) * TILE])
        if not rows.any():
            continue
        for tc in range(math.ceil(w / TILE)):
            block = rows[:, tc * TILE : (tc + 1) * TILE]
            if not block.any():
                continue
            p = out_dir / "land" / str(tr) / f"{tc}.bin"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(encode_land(block))
            keys.append(f"{tr}_{tc}")
    return keys


def write_array_level(arr: np.ndarray, out_dir: Path) -> list[str]:
    h, w = arr.shape
    keys = []
    for tr in range(math.ceil(h / TILE)):
        rows = np.asarray(arr[tr * TILE : (tr + 1) * TILE], dtype=np.float64)
        if not rows.any():
            continue
        for tc in range(math.ceil(w / TILE)):
            block = rows[:, tc * TILE : (tc + 1) * TILE]
            if not block.any():
                continue
            p = out_dir / str(tr) / f"{tc}.bin"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(encode_tile(block))
            keys.append(f"{tr}_{tc}")
    return keys


def write_fine_land(land_src, data_dir: Path, ghsl_key: str, out_dir: Path) -> list[str]:
    from .land import LAND_SCALE, land_tile

    R, C = (int(v) for v in ghsl_key[1:].split("_C"))
    frac = land_tile(land_src, data_dir, R, C)
    q = np.round(frac * LAND_SCALE).astype(np.uint8)
    per = data.TILE_SIZE // TILE
    keys = []
    for lr in range(per):
        for lc in range(per):
            block = q[lr * TILE : (lr + 1) * TILE, lc * TILE : (lc + 1) * TILE]
            if not block.any():
                continue
            tr, tc = (R - 1) * per + lr, (C - 1) * per + lc
            p = out_dir / "land" / str(tr) / f"{tc}.bin"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(encode_land(block))
            keys.append(f"{tr}_{tc}")
    return keys


def write_fine_tile(tif: Path, ghsl_key: str, out_dir: Path) -> list[str]:
    """Cut one 12000 x 12000 GHSL 3ss tile into 50 x 50 site tiles."""
    import rasterio

    R, C = (int(v) for v in ghsl_key[1:].split("_C"))
    per = data.TILE_SIZE // TILE  # 50
    keys = []
    with rasterio.open(tif) as ds:
        arr = ds.read(1)
    for lr in range(per):
        rows = arr[lr * TILE : (lr + 1) * TILE]
        if not rows.any():
            continue
        for lc in range(per):
            block = rows[:, lc * TILE : (lc + 1) * TILE]
            if not block.any():
                continue
            tr, tc = (R - 1) * per + lr, (C - 1) * per + lc
            p = out_dir / str(tr) / f"{tc}.bin"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(encode_tile(block))
            keys.append(f"{tr}_{tc}")
    return keys


def _dir_size(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(f.stat().st_size for f in path.rglob("*.bin"))


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m popradius.build_site", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=None)
    p.add_argument("--out", type=Path, default=Path(__file__).resolve().parent.parent / "site" / "data")
    p.add_argument("--fine", nargs="*", default=[], help="GHSL 3ss tile keys such as R5_C11")
    p.add_argument("--fine-near", action="append", default=[], metavar="LAT,LON",
                   help="add the 100 m tiles within 50 km of a point (repeatable)")
    p.add_argument("--fine-list", type=Path, help="file of GHSL tile keys, one per line, added in order "
                   "(see config/fine_tiles.txt)")
    p.add_argument("--fine-budget-mb", type=float, default=None,
                   help="with --fine-list: stop adding 100 m tiles once the 100 m data reaches this size")
    p.add_argument("--fine-all", action="store_true", help="add every 100 m tile (about 1.5 GB of output)")
    p.add_argument("--delete-raw", action="store_true", help="delete each downloaded GHSL tile after converting it")
    p.add_argument("--skip-coarse", action="store_true", help="only (re)build the 100 m tiles")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    data_dir = args.data_dir or data.default_data_dir()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)

    meta_in = json.loads((data_dir / "base" / "meta.json").read_text())
    l30 = meta_in["levels"]["30ss"]
    meta_path = out / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta.update({
        "source": meta_in["source"],
        "total_population": meta_in["total_population"],
        "tile": TILE,
        "scale": SCALE,
        "land_scale": 250,
    })
    levels = meta.setdefault("levels", {})

    if not args.skip_coarse:
        for name in ("30ss", *data.COARSE_FACTORS):
            m = meta_in["levels"][name]
            arr = np.memmap(data_dir / "base" / m["file"], dtype=np.float32, mode="r",
                            shape=(m["height"], m["width360"]))
            log.info("writing %s tiles", name)
            keys = write_array_level(arr, out / name)
            index = {"tiles": keys}
            if m.get("land"):
                land = np.fromfile(data_dir / "base" / m["land"], dtype=np.uint8).reshape(m["height"], m["width360"])
                index["land"] = write_land_level(land, out / name)
            (out / name / "index.json").write_text(json.dumps(index))
            levels[name] = {k: m[k] for k in ("left", "top", "dx", "dy", "height", "width360")}

    # 100 m level.
    tile_dir = data_dir / "fine"
    ghsl_index = data.load_tile_index(tile_dir) or data.fetch_tile_index(tile_dir)
    fine_keys = list(args.fine)
    for near in args.fine_near:
        lat, lon = (float(v) for v in near.split(","))
        dlat = 50 / 111.195
        dlon = dlat / max(math.cos(math.radians(lat)), 0.01)
        fine_keys += tiles_for_bbox(lon - dlon, lat - dlat, lon + dlon, lat + dlat, ghsl_index)
    if args.fine_list:
        for line in args.fine_list.read_text().splitlines():
            if line.strip() and not line.startswith("#"):
                fine_keys.append(line.split()[0])
    if args.fine_all:
        fine_keys += sorted(ghsl_index)
    fine_dir = out / "3ss"
    idx_path = fine_dir / "index.json"
    fidx = json.loads(idx_path.read_text()) if idx_path.exists() else {"tiles": [], "coverage": []}
    fidx.setdefault("land", [])
    fidx.setdefault("land_coverage", [])
    land_src = None
    if (data_dir / "base" / "land_30ss.u8").exists():
        import rasterio

        from .land import land_source

        land_src = rasterio.open(land_source(data_dir))
        # Add land to 100 m regions built before land data was available.
        for key in fidx["coverage"]:
            if key not in fidx["land_coverage"]:
                log.info("writing 100 m land tiles for %s", key)
                fidx["land"] += write_fine_land(land_src, data_dir, key, fine_dir)
                fidx["land_coverage"].append(key)
    fidx["ghsl"] = sorted(ghsl_index)
    budget = args.fine_budget_mb * 1e6 if args.fine_budget_mb else None
    used = _dir_size(fine_dir)
    for key in dict.fromkeys(fine_keys):
        if budget is not None and used >= budget:
            log.info("reached the %.0f MB budget for 100 m data", args.fine_budget_mb)
            break
        if key not in ghsl_index:
            log.info("%s: no GHSL tile (open ocean), skipping", key)
            continue
        if key in fidx["coverage"]:
            continue
        tif = data.fetch_tile(tile_dir, key)
        log.info("writing 100 m tiles for %s", key)
        fidx["tiles"] += write_fine_tile(tif, key, fine_dir)
        fidx["coverage"].append(key)
        if land_src is not None:
            fidx["land"] += write_fine_land(land_src, data_dir, key, fine_dir)
            fidx["land_coverage"].append(key)
        if args.delete_raw:
            tif.unlink()
        used = _dir_size(fine_dir)
        log.info("100 m data so far: %.0f MB", used / 1e6)
        # Save progress so an interrupted build can resume.
        fine_dir.mkdir(parents=True, exist_ok=True)
        idx_path.write_text(json.dumps(fidx))
    fine_dir.mkdir(parents=True, exist_ok=True)
    idx_path.write_text(json.dumps(fidx))
    levels["3ss"] = dict(left=l30["left"], top=l30["top"], dx=l30["dx"] / 10, dy=l30["dy"] / 10,
                         height=l30["height"] * 10, width360=l30["width360"] * 10,
                         ghsl_tile=data.TILE_SIZE, ghsl_cols=data.TILE_COLS)
    meta_path.write_text(json.dumps(meta, indent=2))
    log.info("done: %s", out)


if __name__ == "__main__":
    main()
