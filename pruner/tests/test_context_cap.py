"""The second bound on a band's backward context, LOOKBACK_ROWS (pruner._context_start).

At 1 fix/s or slower the cap cuts nothing, so bounds and output are those of LOOKBACK_S
alone. Faster devices read at most LOOKBACK_ROWS rows of context, except that the bead the
band continues from stays inside it, and the keepalive cadence in a stop stays the one of the
archive (pruner._space_beads).

prune_band and process_device_incremental run for real against an in-memory source and
archive. The fix rates here are scaled down with the cap: what counts is the number of rows
against the seconds they span.
"""

import bisect
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

T0 = 1_700_000_000.0
TIERS = [{"log2_m": 3, "distance_m": 8, "time_min": 64}]
KEEPALIVE = pruner.RobustConfig().keepalive_sec


def _rows(segments, dt):
    """segments: (speed in km/h, seconds), heading north; a standing fix jitters by ~1 m."""
    rnd = random.Random(3)
    out, t, lat = [], T0, 47.0
    for kmh, secs in segments:
        for _ in range(int(secs / dt)):
            t = round(t + dt, 6)
            lat += kmh / 3.6 * dt / 111_195.0
            jitter = 0.0 if kmh else rnd.gauss(0, 1e-5)
            row = (len(out) + 1, t, 8.0, lat + jitter, pruner._ts(t), kmh / 1.852, 0.0, 500.0)
            out.append(row + (5.0, "{}"))
    return out


class Db:
    """The source rows and km_pruned as {id: (fixtime, skipped_points, d_log2, t_log2)}."""

    def __init__(self, monkeypatch, rows, cap, lookback=21600):
        self.rows, self.ft = rows, [r[4] for r in rows]
        self.arch, self.fetched, self.result = {}, [], []
        self.visible = len(rows)
        monkeypatch.setattr(pruner, "LOOKBACK_ROWS", cap)
        monkeypatch.setattr(pruner, "LOOKBACK_S", lookback)
        monkeypatch.setattr(pruner, "_fetch_rows", self.fetch)
        monkeypatch.setattr(pruner, "_last_bead_before", self.last_before)
        monkeypatch.setattr(pruner.psycopg2.extras, "execute_values", self.insert)

    def fetch(self, km, s, d, start, end):
        i = 0 if start is None else bisect.bisect_left(self.ft, pruner._ts(start))
        j = min(self.visible, bisect.bisect_left(self.ft, pruner._ts(end)))
        self.fetched.append((start, i, j))
        return self.rows[i:j]

    def keys(self):
        return sorted((v[0], i) for i, v in self.arch.items())

    def last_before(self, km, s, d, before):
        if not isinstance(before, tuple):
            before = (pruner._ts(before), 0)
        older = [k for k in self.keys() if k < before]
        return older[-1] if older else None

    def insert(self, cur, sql, values, **kw):
        for v in values:
            self.arch[v[1]] = (v[3], v[13], v[11], v[12])

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def commit(self):
        pass

    def execute(self, sql, p=None):
        if "ST_X(geom)" in sql:
            self.result = [
                (
                    i,
                    self.rows[i - 1][1],
                    self.rows[i - 1][2],
                    self.rows[i - 1][3],
                    v[3] is not None,
                    v[0],
                )
                for i, v in sorted(self.arch.items())
                if p[2] <= v[0] <= p[3]
            ]
        elif "OFFSET %s LIMIT 1" in sql:
            # the band's row bound (_band_end, _band_start)
            _, _, start, end, offset = p
            a, b = bisect.bisect_left(self.ft, start), bisect.bisect_left(self.ft, end)
            i = b - 1 - offset if "DESC" in sql else a + offset
            self.result = [(self.ft[i],)] if a <= i < b else []
        elif "OFFSET" in sql:
            _, _, floor, start, offset = p
            a, b = bisect.bisect_left(self.ft, floor), bisect.bisect_left(self.ft, start)
            last = b - 1 - offset
            self.result = [(self.ft[i],) for i in (last, last - 1) if i >= a]
        elif sql.startswith("DELETE") and "(fixtime, id) >" in sql:
            low, high = (p[2], p[3]), p[4]
            self.arch = {
                i: v for i, v in self.arch.items() if not ((v[0], i) > low and v[0] < high)
            }
        elif sql.startswith("DELETE"):
            low, high = (p[2], p[3]) if len(p) == 4 else (None, p[2])
            self.arch = {
                i: v
                for i, v in self.arch.items()
                if not ((low is None or v[0] >= low) and v[0] < high)
            }
        else:
            raise AssertionError(sql)

    def fetchall(self):
        return self.result

    def fetchone(self):
        return self.result[0] if self.result else None


def _replay(monkeypatch, db, tick=60.0):
    """The live front: one incremental run per tick while the rows arrive."""
    state = {}

    def save(km, s, d, max_id, band_end, extra):
        state.update(extra)
        state["last_fixtime"] = max(band_end, state.get("last_fixtime", band_end))

    monkeypatch.setattr(pruner, "load_state", lambda km, s, d: (0, dict(state)))
    monkeypatch.setattr(pruner, "save_state", save)
    monkeypatch.setattr(pruner, "loader_despiked", lambda km, s, d: db.rows[db.visible - 1][1])
    now, times = T0, [r[1] for r in db.rows]
    while now < times[-1] + pruner.IDLE_S + pruner.HORIZON_S + 2 * tick:
        now += tick
        db.visible = bisect.bisect_right(times, now)
        if db.visible:
            pruner.process_device_incremental(db, "s", 1, TIERS, now)


