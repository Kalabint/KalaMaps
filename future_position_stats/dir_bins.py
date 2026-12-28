"""Direction bins as the statistics store them: per cell, from the cell's own geometry.

The one definition is km_dir_bins in ingestor.sql: a bin per neighbour and per corner of the
cell (12 for a hexagon, 10 for a pentagon), each reaching halfway to the next. A bin id names a
direction only within its own cell (H3's frame turns across base cells and around pentagons),
so a reader takes the bins of the cell it reads and picks among them by bearing; it never
carries an id from one cell to another. Here: fetching a cell's bins, and picking among them.
"""

from bisect import bisect_left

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


# One cell's bins stand for every cell of its res-PARENT_RES parent: their centres differ by at
# most 0.062 deg (466,020 cells), except near an edge of H3's icosahedron, where a cell turns by
# degrees. A bearing within NEAR_DEG of where the pick changes is read from the cell itself.
PARENT_RES = 7
NEAR_DEG = 0.1


def _near_face_edge(parent):
    faces = set()
    for cell in h3.grid_disk(parent, 1):
        faces.update(h3.get_icosahedron_faces(cell))
    return len(faces) > 1


def _switches(bins):
    """The bearings at which pair() changes, sorted: halfway between two centres (the bin) and
    halfway between a bin's two neighbours (the other one)."""
    centres = [c for _, c, _ in bins]
    n = len(centres)
    out = []
    for i, c in enumerate(centres):
        nxt, prev = centres[(i + 1) % n], centres[i - 1]
        out += [(c + (nxt - c) % 360 / 2) % 360, (prev + (nxt - prev) % 360 / 2) % 360]
    return sorted(out)


def _clear(bearing, switches):
    """Whether no switch lies within NEAR_DEG of the bearing, also across north."""
    i = bisect_left(switches, bearing)
    below, above = switches[i - 1], switches[i % len(switches)]
    return circ_diff(bearing, below) > NEAR_DEG and circ_diff(bearing, above) > NEAR_DEG


def pairs(cur, bearings):
    """{cell: pair(bearing, the cell's bins)} for {cell: bearing}, without asking the database
    for every cell's bins: km_dir_bins costs about 0.1 ms a cell, too much for a long route."""
    parents = {c: h3.cell_to_parent(c, PARENT_RES) for c in bearings}
    plain = {p for p in set(parents.values()) if not _near_face_edge(p)}
    stand_in = {parents[c]: c for c in bearings if parents[c] in plain}
    known = fetch(cur, stand_in.values())
    switches = {c: _switches(bins) for c, bins in known.items()}
    out, own = {}, []
    for c, b in bearings.items():
        cell = stand_in.get(parents[c])
        if cell in known and _clear(b, switches[cell]):
            out[c] = pair(b, known[cell])
        else:
            own.append(c)
    exact = fetch(cur, own)
    out.update((c, pair(bearings[c], exact[c])) for c in own)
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
