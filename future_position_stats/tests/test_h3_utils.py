"""Pure helpers of h3_utils.py."""

import pathlib
import sys

import h3

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import h3_utils  # noqa: E402


def test_neighbours_come_in_one_order_whatever_the_process():
    cell = h3.latlng_to_cell(10.0, 20.0, 12)  # synthetic
    got = h3_utils.neighbor_ints(cell)
    assert got == sorted(got)
    assert {h3.int_to_str(n) for n in got} == set(h3.grid_disk(cell, 1)) - {cell}
    assert len(got) == 6
