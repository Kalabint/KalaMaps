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

The top-follow is pinned by an in-memory replay of that
incident's shape: rows with arrival times, a pump whose target is receive time,
and run_fetch with its DB/HTTP collaborators swapped for dict-backed fakes.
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
    span = loader.late_upload_span(batch, cursor, NOW, NOW)
    assert span == (cursor - loader.LATE_REFETCH_S, NOW)


def test_historical_skew_does_not_retrigger():
    # A row originally ingested late keeps its skew forever; only a RECENT
    # serverTime (this upload) may trigger, else every backfill re-fires.
    old = NOW - 90 * 86400
    batch = [_pos(old - 4000, old)]  # 4000 s skew, but received 90 d ago
    assert loader.late_upload_span(batch, NOW - 120, NOW, NOW) is None


def test_ordinary_live_rows_do_not_trigger():
    batch = [_pos(NOW - 60, NOW - 55), _pos(NOW - 10, NOW - 5)]
    assert loader.late_upload_span(batch, NOW - 120, NOW, NOW) is None


def test_missing_fields_and_empty_batch_are_ignored():
    assert loader.late_upload_span([], NOW - 120, NOW, NOW) is None
    assert loader.late_upload_span([{"fixTime": None}, {}], NOW - 120, NOW, NOW) is None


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
            [{"serverTime": "not-a-ts", "fixTime": _iso(NOW - 60)}], NOW - 120, NOW, NOW
        )
        is None
    )
    assert (
        loader.late_upload_span(
            [{"serverTime": _iso(NOW - 30), "fixTime": "garbage"}], NOW - 120, NOW, NOW
        )
        is None
    )


def test_malformed_row_does_not_block_a_later_burst():
    # `continue`, not `return`: a bad row must not hide a real burst behind it.
    cursor = NOW - 120
    batch = [{"serverTime": "xxx", "fixTime": "yyy"}, _pos(NOW - 2500, NOW - 30)]
    assert loader.late_upload_span(batch, cursor, NOW, NOW) == (
        cursor - loader.LATE_REFETCH_S,
        NOW,
    )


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


# ── the burst's top is still in flight (top-follow) ─────
#
# Measured shape (tc_positions): a log flushed in fixtime order, one row/min and
# then ~1 Hz. The pump fetched [07:55:09.785, target] with target = Traccar
# lastUpdate (receive time), got rows up to 08:54:15 and moved the cursor to
# target; the rest arrived after and landed below it. The recovery job spanned only
# [cursor - 6 h, cursor], below the burst.

T0 = 1_794_873_600.0  # 00:00:00 UTC


def _t(h, m, s=0.0):
    return T0 + h * 3600 + m * 60 + s


def _incident_rows():
    """(fix_ts, arrival_ts) of the replayed Traccar rows, in fixtime order."""
    rows = []
    below = [_t(6, 58, 15) + 60 * i for i in range(57)]  # 06:58:15..07:54:15
    for i, f in enumerate(below):
        rows.append((f, _t(9, 10, 26) + 7 * i / len(below)))
    window = [_t(7, 55, 15) + 60 * i for i in range(60)]  # 07:55:15..08:54:15
    for i, f in enumerate(window):
        rows.append((f, _t(9, 10, 34) + 8.8 * i / len(window)))
    for i in range(12):  # 08:55:15..09:06:15, arrived 09:10:49..09:10:50
        rows.append((_t(8, 55, 15) + 60 * i, _t(9, 10, 49) + 0.1 * i))
    # ~1 Hz 09:07:15..09:13:45 flushed 09:10:50.4..09:13:49 (lag shrinks to ~4 s)
    f0, f1, a0, a1 = _t(9, 7, 15), _t(9, 13, 45), _t(9, 10, 50.4), _t(9, 13, 49)
    for i in range(int(f1 - f0) + 1):
        f = f0 + i
        rows.append((f, a0 + (a1 - a0) * (f - f0) / (f1 - f0)))
    for i in range(7):  # live again, one row/min, ~4 s receive lag
        rows.append((_t(9, 14, 45) + 60 * i, _t(9, 14, 49) + 60 * i))
    return rows


