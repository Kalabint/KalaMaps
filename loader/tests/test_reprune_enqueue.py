"""queue_reprune — the archive self-heal enqueue (Concern B).

A late_recovery fetch that ingested NEW rows (job-inserted at OLD fixtimes) leaves a span
the pruner's delta gap scan can miss — a concentrated hole below its 0.9 sub-band
tolerance — so it never re-prunes into km_pruned and the recovered rows are eventually
lost when km_positions rolls with retention. The loader KNOWS the span, so it enqueues an
unconditional pruner.reprune over the fetched window. This pins the job shape (kind,
params, epoch from/to) and the exact-span dedup, using the same recording-cursor pattern
as test_late_upload.

The wiring into run_fetch (fires for every late_recovery origin when new_rows > 0) is
DB/loop-reachable only and not unit-pinned here, per brief.
"""

import json
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

FRM = datetime(2026, 7, 21, 6, 0, tzinfo=timezone.utc)
TO = datetime(2026, 7, 21, 9, 0, tzinfo=timezone.utc)


class _Cursor:
    def __init__(self, log, dup):
        self.log = log
        self.dup = dup

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.log.append((" ".join(sql.split()), params))

    def fetchone(self):
        return (1,) if self.dup else None


class _Km:
    def __init__(self, dup=False):
        self.executed = []
        self.dup = dup
        self.commits = 0

    def cursor(self):
        return _Cursor(self.executed, self.dup)

    def commit(self):
        self.commits += 1


def _inserts(km):
    return [(sql, p) for sql, p in km.executed if "INSERT INTO km_jobs" in sql]


def test_reprune_job_shape_is_pruner_native_epochs():
    km = _Km(dup=False)
    assert loader.queue_reprune(km, "traccar", 54, FRM, TO) is True
    ins = _inserts(km)
    assert len(ins) == 1
    sql, params = ins[0]
    assert "'pruner.reprune'" in sql  # kind is a SQL literal
    body = json.loads(params[0])
    assert body["server_id"] == "traccar"
    assert body["device_id"] == 54  # single device, not a device_ids list
    assert body["from"] == FRM.timestamp()  # epochs, not ISO — the pruner's currency
    assert body["to"] == TO.timestamp()


def test_reprune_dedup_skips_identical_span_already_queued():
    km = _Km(dup=True)
    assert loader.queue_reprune(km, "traccar", 54, FRM, TO) is False
    assert _inserts(km) == []  # no stacked reprune


def test_reprune_dedup_probe_pins_server_device_and_span():
    km = _Km(dup=True)
    loader.queue_reprune(km, "traccar", 54, FRM, TO)
    selects = [p for sql, p in km.executed if "SELECT 1 FROM km_jobs" in sql]
    assert selects == [("traccar", 54, FRM.timestamp(), TO.timestamp())]
