"""Population inside a circle or polygon, choosing the right grid for the size."""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field

import numpy as np

from . import geometry

# Largest window (in cells) we are willing to process at each level.  A window
# of 16 million cells takes roughly half a second.
CELL_BUDGET = {"3ss": 16_000_000, "30ss": 25_000_000, "5m": 25_000_000, "30m": 25_000_000}


@dataclass
class Result:
    population: float
    area_km2: float
    level: str
    cell_m: float
    cells: int
    ms: float
    notes: list[str] = field(default_factory=list)

    def as_dict(self):
        return {
            "population": self.population,
            "area_km2": self.area_km2,
            "density_per_km2": self.population / self.area_km2 if self.area_km2 > 0 else None,
            "resolution": self.level,
            "cell_size_m": round(self.cell_m),
            "cells": self.cells,
            "ms": round(self.ms, 1),
            "notes": self.notes,
        }


LEVEL_LABEL = {"3ss": "100 m", "30ss": "1 km", "5m": "9 km", "30m": "55 km"}


class Estimator:
    def __init__(self, levels):
        self.levels = levels  # finest first

    def _window(self, info, ring):
        pix = info.to_pixel(ring)
        r0 = int(math.floor(pix[:, 1].min()))
        r1 = int(math.ceil(pix[:, 1].max()))
        c0 = int(math.floor(pix[:, 0].min()))
        c1 = int(math.ceil(pix[:, 0].max()))
        r0c, r1c = max(r0, 0), min(r1, info.height)
        return pix, r0, r1, c0, c1, r0c, r1c

    def pick_level(self, ring, finest: str | None = None):
        """Finest level whose window fits the budget and whose data is on disk."""
        notes = []
        names = [lv.info.name for lv in self.levels]
        start = names.index(finest) if finest in names else 0
        for lv in self.levels[start:]:
            info = lv.info
            _, r0, r1, c0, c1, r0c, r1c = self._window(info, ring)
            cells = max(r1c - r0c, 0) * (c1 - c0)
            if cells > CELL_BUDGET.get(info.name, 25_000_000):
                continue
            ok, missing = lv.available(r0c, r1c, c0, c1)
            if not ok:
                fetcher = getattr(lv, "fetcher", None)
                if fetcher is not None and missing:
                    fetcher.request(missing)
                    notes.append(
                        f"100 m data for this area is downloading ({len(missing)} tile"
                        f"{'s' if len(missing) > 1 else ''}); run the estimate again in a minute "
                        "for a sharper result."
                    )
                elif missing:
                    notes.append(
                        "100 m data for this area is not downloaded; using a coarser grid. "
                        "Run `python -m popradius.fetch fine --near LAT,LON` to add it."
                    )
                continue
            return lv, notes
        raise ValueError("shape is too large")

    def estimate_ring(self, ring: np.ndarray, finest: str | None = None) -> Result:
        t0 = time.perf_counter()
        lv, notes = self.pick_level(ring, finest)
        info = lv.info
        pix, r0, r1, c0, c1, r0c, r1c = self._window(info, ring)
        if r1c <= r0c or c1 <= c0:
            return Result(0.0, 0.0, info.name, info.cell_km * 1000, 0, 0.0, notes)
        # Rasterise only the rows that have data.
        local = pix - np.array([c0, r0c])
        cov = geometry.coverage(local, r1c - r0c, c1 - c0)
        data = lv.read(r0c, r1c, c0, c1)
        pop = float(np.einsum("ij,ij->", cov, data, dtype=np.float64)) if cov.size else 0.0
        areas = info.row_areas_km2(r0c, r1c)
        area = float(cov.sum(axis=1) @ areas)
        # Rows outside the data grid (polar regions) still have area.
        if r0 < r0c or r1 > r1c:
            area = geometry.ring_area_km2(ring)
        ms = (time.perf_counter() - t0) * 1000
        return Result(pop, area, info.name, info.cell_km * 1000, cov.size, ms, notes)

    # -- public API ----------------------------------------------------------

    def circle(self, lat: float, lon: float, radius_km: float) -> Result:
        if not (-90 <= lat <= 90):
            raise ValueError("latitude must be between -90 and 90")
        lon = (lon + 180.0) % 360.0 - 180.0
        # Pick the level first using a coarse ring, then build the ring with
        # enough vertices for that level's cell size.
        coarse = geometry.geodesic_circle(lat, lon, radius_km, 256)
        lv, _ = self.pick_level(coarse)
        n = geometry.circle_vertex_count(radius_km, lv.info.cell_km)
        ring = geometry.geodesic_circle(lat, lon, radius_km, n)
        res = self.estimate_ring(ring)
        if geometry.circle_contains_pole(lat, radius_km):
            res.notes.append("This circle contains a pole.")
        return res

    def polygon(self, latlngs) -> Result:
        ring = geometry.map_polygon(latlngs)
        return self.estimate_ring(ring)