class _Replay:
    """Traccar + km_positions + km_jobs + the pump cursor, in memory."""

    def __init__(self):
        self.traccar = {i: fa for i, fa in enumerate(_incident_rows())}  # id -> (fix, arrival)
        self.km = {}  # id -> (fix, job_id that inserted it, or None = pump)
        self.jobs = []  # queued params, FIFO like claim_job's ORDER BY id
        self.ran = []
        self.clock = _t(9, 10, 44)
        self.cursor = _t(7, 55, 9.785)
        self.job_id = None

    def arrived(self, lo, hi):
        return [
            (pid, f, a) for pid, (f, a) in self.traccar.items() if a <= self.clock and lo <= f < hi
        ]

    def insert(self, rows):
        for pid, f, _a in rows:
            self.km.setdefault(pid, (f, self.job_id))
        return len(rows)

    def pump(self):
        """One catch-up chunk: [cursor, lastUpdate], cursor -> lastUpdate (_despike_block)."""
        target = max(a for f, a in self.traccar.values() if a <= self.clock)
        if target <= self.cursor:
            return
        batch = self.arrived(self.cursor, target + 1e-6)
        self.job_id = None
        self.insert(batch)
        span = loader.late_upload_span(
            [_pos(f, a) for _pid, f, a in batch], self.cursor, target, self.clock
        )
        if span:
            loader.queue_late_recovery(_JobsKm(self), "s", 41, *span)
        self.cursor = target

    def run_job(self):
        params = self.jobs.pop(0)
        self.ran.append(params)
        self.job_id = len(self.ran)
        loader.run_fetch(_JobsKm(self), self.job_id, params, self.clock)


class _JobsCursor:
    def __init__(self, replay):
        self.r = replay
        self.dup = None

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        if "SELECT 1 FROM km_jobs" in sql:  # queue_late_recovery's dedup
            self.dup = (1,) if self.r.jobs else None
        elif "INSERT INTO km_jobs" in sql:
            self.r.jobs.append(json.loads(params[0]))

    def fetchone(self):
        return self.dup


class _JobsKm:
    def __init__(self, replay):
        self.r = replay

    def cursor(self):
        return _JobsCursor(self.r)

    def commit(self):
        pass


def _patch_run_fetch(monkeypatch, r):
    from datetime import timezone

    def ts(dt):
        return dt.astimezone(timezone.utc).timestamp()

    def fetch_range(km, conn, device, frm, to, step=None):
        return r.insert(r.arrived(ts(frm), ts(to)))

    def count_window(km, sid, device, frm, to):
        return sum(1 for f, _j in r.km.values() if ts(frm) <= f < ts(to))

    def newest_inserted(km, sid, device, frm, to, job_id):
        mine = [f for f, j in r.km.values() if j == job_id and ts(frm) <= f < ts(to)]
        return _aware(max(mine)) if mine else None

    def load_state(km, sid, device):
        return {"backfill_at": _aware(r.cursor).replace(tzinfo=None)}

    monkeypatch.setattr(loader, "data_sources", lambda km: [{"server_id": "s"}])
    monkeypatch.setattr(loader, "server_devices", lambda km, sid: [41])
    monkeypatch.setattr(loader, "job_cancelled", lambda km, job_id: False)
    monkeypatch.setattr(loader, "fetch_range", fetch_range)
    monkeypatch.setattr(loader, "_count_window", count_window)
    monkeypatch.setattr(loader, "_newest_inserted", newest_inserted, raising=False)
    monkeypatch.setattr(loader, "load_state", load_state)
    monkeypatch.setattr(loader, "_despike_pending_blocks", lambda *a: None)
    monkeypatch.setattr(loader, "despike_device", lambda *a: None)
    monkeypatch.setattr(loader, "job_progress", lambda *a: None)
    monkeypatch.setattr(loader, "coverage_floor", lambda *a: None)


def _replay_incident(monkeypatch):
    """The main loop's order per iteration: claim one job, then one pump pass."""
    r = _Replay()
    _patch_run_fetch(monkeypatch, r)
    while r.clock <= _t(9, 30):
        if r.jobs:
            r.run_job()
        r.pump()
        r.clock += 60
    return r


