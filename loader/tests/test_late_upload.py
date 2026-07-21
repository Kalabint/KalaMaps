"""late_upload_span — the delayed-log-upload detector.

A tracker can run two channels: live keepalives with current fixtimes (they keep
the fixtime-master cursor advancing) and a full-rate log uploaded minutes-to-
hours later, whose older rows land below the cursor where the pump never looks
again. The detector sees the upload's visible top — a row inside the fetch
window whose serverTime is fresh yet far ahead of its fixTime — and returns the
bounded recovery span. A historical row re-fetched later keeps its original
(old) serverTime and must NOT re-trigger on every backfill pass.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

NOW = 1_800_000_000.0


def _pos(fix_ts, server_ts):
    from datetime import datetime, timezone

    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat()  # noqa: E731
    return {"fixTime": iso(fix_ts), "serverTime": iso(server_ts)}


def test_fresh_skewed_row_triggers_with_bounded_span():
    cursor = NOW - 120
    batch = [
        _pos(NOW - 60, NOW - 55),  # live row, no skew
        _pos(NOW - 2500, NOW - 30),  # burst top: old fix, fresh receive
    ]
    span = loader.late_upload_span(batch, cursor, NOW)
    assert span == (cursor - loader.LATE_REFETCH_S, cursor)


def test_historical_skew_does_not_retrigger():
    # A row originally ingested late keeps its skew forever; only a RECENT
    # serverTime (this upload) may trigger, else every backfill re-fires.
    old = NOW - 90 * 86400
    batch = [_pos(old - 4000, old)]  # 4000 s skew, but received 90 d ago
    assert loader.late_upload_span(batch, NOW - 120, NOW) is None


def test_ordinary_live_rows_do_not_trigger():
    batch = [_pos(NOW - 60, NOW - 55), _pos(NOW - 10, NOW - 5)]
    assert loader.late_upload_span(batch, NOW - 120, NOW) is None


def test_missing_fields_and_empty_batch_are_ignored():
    assert loader.late_upload_span([], NOW - 120, NOW) is None
    assert loader.late_upload_span([{"fixTime": None}, {}], NOW - 120, NOW) is None


def _aware(ts):
    from datetime import datetime, timezone

    return datetime.fromtimestamp(ts, timezone.utc)


def test_bottom_probe_doubles_below_the_last_window():
    # [T-6h, T] found new rows -> next window is [T-18h, T-6h] (2x span, below).
    frm, to, floor = _aware(NOW - 21600), _aware(NOW), _aware(NOW - 86400 * 30)
    assert loader.late_next_window(frm, to, floor) == (_aware(NOW - 3 * 21600), frm)


def test_bottom_probe_clamps_at_the_floor():
    frm, to = _aware(NOW - 21600), _aware(NOW)
    floor = _aware(NOW - 30000)  # shallower than the doubled window
    assert loader.late_next_window(frm, to, floor) == (floor, frm)


def test_bottom_probe_stops_at_the_floor():
    frm, to = _aware(NOW - 21600), _aware(NOW)
    assert loader.late_next_window(frm, to, frm) is None  # floor reached
    assert loader.late_next_window(frm, to, _aware(NOW)) is None  # floor above frm
