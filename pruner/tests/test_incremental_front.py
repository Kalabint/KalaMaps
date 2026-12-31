"""Unit tests for pruner.process_device_incremental — the front decision table.

Pins the 2026-07-09 fixes plus the 2026-07-20 data-axis holdback so none regress:

  - despiked None            -> NO-OP (no band, no state write). "No cap" here let a
                                rebuild-race first-touch commit an empty band at the
                                live edge and GREATEST-merge a never-regressing front
                                months above the data (devices 21/42/43/45).
  - commit ceiling           -> min(now - HORIZON_S, despiked - HORIZON_S): the band
                                edge always has HORIZON_S of DATA context beyond it.
                                ceiling == despiked meant zero visible context past the
                                edge (is_spike NULL beyond), and a band cut mid
                                motion-onset dropped the pending run as a 1-2 point
                                stub that skipped_points
                                folding hid from the old gap scan.
  - idle escape              -> despiked static for IDLE_S = stream ended; commit its
                                tail to despiked. The moved idle clock is persisted on
                                armed no-op ticks (band_end = last_fixtime, so the
                                GREATEST merge cannot move the front).
  - resume re-open           -> front sitting AT the old despiked when new data
                                arrives = an idle-finalized tail; re-open HORIZON_S
                                below the front so the (possibly stubbed) tail is
                                delete-and-replaced with context present.
  - dead-device first touch  -> anchors at ceiling - INITIAL_S, prunes one band, ARMS
                                the front.
  - front above ceiling      -> no band; the frozen (poisoned) front is never lowered
                                (save_state GREATEST merge), only the idle clock rides.

DB access is faked: loader_despiked / load_state / prune_band / save_state are
monkeypatched (plain module functions); calls are recorded for assertion.
"""

import os
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

NOW = 1_800_000_000.0
HORIZON = NOW - pruner.HORIZON_S
HOLD = pruner.HORIZON_S
TIERS = []


class FakeKm:
    def commit(self):
        pass


def _run(monkeypatch, despiked, state, band_kept=5, last_bead=None):
    calls = {"prune_band": [], "save_state": []}
    monkeypatch.setattr(pruner, "loader_despiked", lambda km, s, d: despiked)
    monkeypatch.setattr(pruner, "load_state", lambda km, s, d: (0, state))
    # no archive yet: each run starts at the front (continuing after a bead is covered by
    # test_continues_right_after_the_last_bead)
    monkeypatch.setattr(pruner, "_last_bead_before", lambda km, s, d, before: last_bead)

    def fake_prune_band(km, s, d, lo, hi, tiers, after=None, close_next=False):
        calls["prune_band"].append((lo, hi))
        calls.setdefault("after", []).append(after)
        return band_kept, 123, hi

    def fake_save_state(km, s, d, max_id, band_end, extra):
        calls["save_state"].append((band_end, extra))

    monkeypatch.setattr(pruner, "prune_band", fake_prune_band)
    # fewer rows than a band holds: its end is that of the time bound
    monkeypatch.setattr(pruner, "_band_end", lambda km, s, d, start, end: end)
    monkeypatch.setattr(pruner, "save_state", fake_save_state)
    result = pruner.process_device_incremental(FakeKm(), "srv", 1, TIERS, NOW)
    return result, calls


def test_despiked_none_is_a_noop(monkeypatch):
    (kept, behind, ceiling), calls = _run(monkeypatch, despiked=None, state={})
    assert (kept, behind, ceiling) == (0, False, None)
    assert calls["prune_band"] == []
    assert calls["save_state"] == []


def test_dead_device_first_touch_arms_at_held_ceiling(monkeypatch):
    dead = HORIZON - 400 * 86400  # data ended over a year ago
    (kept, behind, ceiling), calls = _run(monkeypatch, despiked=dead, state={})
    assert kept == 5
    assert behind is False
    # first touch: idle clock starts now, so the holdback applies; the final
    # HOLD of tail commits later via the idle escape (separate test below)
    assert ceiling == dead - HOLD
    assert calls["prune_band"] == [(dead - HOLD - pruner.INITIAL_S, dead - HOLD)]
    assert calls["save_state"][0][0] == dead - HOLD  # front armed AT the ceiling


