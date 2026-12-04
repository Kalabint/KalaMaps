"""run_fetch: a whole-history fetch starts at the device's first known position, reports
its progress for the Services page, and a cancel stops it within a device."""

import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

NOW = datetime(2026, 12, 4, tzinfo=timezone.utc)


def _run(monkeypatch, earliest, cancel_after=None):
    calls = {"fetch": [], "progress": []}
    monkeypatch.setattr(loader, "data_sources", lambda km: [{"server_id": "s"}])
    monkeypatch.setattr(loader, "server_devices", lambda km, sid: [1, 2])
    monkeypatch.setattr(loader, "load_state", lambda km, sid, d: {"earliest_fixtime": earliest})
    monkeypatch.setattr(loader, "_despike_pending_blocks", lambda *a: None)
    monkeypatch.setattr(loader, "despike_device", lambda *a: None)
    monkeypatch.setattr(loader, "_tick", lambda: None)
    monkeypatch.setattr(loader, "job_progress", lambda km, j, p: calls["progress"].append(p))
    monkeypatch.setattr(
        loader,
        "job_cancelled",
        lambda km, j: cancel_after is not None and len(calls["progress"]) >= cancel_after,
    )

    def fake_fetch_range(km, conn, device, frm, to, step=None):
        calls["fetch"].append((device, frm))
        lo = frm
        while lo < to:
            if step(lo) is False:
                break
            lo += (to - frm) / 4
        return 0

    monkeypatch.setattr(loader, "fetch_range", fake_fetch_range)
    result = loader.run_fetch(
        None, 7, {"full_history": True, "to": NOW.isoformat()}, NOW.timestamp()
    )
    return result, calls


def test_whole_history_starts_at_the_first_known_position(monkeypatch):
    first = datetime(2017, 3, 1)
    _, calls = _run(monkeypatch, first)
    assert [f for _d, f in calls["fetch"]] == [first.replace(tzinfo=timezone.utc)] * 2


def test_without_a_known_first_position_it_starts_in_2000(monkeypatch):
    _, calls = _run(monkeypatch, None)
    assert calls["fetch"][0][1] == datetime(2000, 1, 1, tzinfo=timezone.utc)


def test_progress_runs_over_all_devices(monkeypatch):
    _, calls = _run(monkeypatch, datetime(2017, 3, 1))
    pcts = [p["pct"] for p in calls["progress"]]
    assert pcts == sorted(pcts) and pcts[0] == 0 and 37 <= pcts[-1] < 100
    assert calls["progress"][-1]["device"] == 2


def test_a_cancel_stops_within_the_device(monkeypatch):
    (status, _r), calls = _run(monkeypatch, datetime(2017, 3, 1), cancel_after=2)
    assert status == "cancelled"
    assert [d for d, _f in calls["fetch"]] == [1]
