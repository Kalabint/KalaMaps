"""_maybe_queue_recon asks km_jobs only when its answer can be "due": the newest recon job it
last read is older than the interval, or it has read none (a restart)."""

import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

CONN = {"server_id": "s"}
DEVICE = 41
CURSOR = datetime(2026, 1, 2, 12, 0)
INTERVAL = 3600.0


class _Km:
    """km_jobs as this function sees it: the newest recon job's created_at."""

    def __init__(self, newest=None):
        self.newest = newest
        self.asked = 0

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        assert "max(created_at) FROM km_jobs" in sql
        self.asked += 1

    def fetchone(self):
        return (self.newest,)

    def commit(self):
        pass


class _Clock(datetime):
    at = datetime(2026, 1, 2, 12, 0, tzinfo=timezone.utc)

    @classmethod
    def now(cls, tz=None):
        return cls.at


@pytest.fixture()
def queued(monkeypatch):
    sweeps = []
    monkeypatch.setattr(loader, "RECON_INTERVAL_S", INTERVAL)
    monkeypatch.setattr(loader, "_recon_seen", {})
    monkeypatch.setattr(loader, "datetime", _Clock)
    monkeypatch.setattr(loader, "load_state", lambda *a: None)
    monkeypatch.setattr(loader, "probe_earliest", lambda *a: None)
    monkeypatch.setattr(loader, "queue_late_recovery", lambda km, *a, **k: sweeps.append(a) or True)
    return sweeps


def _run(km, after_s=0.0, device=DEVICE, server="s"):
    _Clock.at = datetime(2026, 1, 2, 12, 0, tzinfo=timezone.utc) + timedelta(seconds=after_s)
    return loader._maybe_queue_recon(km, {"server_id": server}, device, CURSOR)


def _job(at_s):
    return datetime(2026, 1, 2, 12, 0, tzinfo=timezone.utc) + timedelta(seconds=at_s)


def test_a_recent_job_is_read_once_until_the_interval_has_passed(queued):
    km = _Km(_job(-10))
    for after in (0, 60, INTERVAL - 11):
        assert _run(km, after) is False
    assert km.asked == 1 and not queued

    assert _run(km, INTERVAL - 10) is True  # due on the second, as with a query every tick
    assert km.asked == 2 and len(queued) == 1


def test_a_due_device_is_asked_every_time_until_a_job_is_there(queued):
    km = _Km(None)
    assert _run(km) is True
    assert _run(km, 1) is True  # the queue is stubbed: still no job, so still asked
    km.newest = _job(-2 * INTERVAL)
    assert _run(km, 2) is True
    assert _run(km, 3) is True
    assert km.asked == 4 and len(queued) == 4


def test_a_second_loaders_job_is_seen_when_the_remembered_one_runs_out(queued):
    km = _Km(_job(0))
    assert _run(km) is False
    km.newest = _job(INTERVAL - 5)  # another loader on this database queued the next sweep
    assert _run(km, INTERVAL) is False
    assert km.asked == 2 and not queued


def test_a_restart_reads_the_database_again(queued):
    km = _Km(_job(0))
    assert _run(km) is False
    loader._recon_seen.clear()  # what a new process starts with
    km.newest = _job(-2 * INTERVAL)
    assert _run(km, 1) is True
    assert km.asked == 2


def test_devices_and_servers_are_remembered_apart(queued):
    km = _Km(_job(0))
    assert _run(km) is False
    km.newest = None
    assert _run(km, 1, device=DEVICE + 1) is True
    assert _run(km, 1, server="t") is True
    assert len(queued) == 2