def test_caught_up_live_device_binds_on_wall_clock(monkeypatch):
    # loader despiked to the live edge: data holdback (NOW - HOLD) == horizon,
    # wall clock stays the binding term — pre-holdback behaviour preserved
    (kept, _behind, ceiling), calls = _run(monkeypatch, despiked=NOW, state={})
    assert kept == 5
    assert ceiling == HORIZON
    assert calls["prune_band"] == [(HORIZON - pruner.INITIAL_S, HORIZON)]


def test_advancing_despiked_holds_back_horizon_of_data(monkeypatch):
    front = HORIZON - 86400
    (kept, behind, ceiling), calls = _run(
        monkeypatch, despiked=HORIZON + 100, state={"last_fixtime": front}
    )
    assert kept == 5
    assert behind is False
    assert ceiling == HORIZON + 100 - HOLD  # despiked - HORIZON_S, not despiked
    assert calls["prune_band"] == [(front, HORIZON + 100 - HOLD)]


def test_idle_escape_commits_the_final_tail(monkeypatch):
    dead = HORIZON - 400 * 86400 + 0.123456  # a fixtime with microseconds
    state = {
        "last_fixtime": dead - HOLD,  # armed at the held ceiling
        "despiked_seen": dead,
        "despiked_seen_at": NOW - pruner.IDLE_S,  # static long enough: stream over
    }
    (kept, behind, ceiling), calls = _run(monkeypatch, despiked=dead, state=state)
    assert kept == 5
    assert behind is False
    assert calls["prune_band"] == [(dead - HOLD, ceiling)]
    # despiked is the newest row's fixtime; the band is half-open (fixtime < commit_end), so
    # it must end one microsecond past that row: the row is in, nothing newer can be
    newest, end = pruner._ts(dead), pruner._ts(ceiling)
    assert end - newest == timedelta(microseconds=1)
    assert calls["save_state"][0][0] == ceiling


class _RecKm:
    """Accepts prune_band's DELETE; the INSERT goes through execute_values (captured)."""

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        pass

    def fetchall(self):
        return []  # _context_start: the row cap cuts nothing

    def commit(self):
        pass


def test_idle_escape_band_commits_the_newest_row(monkeypatch):
    # The stream ends on a keepalive bead: parked, a fix every 600 s, the bead on the last one
    # (a keepalive bead was committed only once a much later fix
    # arrived). The idle band must write that bead now.
    t0 = 1_765_499_000.25
    rows = []
    for i in range(8):
        t = t0 + 600 * i
        rows.append((i + 1, t, 8.0, 47.0, pruner._ts(t), 0.0, 0.0, 500.0, 5.0, "{}"))
    despiked = rows[-1][1]
    state = {
        "last_fixtime": despiked - HOLD,
        "despiked_seen": despiked,
        "despiked_seen_at": NOW - pruner.IDLE_S,
    }
    ceiling, _seen, _seen_at = pruner.commit_ceiling(despiked, state, NOW)
    got = {}
    monkeypatch.setattr(pruner, "_fetch_rows", lambda km, s, d, a, b: [r for r in rows if r[1] < b])
    monkeypatch.setattr(
        pruner.psycopg2.extras, "execute_values", lambda cur, sql, v, **kw: got.update(rows=v)
    )
    finest = [{"log2_m": 3, "distance_m": 8, "time_min": 64}]
    n, _max_id, _end = pruner.prune_band(_RecKm(), "srv", 1, despiked - HOLD, ceiling, finest)
    # stored row: (server, id, dev, fixtime, lon, lat, speed, course, alt, acc, attrs, d_log2,
    # t_log2, ...); a t_log2 marks a bead
    assert n == 1 and [(r[1], r[12]) for r in got["rows"]] == [(8, 3)]


