import math

import numpy as np
import pytest

from popradius import geometry as g
from popradius.build_site import decode_tile, encode_tile



def poly_area(xy):
    x, y = xy[:, 0], xy[:, 1]
    return 0.5 * abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


def clip_area(xy, x0, y0, x1, y1):
    """Area of a polygon clipped to a rectangle (Sutherland-Hodgman)."""
    pts = [tuple(p) for p in xy]
    for axis, bound, keep_less in ((0, x0, False), (0, x1, True), (1, y0, False), (1, y1, True)):
        out = []
        n = len(pts)
        for i in range(n):
            a, b = pts[i], pts[(i + 1) % n]
            ina = a[axis] <= bound if keep_less else a[axis] >= bound
            inb = b[axis] <= bound if keep_less else b[axis] >= bound
            if ina:
                out.append(a)
            if ina != inb:
                t = (bound - a[axis]) / (b[axis] - a[axis])
                out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
        pts = out
        if not pts:
            return 0.0
    return poly_area(np.array(pts))


def test_square_partial_cells():
    cov = g.coverage(np.array([[0.5, 0.5], [3.5, 0.5], [3.5, 3.5], [0.5, 3.5]]), 5, 5)
    assert cov.sum() == pytest.approx(9.0)
    assert cov[0, 0] == pytest.approx(0.25)
    assert cov[1, 1] == pytest.approx(1.0)
    assert cov[0, 1] == pytest.approx(0.5)
    assert cov[4].sum() == 0


@pytest.mark.parametrize("seed", range(5))
def test_convex_polygon_matches_exact_clipping(seed):
    rng = np.random.default_rng(seed)
    # A random convex polygon (convex so the rectangle clipper is exact).
    ang = np.sort(rng.uniform(0, 2 * np.pi, 9))
    rad = rng.uniform(3, 6)
    xy = np.column_stack([7.3 + rad * np.cos(ang), 6.1 + rad * np.sin(ang)])
    if seed % 2:
        xy = xy[::-1]  # orientation must not matter
    cov = g.coverage(xy, 14, 15)
    for i in range(14):
        for j in range(15):
            assert cov[i, j] == pytest.approx(clip_area(xy, j, i, j + 1, i + 1), abs=1e-9)


def test_window_clips_shape():
    th = np.linspace(0, 2 * np.pi, 5000, endpoint=False)
    ring = np.column_stack([5 + 10 * np.cos(th), 5 + 10 * np.sin(th)])
    full = g.coverage(ring + 10, 30, 30)
    part = g.coverage(ring, 15, 15)
    np.testing.assert_allclose(part, full[10:25, 10:25], atol=1e-9)


def test_geodesic_circle_area_matches_spherical_cap():
    for lat, r in ((0, 1), (51.5, 100), (-33, 2500)):
        ring = g.geodesic_circle(lat, 10, r, 4000)
        cap = 2 * math.pi * g.EARTH_RADIUS_KM**2 * (1 - math.cos(r / g.EARTH_RADIUS_KM))
        assert g.ring_area_km2(ring) == pytest.approx(cap, rel=1e-3)


def test_circle_around_pole():
    r = 2000
    ring = g.geodesic_circle(80, 10, r, 4000)
    cap = 2 * math.pi * g.EARTH_RADIUS_KM**2 * (1 - math.cos(r / g.EARTH_RADIUS_KM))
    assert g.circle_contains_pole(80, r)
    assert g.ring_area_km2(ring) == pytest.approx(cap, rel=1e-3)


def test_circle_across_antimeridian_is_continuous():
    ring = g.geodesic_circle(0, 179.9, 500, 400)
    assert np.all(np.abs(np.diff(ring[:, 0])) < 1)
    assert ring[:, 0].max() > 180


def test_map_polygon_unwraps_antimeridian():
    ring = g.map_polygon([[10, 179], [10, -179], [-10, -179], [-10, 179]])
    assert ring[:, 0].min() == pytest.approx(179)
    assert ring[:, 0].max() == pytest.approx(181)
    assert g.ring_area_km2(ring) == pytest.approx(2 * 111.19 * 2 * 111.19 * 10 * 0.995, rel=0.02)


def test_map_polygon_needs_three_points():
    with pytest.raises(ValueError):
        g.map_polygon([[0, 0], [1, 1]])


def test_tile_roundtrip():
    rng = np.random.default_rng(1)
    block = rng.gamma(0.3, 20, size=(240, 200))
    out = decode_tile(encode_tile(block))
    assert out.shape == (240, 240)
    assert np.abs(out[:, :200] - block).max() <= 1 / 32 + 1e-12
    assert out[:, 200:].sum() == 0
