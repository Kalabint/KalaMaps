"""verify_archive leaves a device alone while the loader is still sweeping rows in below the
archive's newest bead.

A gap at the loader's sweep front holds only the rows loaded so far (0 < rows < claim), and
the repair would delete the archive over it and re-insert from those rows. "Catching up" is
the loader's own test (run_tick: backfill_at < km_devices.last_fixtime). Every gap ends at or
below the newest bead, so a cursor past that bead (a live device a poll behind its target)
leaves every gap whole. A push unit is never swept, so it is always checked.

DB access is faked: the gate's device row and the archive's newest bead come from a scripted
cursor; load_state / archive_gaps / repair_gap / _repair_tail / _save_verify are
monkeypatched, calls recorded.
"""

import os
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

NOW = 1_800_000_000.0
NEWEST = NOW - 86400.0  # the archive's newest bead
T1, T2 = datetime(2024, 3, 1), datetime(2025, 6, 13)
BEAD = datetime(2026, 12, 11)  # the archive's newest bead, as the gate query reads it


class _Km:
    def __init__(self, device_row):
        self.device_row, self.sql = device_row, ""

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.sql = sql

    def fetchone(self):
        if "FROM km_devices" in self.sql:
            return self.device_row
        if "max(fixtime)" in self.sql and "FROM km_pruned" in self.sql:
            return (NEWEST,)
        raise AssertionError(f"unexpected query: {self.sql}")

    def commit(self):
        pass


def _verify(monkeypatch, device_row, state=None):
    calls = {"archive_gaps": 0, "repair_gap": [], "save": []}
    # the full pass ran just now: only the recent window is due
    state = state if state is not None else {"verify_pass_at": NOW}
    monkeypatch.setattr(pruner, "load_state", lambda km, s, d: (0, dict(state)))
    monkeypatch.setattr(pruner, "_last_bead_before", lambda km, s, d, before: None)

    def gaps(km, s, d, frm, to, bad_only):
        calls["archive_gaps"] += 1
        # a gap holding more clean rows than its bead claims: re-pruned when checked
        return [(None, (datetime(2026, 1, 1), 7), 3, 5, None, 0)]

    monkeypatch.setattr(pruner, "archive_gaps", gaps)
    monkeypatch.setattr(pruner, "_window_marks", lambda km, s, d, at: ({"2026-12-11": "x"}, ""))
    monkeypatch.setattr(
        pruner,
        "repair_gap",
        lambda km, s, d, tiers, start, end, deadline: calls["repair_gap"].append(end) or (1, True),
    )
    monkeypatch.setattr(pruner, "_repair_tail", lambda *a: (0, True))
    monkeypatch.setattr(pruner, "_save_verify", lambda km, s, d, v: calls["save"].append(v))
    result = pruner.verify_archive(_Km(device_row), "srv", 31, [], NOW)
    return result, calls


def test_a_device_the_loader_is_still_sweeping_is_not_repaired(monkeypatch):
    # Traccar device, cursor (backfill_at) below its target (last_fixtime) and below the
    # newest bead: a coverage widened and swept again from its floor
    (kept, more), calls = _verify(monkeypatch, ("traccar", T1, T2, BEAD))
    assert (kept, more) == (0, False)
    assert calls["archive_gaps"] == 0 and calls["repair_gap"] == []
    assert calls["save"] == []  # neither check moves on: both resume once it has caught up


def test_a_full_pass_in_progress_pauses_while_the_loader_sweeps(monkeypatch):
    state = {"verify_at": NOW - 30 * 86400, "verify_recent_at": NOW}
    (kept, more), calls = _verify(monkeypatch, ("traccar", T1, T2, BEAD), state)
    assert (kept, more) == (0, False)
    assert calls["archive_gaps"] == 0 and calls["save"] == []


def test_a_caught_up_device_is_repaired(monkeypatch):
    (kept, _more), calls = _verify(monkeypatch, ("traccar", BEAD, BEAD, BEAD))
    assert calls["repair_gap"] == [(datetime(2026, 1, 1), 7)]
    assert kept == 1


def test_a_live_device_a_poll_behind_is_repaired(monkeypatch):
    # target moved on, the loader has not fetched yet, but its cursor is past every bead
    cursor, target = datetime(2026, 12, 12, 2, 22, 50), datetime(2026, 12, 12, 2, 24, 46)
    (_kept, _more), calls = _verify(monkeypatch, ("traccar", cursor, target, BEAD))
    assert calls["repair_gap"] == [(datetime(2026, 1, 1), 7)]


def test_a_push_unit_is_never_skipped(monkeypatch):
    # source <> 'traccar': nothing is swept, even with a despiked frontier below last_fixtime
    (_kept, _more), calls = _verify(monkeypatch, ("osmand", T1, T2, BEAD))
    assert calls["repair_gap"] == [(datetime(2026, 1, 1), 7)]


def test_a_device_without_a_registry_row_is_checked(monkeypatch):
    (_kept, _more), calls = _verify(monkeypatch, None)
    assert calls["repair_gap"] == [(datetime(2026, 1, 1), 7)]
