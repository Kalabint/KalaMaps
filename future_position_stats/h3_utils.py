"""
h3_utils.py — shared H3 geometry for fuposta and ingestor.

All functions are pure (no side effects). The direction bins are not here: they come from the
database with each cell's geometry (dir_bins.py).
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
    y = math.cos(lat1r) * math.sin(lat2r) - math.sin(lat1r) * math.cos(lat2r) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance in metres (lon,lat order to match GeoJSON)."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin(math.radians(lat2 - lat1) / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return EARTH_R * 2 * math.asin(math.sqrt(a))


def circ_diff(a: float, b: float) -> float:
    """Smallest unsigned angular difference in [0, 180]."""
    d = abs(a - b) % 360
    return min(d, 360 - d)


def advance_position(
    lat: float, lon: float, bearing_deg: float, distance_m: float
) -> tuple[float, float]:
    """Move (lat, lon) by distance_m along bearing_deg.  Returns (lat, lon)."""
    lat_r = math.radians(lat)
    lon_r = math.radians(lon)
    brg_r = math.radians(bearing_deg)
    d = distance_m / EARTH_R
    new_lat_r = math.asin(
        math.sin(lat_r) * math.cos(d) + math.cos(lat_r) * math.sin(d) * math.cos(brg_r)
    )
    new_lon_r = lon_r + math.atan2(
        math.sin(brg_r) * math.sin(d) * math.cos(lat_r),
        math.cos(d) - math.sin(lat_r) * math.sin(new_lat_r),
    )
    return math.degrees(new_lat_r), math.degrees(new_lon_r)


def next_cell(cell_str: str, course: float) -> str:
    """Return the H3 ring-1 neighbor whose centroid bearing best matches course."""
    clat, clon = h3.cell_to_latlng(cell_str)
    neighbors = list(set(h3.grid_disk(cell_str, 1)) - {cell_str})
    return min(
        neighbors,
        key=lambda n: circ_diff(course, bearing(clat, clon, *h3.cell_to_latlng(n))),
    )


def neighbor_ints(cell_str: str) -> list[int]:
    """Integer h3_index values for ring-1 neighbors (excluding center), in ascending order: the
    order a set of strings comes in differs between processes, and sums and merges follow it."""
    return sorted(int(n, 16) for n in h3.grid_disk(cell_str, 1) if n != cell_str)


def child_range(tile: str, res: int) -> tuple[int, int]:
    """First and last h3 index at res under a tile. The child digits sit below the tile's
    digits, so all children lie in this range; indexes in it that are not children (digit 7) do not
    occur in km_h3_agg."""
    v = h3.str_to_int(tile)
    top = (v >> 52) & 0xF
    lo = hi = (v & ~(0xF << 52)) | (res << 52)
    for r in range(top + 1, res + 1):
        sh = (15 - r) * 3
        lo &= ~(7 << sh)
        hi = (hi & ~(7 << sh)) | (6 << sh)
    return lo, hi
