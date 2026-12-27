"""A dwell counts only after anchor_span_sec: after a short stop, or when a parked
car reports rarely, it is recognised while the car is already driving. Those
fixes are part of the excursion, and time runs from the last fix inside the bar.

Invented coordinates: a car parked at the origin, driving due north.
"""

import os
import sys

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

from despike import DPoint, despike  # noqa: E402

DEG_PER_M = 1 / 111_195.0


def _track(steps):
    """steps: (seconds since the previous fix, metres north, km/h)."""
    pts, t = [], 0.0
    for i, (dt, north, kmh) in enumerate(steps, 1):
        t += dt
        pts.append(DPoint(i, t, 20.0, 10.0 + north * DEG_PER_M, kmh, 5.0))
    return pts


# two reports while parked, then off: the dwell spans 300 s only about 800 m out
PARKED = [(0, 0, 0), (216, 0, 0)]
DEPARTURE = [(10, 30, 14), (6, 40, 15), (6, 60, 25)] + [
    (18, north, 36) for north in (240, 420, 600, 780)
]


def test_drive_leaving_while_the_dwell_forms_is_kept():
    on = [(6, 840, 36)] + [(18, north, 36) for north in range(1020, 2100, 180)]
    back = [(18, north, 36) for north in range(1860, 0, -180)] + [(10, 0, 0), (60, 0, 0)]
    res = despike(_track(PARKED + DEPARTURE + on + back))

    assert res.rejects == []
    assert [e["verdict"] for e in res.exc_log] == ["keep"]


def test_turning_back_as_the_dwell_forms_is_kept():
    """The excursion opens at the turning point: the way out is in the lead."""
    back = [(18, north, 36) for north in range(660, 0, -180)] + [(10, 0, 0), (60, 0, 0)]
    res = despike(_track(PARKED + DEPARTURE + [(6, 840, 36)] + back))

    assert res.rejects == []
    assert [e["verdict"] for e in res.exc_log] == ["keep"]


def test_teleport_during_the_first_span_is_dropped():
    parked = PARKED + [(10, 0, 0)] * 3
    away = [(60, 5000, 40)] + [(6, north, 40) for north in (5050, 5100, 5150)]
    res = despike(_track(parked + away + [(30, 0, 0), (60, 0, 0)]))

    # the first far fix came before the dwell counted and stays
    assert [(p.id, why) for p, why in res.rejects] == [(7, "edge"), (8, "edge"), (9, "edge")]


def test_jump_inside_the_lead_still_counts():
    """1.5 km in 10 s, then a slow stay: only the first fix out shows the jump."""
    parked = PARKED + [(10, 0, 0)] * 3
    away = [(10, 1500, 20)] + [(60, 1500 + i * 10, 20) for i in range(1, 6)]
    res = despike(_track(parked + away + [(60, 0, 0), (60, 0, 0)]))

    assert res.rejects
    assert {why for _, why in res.rejects} == {"edge"}


def test_teleport_right_after_a_short_stop_is_dropped():
    drive = [(0, -3000, 40)] + [(30, -3000 + i * 300, 40) for i in range(1, 11)]
    stop = [(10, 0, 0)] * 20
    jump = [(10, 5000, 40), (10, 5020, 40), (10, 0, 0), (60, 0, 0)]
    pts = _track(drive + stop + jump)
    res = despike(pts)

    assert [(p.id, why) for p, why in res.rejects] == [(pts[-4].id, "edge"), (pts[-3].id, "edge")]