def test_holdback_noop_before_idle_does_not_write(monkeypatch):
    dead = HORIZON - 400 * 86400
    state = {
        "last_fixtime": dead - HOLD,
        "despiked_seen": dead,
        "despiked_seen_at": NOW - 100,  # idle clock running, not expired
    }
    (kept, behind, _ceiling), calls = _run(monkeypatch, despiked=dead, state=state)
    assert (kept, behind) == (0, False)
    assert calls["prune_band"] == []
    assert calls["save_state"] == []  # nothing moved: no write


def test_noop_with_moved_idle_clock_persists_it(monkeypatch):
    # front at the wall-clock edge, despiked advanced: no band (horizon binds),
    # but the restarted idle clock must be persisted or IDLE_S can never expire
    state = {"last_fixtime": HORIZON, "despiked_seen": HORIZON + 50, "despiked_seen_at": NOW - 60}
    (kept, behind, ceiling), calls = _run(monkeypatch, despiked=NOW, state=state)
    assert (kept, behind) == (0, False)
    assert ceiling == HORIZON
    assert calls["prune_band"] == []
    [(band_end, extra)] = calls["save_state"]
    assert band_end == HORIZON  # == last_fixtime: GREATEST merge cannot move the front
    assert extra["despiked_seen"] == NOW and extra["despiked_seen_at"] == NOW


def test_resume_after_idle_finalize_reopens_the_tail(monkeypatch):
    old = HORIZON - 7 * 86400
    state = {
        "last_fixtime": old,  # front AT the old despiked: tail was idle-finalized
        "despiked_seen": old,
        "despiked_seen_at": NOW - 3600,
    }
    (kept, _behind, _ceiling), calls = _run(monkeypatch, despiked=old + 3600, state=state)
    assert kept == 5
    # commit_start re-opened HOLD below the front: the finalized (possibly
    # stubbed) tail band is delete-and-replaced now that context exists
    assert calls["prune_band"] == [(old - HOLD, old + 3600 - HOLD)]


def test_front_above_ceiling_stays_frozen(monkeypatch):
    dead = HORIZON - 400 * 86400
    (kept, behind, _ceiling), calls = _run(
        monkeypatch, despiked=dead, state={"last_fixtime": HORIZON}
    )
    assert (kept, behind) == (0, False)
    assert calls["prune_band"] == []
    # idle-clock persist is allowed, but band_end == the frozen front (GREATEST
    # merge: a poisoned row is never lowered by code — repair stays manual)
    assert all(band_end == HORIZON for band_end, _ in calls["save_state"])


def test_behind_front_prunes_one_band_and_reports_behind(monkeypatch):
    front = HORIZON - 40 * 86400  # 40 d behind, band is BACKFILL_DAYS (14 d)
    (kept, behind, _ceiling), calls = _run(
        monkeypatch, despiked=HORIZON + 100, state={"last_fixtime": front}
    )
    assert kept == 5
    assert behind is True  # band_end_cap < ceiling: more history below
    assert calls["prune_band"] == [(front, front + pruner.BACKFILL_DAYS * 86400)]


def test_continues_right_after_the_last_bead(monkeypatch):
    # The archive's last bead lies within the lookback of the front: the run starts right
    # after it, so the rows between it and the front are credited to the run's first bead.
    from datetime import datetime, timezone

    front = HORIZON - 3600
    bead_t = datetime.fromtimestamp(front - 600, tz=timezone.utc).replace(tzinfo=None)
    _, calls = _run(
        monkeypatch,
        despiked=NOW,
        state={"last_fixtime": front, "despiked_seen": NOW, "despiked_seen_at": NOW},
        last_bead=(bead_t, 77),
    )
    assert calls["after"] == [(bead_t, 77)]


def test_a_bead_beyond_the_lookback_leaves_the_gap_to_the_repair(monkeypatch):
    from datetime import datetime, timezone

    front = HORIZON - 3600
    far = datetime.fromtimestamp(front - pruner.LOOKBACK_S - 1, tz=timezone.utc).replace(
        tzinfo=None
    )
    _, calls = _run(
        monkeypatch,
        despiked=NOW,
        state={"last_fixtime": front, "despiked_seen": NOW, "despiked_seen_at": NOW},
        last_bead=(far, 5),
    )
    assert calls["after"] == [None]
