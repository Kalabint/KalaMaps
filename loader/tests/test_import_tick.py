"""The main loop and waiting imports: when to re-tick soon, and what a sleep does about one."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402


class Result:
    done = False

    def ready(self):
        return self.done


class Pool:
    def __init__(self):
        self.result = Result()

    def apply_async(self, fn, args):
        return self.result


class Km:
    """A file whose worker reported a moment ago."""

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        pass

    def fetchone(self):
        return (False,)

    def commit(self):
        pass


def test_busy_while_a_file_is_started_or_running_and_idle_without_one(monkeypatch):
    waiting, pool = [7], Pool()
    monkeypatch.setattr(loader, "_import_pool", pool)
    monkeypatch.setattr(loader, "_import_task", None)
    monkeypatch.setattr(loader.track_import, "claim", lambda km: waiting.pop() if waiting else None)
    assert loader.import_tick(Km()) is True  # started
    assert loader.import_tick(Km()) is True  # running
    pool.result.done = True
    assert loader.import_tick(Km()) is False  # over, nothing waits
    waiting.append(8)
    pool.result.done = False
    assert loader.import_tick(Km()) is True


class FileKm(Km):
    """km_file_import answering whether a file waits, one answer per look."""

    def __init__(self, waits):
        self.waits, self.sql = list(waits), ""

    def execute(self, sql, params=None):
        self.sql = sql

    def fetchone(self):
        return (True,) if "to_regclass" in self.sql else (self.waits.pop(0),)


def test_a_sleep_starts_a_waiting_file_and_goes_on(monkeypatch):
    now, started, jobs = [0.0], [], []
    monkeypatch.setattr(loader.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(loader.time, "sleep", lambda s: now.__setitem__(0, now[0] + s))
    monkeypatch.setattr(loader, "import_tick", lambda km: started.append(now[0]))
    monkeypatch.setattr(loader, "demo_tick", lambda km: jobs.append(now[0]))
    km = FileKm([False, True, False])
    loader.rest(km, 3.5)
    # looked at 1, 2 and 3 s for a job and a file; the sleep still lasts its whole time
    assert (jobs, started, now[0], km.waits) == ([1.0, 2.0, 3.0], [2.0], 3.5, [])
