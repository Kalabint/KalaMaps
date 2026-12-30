"""loader.import_tick's answer to the main loop: whether to re-tick soon for imports."""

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
