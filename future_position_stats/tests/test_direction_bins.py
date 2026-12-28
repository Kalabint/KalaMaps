"""Picking among a cell's direction bins (dir_bins.py). The bins themselves come from the
database (km_dir_bins, SQL test T15); here they are given, irregular on purpose: widths follow
the geometry, so nothing may assume 30 deg or 12 bins."""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import dir_bins  # noqa: E402
import h3  # noqa: E402

# a hexagon's bins as km_dir_bins gives them: (bin, centre, width), in compass order, ids local
HEX = [
    (11, 13.3, 29.7),
    (4, 43.1, 29.1),
    (10, 71.5, 28.4),
    (0, 100.0, 30.2),
    (9, 131.8, 31.7),
    (2, 163.5, 30.8),
    (8, 193.3, 29.8),
    (1, 223.1, 29.1),
    (7, 251.5, 28.4),
    (5, 280.0, 30.2),
    (6, 311.8, 31.7),
    (3, 343.5, 31.0),
]
# a pentagon: ten bins
PENT = [(b, 36.0 * i + 5.0, 36.0) for i, b in enumerate([1, 6, 2, 7, 3, 8, 4, 9, 5, 10])]


def test_nearest_is_the_closest_centre_across_north():
    assert dir_bins.nearest(100.0, HEX) == (0, 100.0)
    assert dir_bins.nearest(350.0, HEX) == (3, 343.5)
    assert dir_bins.nearest(359.0, HEX) == (11, 13.3)  # 14.3 deg away across north, 15.5 back


def test_pair_adds_the_nearer_neighbour():
    assert dir_bins.pair(95.0, HEX) == (0, 10)
    assert dir_bins.pair(105.0, HEX) == (0, 9)
    assert dir_bins.pair(355.0, HEX) == (3, 11)
    assert dir_bins.pair(10.0, PENT) == (1, 6)


def test_neighbours_and_window_follow_the_cell():
    assert dir_bins.neighbours(11, HEX) == (3, 4)
    assert dir_bins.neighbours(10, PENT) == (5, 1)
    assert dir_bins.window(100.0, 30.0, HEX) == [10, 0]
    assert dir_bins.window(100.0, 32.0, HEX) == [10, 0, 9]


def test_no_reader_keeps_its_own_bin_geometry():
    root = pathlib.Path(__file__).resolve().parents[1]
    for path in root.glob("*.py"):
        text = path.read_text()
        for gone in ("cell_bin_centers", "// 30", "% 12", "* 30.0 + 15"):
            assert gone not in text, (path.name, gone)


class _BinsOf:
    """A cursor that gives every asked cell the same hexagon and notes which were asked."""

    def __init__(self):
        self.asked = []

    def execute(self, sql, params):
        self.asked.append(list(params[0]))
        self.rows = [(c, *b) for c in params[0] for b in HEX]

    def fetchall(self):
        return self.rows


def test_pairs_reads_one_cell_for_its_parent_and_the_cell_itself_near_a_switch():
    # invented spot, far from any edge of H3's icosahedron
    cells = sorted(h3.cell_to_children(h3.latlng_to_cell(47.0, 8.0, 7), 12))[:3]
    cur = _BinsOf()
    # 95 and 105 are clear of every switch; the pick of the other bin changes at
    # (71.5 + 131.8) / 2 = 101.65, not at bin 0's own centre
    got = dir_bins.pairs(cur, {cells[0]: 95.0, cells[1]: 105.0, cells[2]: 101.7})
    assert got == {cells[0]: (0, 10), cells[1]: (0, 9), cells[2]: (0, 9)}
    assert [len(a) for a in cur.asked] == [1, 1]
    assert cur.asked[1] == [h3.str_to_int(cells[2])]
