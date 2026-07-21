"""late_upload_span — the delayed-log-upload detector.

A tracker can run two channels: live keepalives with current fixtimes (they keep
the fixtime-master cursor advancing) and a full-rate log uploaded minutes-to-
hours later, whose older rows land below the cursor where the pump never looks
again. The detector sees the upload's visible top — a row inside the fetch
window whose serverTime is fresh yet far ahead of its fixTime — and returns the
bounded recovery span. A historical row re-fetched later keeps its original
(old) serverTime and must NOT re-trigger on every backfill pass.

Also pins two adversarial-review fixes reachable without a DB:
  - malformed serverTime/fixTime is skipped, not raised (it used to crash the
    scan BEFORE the chunk upsert, refetching + re-crashing the same batch);
  - late_recovery jobs pin their connection via a server_id param (shared
    numeric device ids would otherwise probe both servers and dedup across them).
The other review fixes are DB/loop-reachable only — the pruner delta-scan bead
arithmetic, the gap-cursor pending-id hold, the coverage-floor clamp, the
demand-path despike drain, and the main-loop pump-between-claims — and are not
unit-pinned here (no DB harness, per brief).
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

NOW = 1_800_000_000.0


def _iso(ts):
    from datetime import datetime, timezone

    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


def _pos(fix_ts, server_ts):
    return {"fixTime": _iso(fix_ts), "serverTime": _iso(server_ts)}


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


# ── malformed-timestamp resilience (fix 5) ─────────────────────────────────────


def test_malformed_serverTime_is_skipped_not_raised():
    # A garbage serverTime/fixTime raised out of _parse_fixtime BEFORE the chunk upsert,
    # wedging the device's catch-up (identical batch refetched + re-crashed every scan).
    assert (
        loader.late_upload_span(
            [{"serverTime": "not-a-ts", "fixTime": _iso(NOW - 60)}], NOW - 120, NOW
        )
        is None
    )
    assert (
        loader.late_upload_span(
            [{"serverTime": _iso(NOW - 30), "fixTime": "garbage"}], NOW - 120, NOW
        )
        is None
    )


def test_malformed_row_does_not_block_a_later_burst():
    # `continue`, not `return`: a bad row must not hide a real burst behind it.
    cursor = NOW - 120
    batch = [{"serverTime": "xxx", "fixTime": "yyy"}, _pos(NOW - 2500, NOW - 30)]
    assert loader.late_upload_span(batch, cursor, NOW) == (cursor - loader.LATE_REFETCH_S, cursor)


# ── late_recovery jobs pin their connection (fix 7) ────────────────────────────


class _RecordingCursor:
    """Records execute() calls; fetchone() finds no dup so the guarded INSERT runs."""

    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.log.append((" ".join(sql.split()), params))

    def fetchone(self):
        return None


class _RecordingKm:
    def __init__(self):
        self.executed = []

    def cursor(self):
        return _RecordingCursor(self.executed)

    def commit(self):
        pass


def _inserted_job_params(km):
    inserts = [p for sql, p in km.executed if "INSERT INTO km_jobs" in sql]
    assert len(inserts) == 1
    return json.loads(inserts[0][0])


def test_late_recovery_job_params_pin_the_server():
    km = _RecordingKm()
    assert loader.queue_late_recovery(km, "traccar", 52, NOW - 3600, NOW) is True
    params = _inserted_job_params(km)
    assert params["server_id"] == "traccar"
    assert params["device_ids"] == [52]
    assert params["late_recovery"] is True


def test_late_continuation_job_params_pin_the_server():
    km = _RecordingKm()
    loader._queue_late_continuation(km, "traccar", 52, _aware(NOW - 7200), _aware(NOW - 3600))
    params = _inserted_job_params(km)
    assert params["server_id"] == "traccar"
    assert params["late_recovery"] is True
