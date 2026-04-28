"""
h3_utils.py — shared H3 geometry for fuposta and ingestor.

All functions are pure (no side effects) except cell_bin_centers which
maintains a module-level LRU cache to avoid redundant neighbor lookups.
"""

import math
import h3

EARTH_R = 6_371_000.0  # metres

# ── Basic geometry ─────────────────────────────────────────────────────────────

def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Forward azimuth from (lat1,lon1) to (lat2,lon2) in [0, 360)."""
    lat1r, lat2r = math.radians(lat1), math.radians(lat2)
    dlon = math.radians(lon2 - lon1)
    x = math.sin(dlon) * math.cos(lat2r)
    y = (math.cos(lat1r) * math.sin(lat2r)
         - math.sin(lat1r) * math.cos(lat2r) * math.cos(dlon))
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance in metres (lon,lat order to match GeoJSON)."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    a = (math.sin(math.radians(lat2 - lat1) / 2) ** 2
         + math.cos(phi1) * math.cos(phi2)
         * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return EARTH_R * 2 * math.asin(math.sqrt(a))


def circ_diff(a: float, b: float) -> float:
    """Smallest unsigned angular difference in [0, 180]."""
    d = abs(a - b) % 360
    return min(d, 360 - d)


def circ_mid(a: float, b: float) -> float:
    """Circular midpoint: midpoint of shortest arc from a toward b."""
    return (a + ((b - a) % 360) / 2) % 360


def advance_position(
    lat: float, lon: float, bearing_deg: float, distance_m: float
) -> tuple[float, float]:
    """Move (lat, lon) by distance_m along bearing_deg.  Returns (lat, lon)."""
    lat_r = math.radians(lat)
    lon_r = math.radians(lon)
    brg_r = math.radians(bearing_deg)
    d = distance_m / EARTH_R
    new_lat_r = math.asin(
        math.sin(lat_r) * math.cos(d)
        + math.cos(lat_r) * math.sin(d) * math.cos(brg_r)
    )
    new_lon_r = lon_r + math.atan2(
        math.sin(brg_r) * math.sin(d) * math.cos(lat_r),
        math.cos(d) - math.sin(lat_r) * math.sin(new_lat_r),
    )
    return math.degrees(new_lat_r), math.degrees(new_lon_r)


# ── H3 direction-bin geometry ──────────────────────────────────────────────────
#
# Each H3 hexagonal cell has 6 neighbors.  We define 12 direction bins:
#   6 edge bins   = bearing from this cell's centroid to each neighbor centroid
#   6 vertex bins = circular midpoint between consecutive edge bearings
#
# This gives bins that follow the hexagonal grid geometry rather than
# cardinal compass directions.  The ingestor uses the same scheme, so
# queries on direction_bin match what was stored.

_bin_cache: dict[str, list[float]] = {}


def cell_bin_centers(cell_str: str) -> list[float]:
    """12 H3-aligned direction bin centre bearings for cell (module-level cache).

    Returns a sorted list of 12 floats in [0, 360).
    """
    if cell_str in _bin_cache:
        return _bin_cache[cell_str]
    clat, clon = h3.cell_to_latlng(cell_str)
    edge_b = sorted(
        bearing(clat, clon, *h3.cell_to_latlng(n))
        for n in (set(h3.grid_disk(cell_str, 1)) - {cell_str})
    )
    vertex_b = [circ_mid(edge_b[i], edge_b[(i + 1) % 6]) for i in range(6)]
    centers = sorted(edge_b + vertex_b)
    _bin_cache[cell_str] = centers
    return centers


def bin_pair(course: float, centers: list[float]) -> tuple[int, int]:
    """Return (primary, secondary) bin indices for a GPS course.

    GPS course noise (~±10°) means the adjacent bin is also relevant
    when the course falls near a bin boundary.  SQL queries use
    direction_bin IN (primary, secondary) to cover both cases.
    When the course is well inside a bin the two values are the same.
    """
    n = len(centers)
    nearest = min(range(n), key=lambda i: circ_diff(course, centers[i]))
    prev    = (nearest - 1) % n
    nxt     = (nearest + 1) % n
    secondary = (
        prev if circ_diff(course, centers[prev]) < circ_diff(course, centers[nxt])
        else nxt
    )
    return nearest, secondary


def next_cell(cell_str: str, course: float) -> str:
    """Return the H3 ring-1 neighbor whose centroid bearing best matches course."""
    clat, clon = h3.cell_to_latlng(cell_str)
    neighbors  = list(set(h3.grid_disk(cell_str, 1)) - {cell_str})
    return min(
        neighbors,
        key=lambda n: circ_diff(course, bearing(clat, clon, *h3.cell_to_latlng(n))),
    )


def neighbor_ints(cell_str: str) -> list[int]:
    """Integer h3_index values for ring-1 neighbors (excluding center)."""
    return [int(n, 16) for n in (set(h3.grid_disk(cell_str, 1)) - {cell_str})]