def _assert_balanced(db):
    """Every bead claims exactly the rows since the bead before it."""
    previous = -1
    for _, i in db.keys():
        assert db.arch[i][1] == i - 1 - previous - 1, f"bead {i}"
        previous = i - 1


def _band(monkeypatch, rows, cap, start, end, after=None, lookback=21600):
    db = Db(monkeypatch, rows, cap, lookback)
    pruner.prune_band(db, "s", 1, start, end, TIERS, after=after)
    return db


def test_one_fix_a_second_fetches_and_keeps_what_the_time_bound_does(monkeypatch):
    rows = _rows([(60, 1200), (0, 900), (60, 600)], 1.0)
    start, end = T0 + 2000.5, T0 + 2400.0
    capped = _band(monkeypatch, rows, 1800, start, end, lookback=1800)
    plain = _band(monkeypatch, rows, 10**9, start, end, lookback=1800)
    assert capped.fetched == plain.fetched
    assert capped.fetched[0][0] == start - 1800
    assert capped.arch == plain.arch and capped.arch


def test_a_window_of_exactly_the_cap_is_not_cut(monkeypatch):
    # 1 fix/s on whole seconds: the window before commit_start holds exactly the cap's rows
    db = Db(monkeypatch, _rows([(60, 3000)], 1.0), 1800, lookback=1800)
    assert pruner._context_start(db, "s", 1, T0 + 2500, T0 + 2560) == (T0 + 700, False)


def test_ten_fixes_a_second_read_the_cap(monkeypatch):
    rows = _rows([(60, 900)], 0.1)
    db = _band(monkeypatch, rows, 2000, T0 + 800.0, T0 + 860.0, lookback=600)
    start, first, _ = db.fetched[0]
    assert start == T0 + 600.0
    assert sum(T0 + 800.0 > r[1] for r in rows[first:]) == 2000


def test_the_bead_continued_from_stays_in_the_context(monkeypatch):
    db = Db(monkeypatch, _rows([(60, 9000)], 1.0), 600, lookback=6000)
    cs, due_after = T0 + 8000, int(KEEPALIVE)
    after = (pruner._ts(cs - 2000), 6000)
    # older than the cap, no bead due yet: the context reaches back to it
    assert pruner._context_start(db, "s", 1, cs, cs + 60, after) == (cs - 2000, True)
    # newer than the cap: the cap's rows stay as warm-up
    near = (pruner._ts(cs - 10), 7990)
    assert pruner._context_start(db, "s", 1, cs, cs + 60, near) == (cs - 600, True)
    # a bead is due (a gap repair over a long span): the context starts at the bead
    here = (pruner._ts(cs), 8000)
    assert pruner._context_start(db, "s", 1, cs, cs + due_after + 60, here) == (cs, True)


def test_rows_since_an_old_bead_are_all_credited(monkeypatch):
    rows = _rows([(0, 3000)], 1.0)
    db = Db(monkeypatch, rows, 600, lookback=6000)
    db.arch[500] = (rows[499][4], 499, 3, None)
    after = (rows[499][4], 500)
    pruner.prune_band(db, "s", 1, T0 + 2900, T0 + 3000, TIERS, after=after)
    assert db.fetched[0][1] == 499  # from the bead's row on
    for_new = [i for _, i in db.keys() if i > 500]
    assert not for_new  # no bead is due within one keepalive
    pruner.prune_band(db, "s", 1, None, T0 + 3000, TIERS)  # the archive again, from the start
    _assert_balanced(db)


def _stop_beads(monkeypatch, cap_seconds):
    """A drive, a three hour stop, a drive; one fix in 5 s, a context of cap_seconds."""
    rows = _rows([(60, 1800), (0, 3 * 3600), (60, 1800)], 5.0)
    db = Db(monkeypatch, rows, cap_seconds // 5)
    _replay(monkeypatch, db)
    _assert_balanced(db)
    times = [r[1] for r in rows]
    # without the stop's first and last fix, which are kept as its edges, not on the cadence
    return [times[i - 1] for _, i in db.keys() if T0 + 1900 < times[i - 1] < T0 + 1800 + 10800]


def test_a_stop_longer_than_a_short_context_keeps_the_cadence(monkeypatch):
    beads = _stop_beads(monkeypatch, 1800)  # context shorter than the keepalive
    steps = [b - a for a, b in zip(beads, beads[1:])]
    assert steps and all(KEEPALIVE < s <= KEEPALIVE + 10 for s in steps)


def test_a_stop_longer_than_a_long_context_adds_no_beads(monkeypatch):
    beads = _stop_beads(monkeypatch, 5400)  # context longer than the keepalive
    steps = [b - a for a, b in zip(beads, beads[1:])]
    assert steps and all(KEEPALIVE < s <= KEEPALIVE + 10 for s in steps)


def test_a_capped_band_takes_its_levels_from_the_archive_too(monkeypatch):
    # An hour at 60 km/h is 60 km. A band, its 100 s of context and the 300 s past it are
    # under 8 km: alone, no band would travel a 16 km tier's distance.
    tiers = [{"log2_m": 14, "distance_m": 16384, "time_min": 64}, TIERS[0]]
    monkeypatch.setattr(sys.modules[__name__], "TIERS", tiers)
    db = Db(monkeypatch, _rows([(60, 3600)], 1.0), 100)
    _replay(monkeypatch, db)
    _assert_balanced(db)
    assert len([i for _, i in db.keys() if db.arch[i][2] >= 14]) >= 3
