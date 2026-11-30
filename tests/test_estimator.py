"""End-to-end estimates on a synthetic world with uniform density."""
import json
import math

import numpy as np
import pytest

from popradius import geometry
from popradius.data import ArrayLevel, GridInfo
from popradius.estimator import Estimator


@pytest.fixture()
def uniform_world(tmp_path):
    # 0.5-degree cells; every cell holds 100 people per km^2 of its area.
    dx = 0.5
    h, w = 360, 720
    info = GridInfo(name="30ss", left=-180.0, top=90.0, dx=dx, dy=dx, height=h, width360=w)
    areas = info.row_areas_km2(0, h)
    arr = np.memmap(tmp_path / "pop.f32", dtype=np.float32, mode="w+", shape=(h, w))
    arr[:] = (100.0 * areas)[:, None]
    arr.flush()
    return Estimator([ArrayLevel(info, tmp_path / "pop.f32")])


@pytest.mark.parametrize("lat,lon,r", [(0, 0, 30), (51.5, -0.1, 200), (-60, 179.9, 800), (10, 20, 5)])
def test_circle_on_uniform_density(uniform_world, lat, lon, r):
    res = uniform_world.circle(lat, lon, r)
    cap = 2 * math.pi * geometry.EARTH_RADIUS_KM**2 * (1 - math.cos(r / geometry.EARTH_RADIUS_KM))
    assert res.area_km2 == pytest.approx(cap, rel=2e-3)
    # Uniform within each cell, so the estimate is density x area.
    assert res.population == pytest.approx(100 * res.area_km2, rel=2e-3)


def test_polygon_on_uniform_density(uniform_world):
    res = uniform_world.polygon([[10, 179], [10, -179], [-10, -179], [-10, 179]])
    assert res.population == pytest.approx(100 * res.area_km2, rel=1e-3)
    assert res.area_km2 > 0
