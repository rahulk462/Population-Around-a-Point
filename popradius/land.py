"""Land fraction on the population grids, from GHS-LAND R2022A.

GHS-LAND gives, for each 100 m cell of a Mollweide grid, the fraction of the
cell that is land (0 to 10000), with open ocean as no-data.  Densities are
computed over land area only, so lakes, rivers and sea inside a circle do
not dilute them.

The land fraction is resampled (area-weighted average) onto the population
grids one 10-degree GHSL tile at a time: straight onto the 30 arc-second grid
(then averaged up to the coarser grids), and onto the 3 arc-second grid for the
regions that have 100 m population data.
"""
from __future__ import annotations

import json
import logging
import shutil
import zipfile
from pathlib import Path

import numpy as np

from . import data

log = logging.getLogger(__name__)

URL_LAND = (
    "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_LAND_GLOBE_R2022A/"
    "GHS_LAND_E2018_GLOBE_R2022A_54009_100/V1-0/GHS_LAND_E2018_GLOBE_R2022A_54009_100_V1_0.zip"
)
TILE_ROWS = 18


def land_source(data_dir: Path) -> Path:
    raw = data_dir / "raw"
    tif = raw / "ghs_land_100m_54009.tif"
    if tif.exists():
        return tif
    zpath = raw / URL_LAND.rsplit("/", 1)[1]
    if not zpath.exists():
        data._download(URL_LAND, zpath)
    with zipfile.ZipFile(zpath) as z:
        member = next(n for n in z.namelist() if n.endswith(".tif"))
        with z.open(member) as src, open(tif, "wb") as dst:
            shutil.copyfileobj(src, dst, length=1 << 20)
    zpath.unlink()
    return tif


def fine_grid(data_dir: Path):
    meta = json.loads((data_dir / "base" / "meta.json").read_text())
    m = meta["levels"]["30ss"]
    return m["left"], m["top"], m["dx"] / 10, m["dy"] / 10


def land_tile(src, data_dir: Path, row: int, col: int, factor: int = 1) -> np.ndarray:
    """Land fraction (0..1, float32) over GHSL 3ss tile R{row}_C{col}.

    ``factor`` coarsens the output: 1 gives the 3ss cells, 10 gives 30ss cells.
    """
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject, transform_bounds
    from rasterio.windows import from_bounds

    left, top, dx, dy = fine_grid(data_dir)
    T = data.TILE_SIZE
    w = left + (col - 1) * T * dx
    n = top - (row - 1) * T * dy
    e, s = w + T * dx, n - T * dy
    out = np.zeros((T // factor, T // factor), dtype=np.float32)
    s_c, n_c = max(s, -89.999), min(n, 89.999)
    if s_c >= n_c:
        return out
    xmin, ymin, xmax, ymax = transform_bounds("EPSG:4326", src.crs, max(w, -180), s_c, min(e, 180), n_c, densify_pts=101)
    if e > 180:  # the last column of tiles reaches slightly past 180 degrees
        _, _, xmax, _ = transform_bounds("EPSG:4326", src.crs, w, s_c, 180, n_c, densify_pts=101)
    win = from_bounds(xmin - 1000, ymin - 1000, xmax + 1000, ymax + 1000, src.transform)
    win = win.round_offsets().round_lengths().intersection(rasterio.windows.Window(0, 0, src.width, src.height))
    # Cheap look at a decimated copy first: most tiles are all ocean.
    peek = src.read(1, window=win, out_shape=(max(int(win.height) // 32, 1), max(int(win.width) // 32, 1)))
    if not ((peek > 0) & (peek != 65535)).any():
        # Might still hold small islands; check at full resolution only if the
        # decimated copy has any non-ocean value at all.
        if (peek == 65535).all():
            return out
    arr = src.read(1, window=win)
    if not ((arr > 0) & (arr != 65535)).any():
        return out
    arr = np.where(arr == 65535, 0, arr).astype(np.float32) / 10000.0
    reproject(
        arr, out,
        src_transform=src.window_transform(win), src_crs=src.crs,
        dst_transform=from_origin(w, n, dx * factor, dy * factor), dst_crs="EPSG:4326",
        resampling=Resampling.average, num_threads=4,
    )
    np.clip(out, 0, 1, out=out)
    return out


def build_land_levels(data_dir: Path) -> None:
    """Write land fraction for the 30ss, 5m and 30m grids as uint8 (0..250) arrays."""
    import rasterio

    meta_path = data_dir / "base" / "meta.json"
    meta = json.loads(meta_path.read_text())
    m30 = meta["levels"]["30ss"]
    H, W = m30["height"], m30["width360"]
    base = data_dir / "base"
    land30 = np.zeros((H, W), dtype=np.float32)
    per = data.TILE_SIZE // 10  # 30ss cells per GHSL tile side
    with rasterio.open(land_source(data_dir)) as src:
        for row in range(1, TILE_ROWS + 1):
            for col in range(1, data.TILE_COLS + 1):
                r0, c0 = (row - 1) * per, (col - 1) * per
                rows = min(per, H - r0)
                if rows <= 0:
                    continue
                agg = land_tile(src, data_dir, row, col, factor=10)
                land30[r0 : r0 + rows, c0 : c0 + per] = agg[:rows]
            log.info("land: tile row %d of %d done", row, TILE_ROWS)
    _save_u8(land30, base / "land_30ss.u8")
    meta["levels"]["30ss"]["land"] = "land_30ss.u8"
    for name, f in data.COARSE_FACTORS.items():
        h2 = -(-H // f)
        pad = h2 * f - H
        x = np.vstack([land30, np.zeros((pad, W), np.float32)]) if pad else land30
        agg = x.reshape(h2, f, W // f, f).mean(axis=(1, 3))
        _save_u8(agg, base / f"land_{name}.u8")
        meta["levels"][name]["land"] = f"land_{name}.u8"
    meta_path.write_text(json.dumps(meta, indent=2))


LAND_SCALE = 250


def _save_u8(frac: np.ndarray, path: Path) -> None:
    np.round(np.clip(frac, 0, 1) * LAND_SCALE).astype(np.uint8).tofile(path)
