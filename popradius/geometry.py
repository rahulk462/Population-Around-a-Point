"""Shape construction and exact fractional cell coverage.

Everything here works on plain numpy arrays so it is easy to test without any
population data.

Coordinates
-----------
* Shapes come in as rings of (lon, lat) degrees.  Longitudes are *unwrapped*
  (consecutive vertices never jump by more than 180 degrees), so a shape that
  crosses the antimeridian simply has longitudes beyond +/-180.
* The coverage rasteriser works in "pixel space" of a grid: x grows east in
  cells, y grows south in cells, and cell (i, j) is the unit square
  [j, j+1) x [i, i+1).
"""
from __future__ import annotations

import math

import numpy as np

EARTH_RADIUS_KM = 6371.0088  # IUGG mean Earth radius
MERCATOR_MAX_LAT = 85.05112878


# ---------------------------------------------------------------------------
# Circles
# ---------------------------------------------------------------------------

def circle_vertex_count(radius_km: float, cell_km: float) -> int:
    """Number of vertices so the polygon is within ~1% of a cell of the true circle.

    The gap between an arc and its chord is r * (1 - cos(pi / n)) ~= r * pi^2 / (2 n^2).
    """
    tol = max(0.01 * cell_km, 1e-4)
    n = math.pi * math.sqrt(max(radius_km, 1e-9) / (2.0 * tol))
    return int(min(max(math.ceil(n), 64), 16384))


def geodesic_circle(lat: float, lon: float, radius_km: float, n: int = 720) -> np.ndarray:
    """Ring of (lon, lat) points at great-circle distance ``radius_km`` from the centre.

    Longitudes are unwrapped around the centre.  If the circle contains a pole
    the ring is closed along that pole's line of latitude, which is the correct
    shape in (lon, lat) space.
    """
    if radius_km <= 0:
        raise ValueError("radius must be positive")
    delta = radius_km / EARTH_RADIUS_KM
    if delta >= math.pi:
        raise ValueError("radius is larger than half the Earth's circumference")
    phi1 = math.radians(lat)
    lam1 = math.radians(lon)
    theta = np.linspace(0.0, 2.0 * math.pi, n, endpoint=False)
    sin_phi2 = math.sin(phi1) * math.cos(delta) + math.cos(phi1) * math.sin(delta) * np.cos(theta)
    phi2 = np.arcsin(np.clip(sin_phi2, -1.0, 1.0))
    lam2 = lam1 + np.arctan2(
        np.sin(theta) * math.sin(delta) * math.cos(phi1),
        math.cos(delta) - math.sin(phi1) * sin_phi2,
    )
    # theta = 0 is due north of the centre, which has the centre's longitude
    # (unless the circle contains a pole), so unwrapping from there keeps the
    # ring centred on the centre's longitude.
    lons = np.degrees(np.unwrap(lam2))
    lats = np.degrees(phi2)
    pole = _contains_pole(lat, delta)
    if pole:
        # The longitudes sweep through a full 360 degrees.  In (lon, lat)
        # space the cap is the region between that sweep and the pole, so
        # close the ring along the pole's line of latitude.
        plat = 90.0 if pole > 0 else -90.0
        end_lon = lons[0] + 360.0 * np.sign(lons[-1] - lons[0])
        lons = np.concatenate([lons, [end_lon, end_lon, lons[0]]])
        lats = np.concatenate([lats, [lats[0], plat, plat]])
    return np.column_stack([lons, lats])


def _contains_pole(lat: float, delta: float) -> int:
    """+1 if the cap of angular radius ``delta`` contains the north pole, -1 south, 0 neither."""
    to_north = math.radians(90.0 - lat)
    to_south = math.radians(90.0 + lat)
    if delta > to_north:
        return 1
    if delta > to_south:
        return -1
    return 0


def circle_contains_pole(lat: float, radius_km: float) -> bool:
    return _contains_pole(lat, radius_km / EARTH_RADIUS_KM) != 0


