"""forward_credit: each committed bead claims exactly the clean rows since the previous
bead, as (count, sum of their ids); rows after the last bead are left to the next bead.
That exactness is what lets archive_gaps check the archive with no tolerance."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

fc = pruner.forward_credit


def keys(n):
    return [(t, t) for t in range(n)]


def test_rows_between_beads_go_to_the_later_bead():
    rep, trailing = fc(keys(10), {(0, 0), (4, 4), (9, 9)})
    assert rep == {(0, 0): (0, 0), (4, 4): (3, 1 + 2 + 3), (9, 9): (4, 5 + 6 + 7 + 8)}
    assert trailing == 0


def test_rows_before_the_first_bead_go_to_it():
    rep, trailing = fc(keys(6), {(3, 3)})
    assert rep == {(3, 3): (3, 0 + 1 + 2)}
    assert trailing == 2


def test_trailing_rows_are_not_folded_back():
    # The old allocation folded these 5 into the last bead, which made the gap after it
    # look short by 5 and the one before it long by 5: the reason for the 90 % slack.
    rep, trailing = fc(keys(8), {(2, 2)})
    assert rep[(2, 2)] == (2, 1)
    assert trailing == 5


def test_no_bead_credits_nothing():
    rep, trailing = fc(keys(4), set())
    assert rep == {}
    assert trailing == 4


def test_credits_plus_beads_plus_trailing_cover_every_row_once():
    k = keys(37)
    beads = {k[i] for i in (5, 6, 20, 30)}
    rep, trailing = fc(k, beads)
    assert sum(n for n, _ in rep.values()) + len(beads) + trailing == len(k)
    bead_ids = sum(i for _, i in beads)
    trailing_ids = sum(i for _, i in k[31:])
    assert sum(s for _, s in rep.values()) + bead_ids + trailing_ids == sum(i for _, i in k)


def test_rows_sharing_a_fixtime_are_ordered_by_id():
    k = [(1, 5), (1, 7), (1, 9), (2, 1)]
    rep, trailing = fc(k, {(1, 9)})
    assert rep == {(1, 9): (2, 5 + 7)}
    assert trailing == 1


def test_the_same_count_of_other_rows_has_another_sum():
    # rows 1..3 archived; later 1..3 deleted and three other rows arrive in the same gap
    first, _ = fc([(0, 0), (1, 1), (2, 2), (3, 3), (4, 4)], {(0, 0), (4, 4)})
    again, _ = fc([(0, 0), (1, 11), (2, 12), (3, 13), (4, 4)], {(0, 0), (4, 4)})
    assert first[(4, 4)][0] == again[(4, 4)][0]
    assert first[(4, 4)][1] != again[(4, 4)][1]
