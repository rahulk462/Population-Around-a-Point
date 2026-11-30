"""Population grids at several resolutions, and how to download them.

Data source: GHS-POP R2023A, epoch 2025, WGS84 (EPSG:4326), from the European
Commission's Joint Research Centre.
https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php

Levels (finest first):

* ``3ss``  3 arc-seconds (~100 m).  Downloaded on demand as 10 x 10 degree
  tiles (3 MB to 300 MB each); the full set is 12 GB zipped.
* ``30ss`` 30 arc-seconds (~1 km).  One global file, converted once to a
  float32 array that is memory-mapped (3.7 GB on disk).
* ``5m``   5 arc-minutes (~9 km), summed from 30ss.
* ``30m``  30 arc-minutes (~55 km), summed from 30ss.

Every level shares one grid origin, so coarse cells are exact sums of fine cells.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import tempfile
import threading
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

log = logging.getLogger(__name__)

GHSL_ROOT = "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A"
URL_30SS = (
    f"{GHSL_ROOT}/GHS_POP_E2025_GLOBE_R2023A_4326_30ss/V1-0/"
    "GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.zip"
)
URL_3SS_TILES = f"{GHSL_ROOT}/GHS_POP_E2025_GLOBE_R2023A_4326_3ss/V1-0/tiles/"
TILE_NAME = "GHS_POP_E2025_GLOBE_R2023A_4326_3ss_V1_0_R{row}_C{col}"

# The 3ss tiles are 12000 x 12000 cells; the global grid is 36 x 18 tiles.
TILE_SIZE = 12000
TILE_COLS = 36

COARSE_FACTORS = {"5m": 10, "30m": 60}


def default_data_dir() -> Path:
    env = os.environ.get("POP_DATA_DIR")
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "data"


# ---------------------------------------------------------------------------
# Grid levels
# ---------------------------------------------------------------------------

@dataclass
class GridInfo:
    name: str
    left: float  # longitude of the west edge of column 0
    top: float  # latitude of the north edge of row 0
    dx: float  # cell width in degrees
    dy: float  # cell height in degrees (positive)
    height: int  # number of rows with data
    width360: int  # columns in 360 degrees of longitude

    @property
    def cell_km(self) -> float:
        return self.dy * 111.195  # north-south size of a cell

    def to_pixel(self, lonlat: np.ndarray) -> np.ndarray:
        px = (lonlat[:, 0] - self.left) / self.dx
        py = (self.top - lonlat[:, 1]) / self.dy
        return np.column_stack([px, py])

    def row_areas_km2(self, r0: int, r1: int) -> np.ndarray:
        """Area of one cell in each row r0..r1-1."""
        from .geometry import EARTH_RADIUS_KM

        rows = np.arange(r0, r1 + 1)
        lat_edges = np.radians(np.clip(self.top - rows * self.dy, -90.0, 90.0))
        s = np.sin(lat_edges)
        return EARTH_RADIUS_KM**2 * np.radians(self.dx) * (s[:-1] - s[1:])


class ArrayLevel:
    """A global level stored as a float32 array on disk (memory-mapped)."""

    def __init__(self, info: GridInfo, path: Path):
        self.info = info
        self.path = path
        self.arr = np.memmap(path, dtype=np.float32, mode="r", shape=(info.height, info.width360))

    def available(self, c0: int, c1: int, r0: int, r1: int) -> tuple[bool, list[str]]:
        return True, []

    def read(self, r0: int, r1: int, c0: int, c1: int) -> np.ndarray:
        """Rows r0..r1, columns c0..c1 (columns wrap around the globe)."""
        out = np.zeros((r1 - r0, c1 - c0), dtype=np.float32)
        rr0, rr1 = max(r0, 0), min(r1, self.info.height)
        if rr0 >= rr1:
            return out
        W = self.info.width360
        c = c0
        while c < c1:
            cw = c % W
            n = min(c1 - c, W - cw)
            out[rr0 - r0 : rr1 - r0, c - c0 : c - c0 + n] = self.arr[rr0:rr1, cw : cw + n]
            c += n
        return out


class TiledLevel:
    """The 3 arc-second level, read from downloaded GHSL tiles."""

    def __init__(self, info: GridInfo, tile_dir: Path, fetcher: "TileFetcher | None"):
        self.info = info
        self.tile_dir = tile_dir
        self.fetcher = fetcher
        self.index = load_tile_index(tile_dir)
        self._handles: dict[str, object] = {}
        self._lock = threading.Lock()

    def tile_path(self, row: int, col: int) -> Path:
        return self.tile_dir / f"R{row}_C{col}.tif"

    def _tiles_for(self, r0: int, r1: int, c0: int, c1: int):
        for tr in range(max(r0, 0) // TILE_SIZE, (max(r1, 1) - 1) // TILE_SIZE + 1):
            for tc_unwrapped in range(c0 // TILE_SIZE, (c1 - 1) // TILE_SIZE + 1):
                yield tr, tc_unwrapped

    def available(self, r0: int, r1: int, c0: int, c1: int) -> tuple[bool, list[str]]:
        """Whether every tile this window needs is on disk; also lists the missing ones."""
        if self.index is None:
            return False, []
        missing = []
        for tr, tcu in self._tiles_for(r0, r1, c0, c1):
            row, col = tr + 1, tcu % TILE_COLS + 1
            key = f"R{row}_C{col}"
            if key in self.index and not self.tile_path(row, col).exists():
                missing.append(key)
        return not missing, missing

    def _open(self, row: int, col: int):
        import rasterio

        key = f"R{row}_C{col}"
        with self._lock:
            h = self._handles.get(key)
            if h is None:
                h = rasterio.open(self.tile_path(row, col))
                self._handles[key] = h
            return h

    def read(self, r0: int, r1: int, c0: int, c1: int) -> np.ndarray:
        from rasterio.windows import Window

        out = np.zeros((r1 - r0, c1 - c0), dtype=np.float32)
        for tr, tcu in self._tiles_for(r0, r1, c0, c1):
            row, col = tr + 1, tcu % TILE_COLS + 1
            if f"R{row}_C{col}" not in (self.index or {}):
                continue  # open ocean: no tile, no people
            # Window inside this tile, in unwrapped global coordinates.
            gr0, gr1 = max(r0, tr * TILE_SIZE), min(r1, (tr + 1) * TILE_SIZE)
            gc0, gc1 = max(c0, tcu * TILE_SIZE), min(c1, (tcu + 1) * TILE_SIZE)
            if gr0 >= gr1 or gc0 >= gc1:
                continue
            ds = self._open(row, col)
            lr, lc = gr0 - tr * TILE_SIZE, gc0 - tcu * TILE_SIZE
            hh = min(gr1 - gr0, ds.height - lr)
            ww = min(gc1 - gc0, ds.width - lc)
            if hh <= 0 or ww <= 0:
                continue
            block = ds.read(1, window=Window(lc, lr, ww, hh)).astype(np.float32)
            np.maximum(block, 0, out=block)
            out[gr0 - r0 : gr0 - r0 + hh, gc0 - c0 : gc0 - c0 + ww] = block
        return out


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------

def load_levels(data_dir: Path | None = None, auto_fetch: bool = True):
    """Return the available levels, finest first."""
    data_dir = Path(data_dir or default_data_dir())
    meta_path = data_dir / "base" / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(
            f"No population data in {data_dir}. Run: python -m popradius.fetch base"
        )
    meta = json.loads(meta_path.read_text())
    levels = []
    fine = meta["levels"]["30ss"]
    fine_info = GridInfo(
        name="3ss",
        left=fine["left"],
        top=fine["top"],
        dx=fine["dx"] / 10,
        dy=fine["dy"] / 10,
        height=fine["height"] * 10,
        width360=fine["width360"] * 10,
    )
    tile_dir = data_dir / "fine"
    if (tile_dir / "tiles.json").exists():
        fetcher = TileFetcher(tile_dir) if auto_fetch else None
        levels.append(TiledLevel(fine_info, tile_dir, fetcher))
    for name in ("30ss", *COARSE_FACTORS):
        m = meta["levels"][name]
        info = GridInfo(name=name, **{k: m[k] for k in ("left", "top", "dx", "dy", "height", "width360")})
        levels.append(ArrayLevel(info, data_dir / "base" / m["file"]))
    return levels


def load_tile_index(tile_dir: Path):
    p = tile_dir / "tiles.json"
    if not p.exists():
        return None
    return json.loads(p.read_text())


# ---------------------------------------------------------------------------
# Downloading
# ---------------------------------------------------------------------------

def _download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("downloading %s", url)
    with urllib.request.urlopen(url) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, length=1 << 20)
    tmp.replace(dest)


def fetch_tile_index(tile_dir: Path) -> dict:
    """List the 3ss tiles that exist (tiles over open ocean are not published)."""
    with urllib.request.urlopen(URL_3SS_TILES) as r:
        html = r.read().decode("utf-8", "replace")
    index = {}
    for m in re.finditer(r'_R(\d+)_C(\d+)\.zip"', html):
        index[f"R{m.group(1)}_C{m.group(2)}"] = True
    if not index:
        raise RuntimeError("could not read the tile listing from " + URL_3SS_TILES)
    tile_dir.mkdir(parents=True, exist_ok=True)
    (tile_dir / "tiles.json").write_text(json.dumps(index, indent=0, sort_keys=True))
    return index


def fetch_tile(tile_dir: Path, key: str) -> Path:
    row, col = re.fullmatch(r"R(\d+)_C(\d+)", key).groups()
    dest = tile_dir / f"R{row}_C{col}.tif"
    if dest.exists():
        return dest
    name = TILE_NAME.format(row=row, col=col)
    with tempfile.TemporaryDirectory(dir=tile_dir) as tmp:
        zpath = Path(tmp) / f"{name}.zip"
        _download(URL_3SS_TILES + f"{name}.zip", zpath)
        with zipfile.ZipFile(zpath) as z:
            member = next(n for n in z.namelist() if n.endswith(".tif"))
            with z.open(member) as src, open(Path(tmp) / "t.tif", "wb") as dst:
                shutil.copyfileobj(src, dst, length=1 << 20)
        (Path(tmp) / "t.tif").replace(dest)
    return dest


class TileFetcher:
    """Downloads missing 3ss tiles in a background thread."""

    def __init__(self, tile_dir: Path):
        self.tile_dir = tile_dir
        self.pending: set[str] = set()
        self.failed: dict[str, str] = {}
        self._lock = threading.Lock()

    def request(self, keys: list[str]) -> None:
        with self._lock:
            new = [k for k in keys if k not in self.pending and k not in self.failed]
            self.pending.update(new)
        for k in new:
            threading.Thread(target=self._run, args=(k,), daemon=True).start()

    def _run(self, key: str) -> None:
        try:
            fetch_tile(self.tile_dir, key)
        except Exception as exc:  # report, do not crash the server
            log.warning("tile %s failed: %s", key, exc)
            with self._lock:
                self.failed[key] = str(exc)
        finally:
            with self._lock:
                self.pending.discard(key)


def build_base(data_dir: Path, zip_path: Path | None = None) -> None:
    """Download the global 30ss grid and build the 30ss, 5m and 30m levels."""
    import rasterio
    from rasterio.windows import Window

    base = data_dir / "base"
    base.mkdir(parents=True, exist_ok=True)
    raw = data_dir / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    if zip_path is None:
        zip_path = raw / URL_30SS.rsplit("/", 1)[1]
        if not zip_path.exists():
            _download(URL_30SS, zip_path)
    tif = raw / "ghs_pop_2025_30ss.tif"
    if not tif.exists():
        with zipfile.ZipFile(zip_path) as z:
            member = next(n for n in z.namelist() if n.endswith(".tif"))
            with z.open(member) as src, open(tif, "wb") as dst:
                shutil.copyfileobj(src, dst, length=1 << 20)

    with rasterio.open(tif) as ds:
        t = ds.transform
        dx, dy = t.a, -t.e
        width360 = int(round(360.0 / dx))
        height = ds.height
        log.info("30ss grid: %d x %d (file is %d wide)", height, width360, ds.width)
        out = np.memmap(base / "pop_30ss.f32", dtype=np.float32, mode="w+", shape=(height, width360))
        step = 1024
        for r in range(0, height, step):
            n = min(step, height - r)
            block = ds.read(1, window=Window(0, r, ds.width, n))
            np.maximum(block, 0, out=block)
            row = block[:, :width360].copy()
            # Columns beyond 360 degrees are the same places as the first
            # columns, so fold them back in.
            extra = block[:, width360:]
            row[:, : extra.shape[1]] += extra
            out[r : r + n] = row
        out.flush()
        total = float(np.sum(out, dtype=np.float64))
        log.info("30ss total population: %.0f", total)

        meta = {
            "source": "GHS-POP R2023A, epoch 2025, EPSG:4326 (JRC)",
            "total_population": total,
            "levels": {
                "30ss": dict(file="pop_30ss.f32", left=t.c, top=t.f, dx=dx, dy=dy, height=height, width360=width360)
            },
        }
        for name, f in COARSE_FACTORS.items():
            h2 = -(-height // f)
            w2 = width360 // f
            agg = np.zeros((h2, w2), dtype=np.float64)
            for r in range(0, h2, 64):
                rr = slice(r * f, min((r + 64) * f, height))
                block = np.asarray(out[rr], dtype=np.float64)
                pad = (-block.shape[0]) % f
                if pad:
                    block = np.vstack([block, np.zeros((pad, block.shape[1]))])
                nrows = block.shape[0] // f
                agg[r : r + nrows] = block.reshape(nrows, f, w2, f).sum(axis=(1, 3))
            arr = np.memmap(base / f"pop_{name}.f32", dtype=np.float32, mode="w+", shape=(h2, w2))
            arr[:] = agg
            arr.flush()
            meta["levels"][name] = dict(
                file=f"pop_{name}.f32", left=t.c, top=t.f, dx=dx * f, dy=dy * f, height=h2, width360=w2
            )
        (base / "meta.json").write_text(json.dumps(meta, indent=2))