# ---------------------------------------------------------------------------
# Polygons drawn on a web map
# ---------------------------------------------------------------------------

def unwrap_lons(lons: np.ndarray) -> np.ndarray:
    lons = np.asarray(lons, dtype=float)
    if lons.size == 0:
        return lons
    d = np.diff(lons)
    d = (d + 180.0) % 360.0 - 180.0
    return np.concatenate([[lons[0]], lons[0] + np.cumsum(d)])


def _merc_y(lat):
    lat = np.clip(lat, -MERCATOR_MAX_LAT, MERCATOR_MAX_LAT)
    return np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


def _merc_lat(y):
    return np.degrees(2 * np.arctan(np.exp(y)) - np.pi / 2)


def map_polygon(latlngs, max_step_deg: float = 0.05) -> np.ndarray:
    """Turn the vertices clicked on a web map into a dense (lon, lat) ring.

    Web maps draw a segment as a straight line in Web Mercator, so each segment
    is subdivided along that straight line.  That way the population is counted
    inside exactly the shape the person sees on screen.
    """
    pts = np.asarray(latlngs, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 2 or len(pts) < 3:
        raise ValueError("a polygon needs at least three [lat, lng] points")
    if not np.all(np.isfinite(pts)):
        raise ValueError("polygon has non-numeric coordinates")
    if np.allclose(pts[0], pts[-1]):
        pts = pts[:-1]
        if len(pts) < 3:
            raise ValueError("a polygon needs at least three distinct points")
    lats = np.clip(pts[:, 0], -MERCATOR_MAX_LAT, MERCATOR_MAX_LAT)
    lons = unwrap_lons(pts[:, 1])
    # Close the ring with the short way back to the first vertex.
    back = (lons[0] - lons[-1] + 180.0) % 360.0 - 180.0
    lons_c = np.concatenate([lons, [lons[-1] + back]])
    lats_c = np.concatenate([lats, [lats[0]]])
    if abs(lons_c[-1] - lons_c[0]) > 1e-6:
        raise ValueError("polygon wraps all the way around the world")

    my = _merc_y(lats_c)
    out_lon, out_lat = [], []
    for k in range(len(lons_c) - 1):
        span = max(abs(lons_c[k + 1] - lons_c[k]), abs(lats_c[k + 1] - lats_c[k]))
        steps = int(min(max(math.ceil(span / max_step_deg), 1), 2000))
        t = np.arange(steps) / steps
        out_lon.append(lons_c[k] + t * (lons_c[k + 1] - lons_c[k]))
        out_lat.append(_merc_lat(my[k] + t * (my[k + 1] - my[k])))
    ring = np.column_stack([np.concatenate(out_lon), np.concatenate(out_lat)])
    return ring


def ring_area_km2(ring: np.ndarray) -> float:
    """Area enclosed by a (lon, lat) ring, treating edges as straight in lon/lat.

    Exact for a ring whose edges follow lines of constant latitude/longitude,
    and very close for densified rings.  Used for reporting and tests.
    """
    lon = np.radians(ring[:, 0])
    lat = np.radians(ring[:, 1])
    lon2 = np.roll(lon, -1)
    lat2 = np.roll(lat, -1)
    # Integral of sin(lat) dlon along each edge, with lat linear in lon.
    dl = lon2 - lon
    dphi = lat2 - lat
    with np.errstate(divide="ignore", invalid="ignore"):
        term = np.where(
            np.abs(dphi) > 1e-12,
            dl * (np.cos(lat) - np.cos(lat2)) / np.where(np.abs(dphi) > 1e-12, dphi, 1.0),
            dl * np.sin(lat),
        )
    return abs(float(np.sum(term))) * EARTH_RADIUS_KM**2


# ---------------------------------------------------------------------------
# Exact coverage rasteriser
# ---------------------------------------------------------------------------

def coverage(ring_xy: np.ndarray, height: int, width: int) -> np.ndarray:
    """Fraction of each cell of a ``height`` x ``width`` grid covered by a polygon.

    ``ring_xy`` is an (N, 2) array of polygon vertices in pixel space (see the
    module docstring); the ring is closed implicitly.  The result is exact for
    a simple polygon: each cell gets the area of its intersection with the
    polygon (cells are unit squares).  Overlapping parts of a self-intersecting
    outline count once (non-zero winding).

    This is the "signed area accumulation" technique used by font rasterisers:
    every edge is cut into pieces that each lie inside one cell, each piece
    deposits the area between itself and the cell's right-hand edge, and a
    running sum along each row turns those deposits into coverage.  The cost
    is proportional to the number of cells in the window plus the number of
    cells the outline passes through, with no per-cell geometry.
    """
    xy = np.asarray(ring_xy, dtype=np.float64)
    x0 = xy[:, 0]
    y0 = xy[:, 1]
    x1 = np.roll(x0, -1)
    y1 = np.roll(y0, -1)
    keep = (x0 != x1) | (y0 != y1)
    x0, y0, x1, y1 = x0[keep], y0[keep], x1[keep], y1[keep]
    dx = x1 - x0
    dy = y1 - y0
    n_edges = x0.size
    if n_edges == 0:
        return np.zeros((height, width), dtype=np.float32)

    # Parameters t in (0, 1) at which each edge crosses a vertical or
    # horizontal grid line.
    ts = [np.zeros(n_edges), np.ones(n_edges)]
    eids = [np.arange(n_edges), np.arange(n_edges)]
    for a0, d in ((x0, dx), (y0, dy)):
        a1 = a0 + d
        lo = np.minimum(a0, a1)
        hi = np.maximum(a0, a1)
        first = np.floor(lo) + 1.0
        count = (np.ceil(hi) - first).astype(np.int64)
        count = np.maximum(count, 0)
        total = int(count.sum())
        if total:
            e = np.repeat(np.arange(n_edges), count)
            starts = np.repeat(np.cumsum(count) - count, count)
            k = first[e] + (np.arange(total) - starts)
            ts.append((k - a0[e]) / d[e])
            eids.append(e)
    t = np.concatenate(ts)
    e = np.concatenate(eids)
    order = np.lexsort((t, e))
    t = t[order]
    e = e[order]
    px = x0[e] + t * dx[e]
    py = y0[e] + t * dy[e]
    # Consecutive points along the same edge form pieces within one cell.
    same = e[1:] == e[:-1]
    xa, ya = px[:-1][same], py[:-1][same]
    xb, yb = px[1:][same], py[1:][same]

    xm = 0.5 * (xa + xb)
    ymid = 0.5 * (ya + yb)
    row = np.floor(ymid).astype(np.int64)
    col = np.floor(xm).astype(np.int64)
    piece_dy = yb - ya
    frac = xm - col  # where the piece sits within its cell, 0..1

    ok = (row >= 0) & (row < height) & (piece_dy != 0)
    row, col, piece_dy, frac = row[ok], col[ok], piece_dy[ok], frac[ok]
    # Pieces left of the window still change the coverage of the whole row.
    left = col < 0
    col = np.where(left, 0, col)
    frac = np.where(left, 0.0, frac)
    # Pieces right of the window affect nothing inside it.
    inside = col < width
    row, col, piece_dy, frac = row[inside], col[inside], piece_dy[inside], frac[inside]

    w1 = width + 1
    acc = np.bincount(row * w1 + col, weights=piece_dy * (1.0 - frac), minlength=height * w1)
    acc += np.bincount(row * w1 + col + 1, weights=piece_dy * frac, minlength=height * w1)
    acc = acc.reshape(height, w1)
    cov = np.cumsum(acc, axis=1)[:, :width]
    np.abs(cov, out=cov)
    np.minimum(cov, 1.0, out=cov)
    cov[cov < 1e-12] = 0.0
    return cov
