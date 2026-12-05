"""Direction bins as the statistics store them: per cell, from the cell's own geometry.

The one definition is km_dir_bins in ingestor.sql: a bin per neighbour and per corner of the
cell (12 for a hexagon, 10 for a pentagon), each reaching halfway to the next. A bin id names a
direction only within its own cell (H3's frame turns across base cells and around pentagons),
so a reader takes the bins of the cell it reads and picks among them by bearing; it never
carries an id from one cell to another. Here: fetching a cell's bins, and picking among them.
"""

import h3
from h3_utils import circ_diff

_SQL = """
SELECT c, b.bin, b.centre, b.width
  FROM unnest(%s::bigint[]) c, LATERAL km_dir_bins(c::h3index) b
"""


def fetch(cur, cells):
    """{cell: [(bin, centre, width), ...] in compass order} for H3 cells (strings)."""
    ints = sorted({h3.str_to_int(c) for c in cells})
    if not ints:
        return {}
    cur.execute(_SQL, (ints,))
    out = {}
    for c, b, centre, width in cur.fetchall():
        out.setdefault(h3.int_to_str(c), []).append((int(b), float(centre), float(width)))
    for v in out.values():
        v.sort(key=lambda x: x[1])
    return out


def _nearest_index(bearing, bins):
    return min(range(len(bins)), key=lambda i: circ_diff(bearing, bins[i][1]))


def nearest(bearing, bins):
    """The bin the bearing falls in: the one with the nearest centre. (bin, centre)."""
    b = bins[_nearest_index(bearing, bins)]
    return b[0], b[1]


def pair(bearing, bins):
    """The bearing's bin and the neighbouring bin nearer to it. Queries read both, so a
    bearing near the edge of a bin, or off by GPS noise, still finds its traffic."""
    i = _nearest_index(bearing, bins)
    n = len(bins)
    prev, nxt = bins[(i - 1) % n], bins[(i + 1) % n]
    other = prev if circ_diff(bearing, prev[1]) < circ_diff(bearing, nxt[1]) else nxt
    return bins[i][0], other[0]


def neighbours(bin_id, bins):
    """The bins either side of a bin, in compass order."""
    i = next(k for k, b in enumerate(bins) if b[0] == bin_id)
    n = len(bins)
    return bins[(i - 1) % n][0], bins[(i + 1) % n][0]


def window(bearing, half_width, bins):
    """The bins whose centre lies within half_width degrees of the bearing."""
    return [b[0] for b in bins if circ_diff(bearing, b[1]) <= half_width]