def test_detector_span_covers_its_own_fetch_window():
    # The 09:10:44 batch: [07:55:09.785, lastUpdate 09:10:42.852], rows up to 08:54:15.
    lo, hi = _t(7, 55, 9.785), _t(9, 10, 42.852)
    batch = [_pos(_t(7, 55, 15) + 60 * i, _t(9, 10, 34) + 0.15 * i) for i in range(60)]
    span = loader.late_upload_span(batch, lo, hi, _t(9, 10, 44))
    assert span is not None
    assert span[0] <= lo - loader.LATE_REFETCH_S  # bottom-probe seed unchanged
    assert span[1] >= hi  # the rows still in flight inside the window (08:55:15..)


def test_replayed_incident_recovers_every_burst_row(monkeypatch):
    r = _replay_incident(monkeypatch)
    want = {pid for pid, (f, a) in r.traccar.items() if a <= r.clock}
    missing = sorted(r.traccar[pid][0] for pid in want - set(r.km))
    assert missing == [], f"{len(missing)} rows never landed, first fix {missing[:1]}"


def test_replayed_incident_pump_alone_loses_the_flush(monkeypatch):
    # The defect itself: without the recovery jobs the cursor outruns the flush.
    r = _Replay()
    _patch_run_fetch(monkeypatch, r)
    while r.clock <= _t(9, 30):
        r.pump()
        r.jobs.clear()
        r.clock += 60
    lost = [f for pid, (f, a) in r.traccar.items() if pid not in r.km]
    above = [f for f in lost if f >= _t(7, 55, 9.785)]  # inside/above the fetch window
    assert min(above) == _t(8, 55, 15)  # the first row that arrived after the fetch
    assert len(above) > 300


def test_follow_chain_terminates_and_stays_serialized(monkeypatch):
    r = _replay_incident(monkeypatch)
    assert r.jobs == []  # chain ended: the last follow round landed nothing
    follows = [p["follow"] for p in r.ran if "follow" in p]
    assert follows == list(range(len(follows)))  # one round at a time, 0, 1, 2, ...
    assert len(r.ran) <= 10


def test_follow_round_stretches_to_the_pump_cursor(monkeypatch):
    r = _Replay()
    _patch_run_fetch(monkeypatch, r)
    seen = []
    monkeypatch.setattr(
        loader, "fetch_range", lambda km, conn, dev, frm, to, step=None: seen.append(to) or 0
    )
    r.cursor = _t(9, 12, 45)
    params = {
        "device_ids": [41],
        "server_id": "s",
        "from": _iso(_t(9, 8, 30)),
        "to": _iso(_t(9, 10, 42)),
        "late_recovery": True,
        "follow": 1,
    }
    loader.run_fetch(_JobsKm(r), 1, params, r.clock)
    assert seen == [_aware(r.cursor)]


def _one_round(monkeypatch, follow):
    """run_fetch over a window that lands new rows; returns the continuations queued."""
    r = _Replay()
    r.clock = _t(9, 11, 44)
    _patch_run_fetch(monkeypatch, r)
    r.cursor = _t(9, 10, 42)
    params = {
        "device_ids": [41],
        "server_id": "s",
        "from": _iso(_t(1, 55, 9)),
        "to": _iso(_t(9, 10, 42)),
        "late_recovery": True,
    }
    if follow is not None:
        params["follow"] = follow
    r.job_id = 1
    loader.run_fetch(_JobsKm(r), 1, params, r.clock)
    return r.jobs


def test_detector_round_queues_bottom_probe_and_follow(monkeypatch):
    queued = _one_round(monkeypatch, follow=0)
    assert [p.get("follow") for p in queued] == [1, None]
    follow = queued[0]
    # from = the newest row recovered by 09:11:44: inside the 1 Hz part, below its end
    assert _t(9, 7, 15) < loader._parse_fixtime(follow["from"]).timestamp() < _t(9, 12, 31)


def test_follow_round_does_not_seed_a_bottom_probe(monkeypatch):
    assert [p.get("follow") for p in _one_round(monkeypatch, follow=2)] == [3]


def test_recon_and_continuations_do_not_follow(monkeypatch):
    assert [p.get("follow") for p in _one_round(monkeypatch, follow=None)] == [None]
    km = _RecordingKm()
    loader.queue_late_recovery(km, "s", 41, NOW - 3600, NOW, recon=True)
    assert "follow" not in _inserted_job_params(km)
    km = _RecordingKm()
    loader.queue_late_recovery(km, "s", 41, NOW - 3600, NOW)
    assert _inserted_job_params(km)["follow"] == 0
