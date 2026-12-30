"""loader.recheck (the filter applied again to stored positions) and the settings behind
the filter.

The database is a small in-memory stand-in that answers the statements the job runs.
All coordinates are invented."""

import json
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from despike import DespikeConfig  # noqa: E402

import loader  # noqa: E402

KEY = ("osmand", 1)
START = datetime(2024, 5, 1, 12)


def epoch(t):
    return t.replace(tzinfo=timezone.utc).timestamp()


class FakeKm:
    def __init__(self, rows, despiked, params=None, status="queued"):
        self.rows = rows  # [id, fixtime, lon, lat, knots, accuracy, is_spike]
        self.despiked = despiked
        self.job = {"id": 5, "status": status, "params": params or {}, "progress": {}}
        self.queued = []  # (kind, params)
        self.result = None
        self.cancel_after = None  # progress writes until a cancel arrives
        self.older_archive = False

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        pass

    def rollback(self):
        pass


class FakeCursor:
    def __init__(self, db):
        self.db = db
        self.got = []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, p=()):
        assert sql.count("%s") == len(p), (sql, p)
        db, job = self.db, self.db.job
        q = " ".join(sql.split())
        rows = sorted(db.rows, key=lambda r: (r[1], r[0]))
        self.got = []
        if q.startswith("SELECT id, status, params, progress FROM km_jobs"):
            if job["status"] in ("queued", "running", "cancel_requested"):
                self.got = [(job["id"], job["status"], job["params"], job["progress"])]
        elif q.startswith("UPDATE km_jobs SET status='running'"):
            job["status"] = "running"
        elif q.startswith("SELECT status FROM km_jobs"):
            self.got = [(job["status"],)]
        elif q.startswith("UPDATE km_jobs SET progress"):
            job["progress"] = json.loads(p[0])
            if db.cancel_after is not None:
                db.cancel_after -= 1
                if db.cancel_after == 0:
                    job["status"] = "cancel_requested"
        elif q.startswith("UPDATE km_jobs SET status=%s"):
            job["status"], db.result = p[0], json.loads(p[1])
        elif q.startswith("INSERT INTO km_jobs"):
            db.queued.append(("pruner.backfill", json.loads(p[0])))
        elif q.startswith("SELECT server_id, deviceid FROM km_loader_state"):
            self.got = [KEY]
        elif q.startswith("SELECT despiked_fixtime"):
            self.got = [(db.despiked,)]
        elif q.startswith("SELECT min(fixtime)"):
            self.got = [(rows[0][1] if rows else None,)]
        elif q.startswith("SELECT 1 FROM km_pruned"):
            self.got = [(1,)] if db.older_archive else []
        elif q.startswith("SELECT max(fixtime)"):
            in_range = [r[1] for r in rows if p[2] <= r[1] < p[3]]
            self.got = [(max(in_range, default=None),)]
        elif q.startswith("SELECT id, EXTRACT"):
            if "LIMIT" in q:
                found = [r for r in rows if r[1] >= p[2]][: p[3]]
            else:
                found = [r for r in rows if p[2] <= r[1] < p[3]]
            self.got = [(r[0], epoch(r[1]), *r[2:]) for r in found]
        elif q.startswith("UPDATE km_positions SET is_spike"):
            verdict, _sid, _dev, ids, old = p
            for r in db.rows:
                if r[0] in ids and r[6] is old:
                    r[6] = verdict
        elif q.startswith("UPDATE km_workers"):
            pass
        else:
            raise AssertionError(q)

    def fetchone(self):
        return self.got[0] if self.got else None

    def fetchall(self):
        return self.got


def drive(start=START, n=60, first_id=1, aside=30, spike=False):
    """A fix every 10 s going north at 36 km/h; number `aside` lies 500 m to the east."""
    rows = []
    for i in range(n):
        lon = 0.0045 if i == aside else 0.0
        rows.append(
            [first_id + i, start + timedelta(seconds=10 * i), lon, i * 0.0009, 19.4, 5.0, spike]
        )
    return rows


def spikes(db):
    return [r[0] for r in db.rows if r[6]]


@pytest.fixture(autouse=True)
def default_filter():
    loader.use_despike_config(DespikeConfig())
    yield
    loader.use_despike_config(DespikeConfig())


def run(db, budget_s=60):
    return loader.recheck_tick(db, budget_s)


def test_settings_become_the_filter_and_unset_ones_stay_default():
    cfg = loader.despike_config({"loader.jump_kmh": 80, "loader.speed_share_pct": 40})
    assert (cfg.jump_kmh, cfg.carried_share) == (80.0, 0.4)
    assert cfg.edge_kmh == DespikeConfig().edge_kmh
    assert loader.despike_config({}) == DespikeConfig()
    named = loader.despike_config(
        {
            "loader.slow_excursion_kmh": 4,
            "loader.drift_reach_m": 900,
            "loader.departure_edge_kmh": 200,
        }
    )
    assert (named.jitter_gate_kmh, named.drift_reach_m, named.edge_kmh) == (4.0, 900.0, 200.0)


def test_writes_the_changed_answers_and_queues_the_prune():
    db = FakeKm(drive(), despiked=START + timedelta(seconds=590))
    assert run(db) is False
    assert spikes(db) == [31]
    assert db.job["status"] == "done"
    assert db.result == {"checked": 60, "dropped": 1, "restored": 0}
    at = int(epoch(START + timedelta(seconds=300)))
    assert db.queued == [("pruner.backfill", {"device_ids": [1], "from_fixtime": at})]


def test_a_looser_filter_brings_a_position_back():
    rows = drive()
    rows[30][6] = True
    db = FakeKm(rows, despiked=START + timedelta(seconds=590))
    loader.use_despike_config(DespikeConfig(jump_kmh=300))
    run(db)
    assert spikes(db) == []
    assert db.result == {"checked": 60, "dropped": 0, "restored": 1}


def test_nothing_changed_queues_nothing():
    rows = drive()
    rows[30][6] = True
    db = FakeKm(rows, despiked=START + timedelta(seconds=590))
    run(db)
    assert db.result == {"checked": 60, "dropped": 0, "restored": 0}
    assert db.queued == []


def test_pending_rows_are_the_normal_runs():
    rows = drive()
    for r in rows[25:]:
        r[6] = None
    db = FakeKm(rows, despiked=rows[24][1])
    run(db)
    assert all(r[6] is None for r in db.rows[25:])
    assert db.result["checked"] == 25


def test_leaves_the_live_edge_alone():
    start = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0) - timedelta(hours=1)
    rows = drive(start, n=360, aside=350)  # an hour, the aside fix 100 s before the frontier
    db = FakeKm(rows, despiked=rows[-1][1])
    run(db)
    assert spikes(db) == []
    edge = rows[-1][1] - timedelta(seconds=loader.BACKFILL_LEADOUT_S)
    assert db.result["checked"] == sum(r[1] < edge for r in rows)


def test_from_a_date_and_across_a_gap_of_weeks():
    old = drive()
    new = drive(START + timedelta(days=40), first_id=1000)
    db = FakeKm(old + new, despiked=new[-1][1], params={"from_fixtime": epoch(new[0][1])})
    run(db)
    assert spikes(db) == [1030]

    db = FakeKm(drive() + drive(START + timedelta(days=40), first_id=1000), despiked=new[-1][1])
    run(db)
    assert spikes(db) == [31, 1030]


def test_a_slice_keeps_its_place_and_the_next_goes_on_from_it():
    new = drive(START + timedelta(days=2), first_id=1000)
    db = FakeKm(drive() + new, despiked=new[-1][1])
    assert run(db, budget_s=0) is True  # one piece, the newest
    assert spikes(db) == [1030]
    assert db.job["status"] == "running"
    assert db.job["progress"]["recheck"]["checked"] == 60
    assert run(db) is False
    assert spikes(db) == [31, 1030]
    assert db.result == {"checked": 120, "dropped": 2, "restored": 0}


def test_cancel_stops_and_still_prunes_what_changed():
    new = drive(START + timedelta(days=2), first_id=1000)
    db = FakeKm(drive() + new, despiked=new[-1][1])
    db.cancel_after = 1
    assert run(db) is False
    assert db.job["status"] == "cancelled"
    assert spikes(db) == [1030]
    assert db.queued[0][1]["from_fixtime"] >= int(epoch(new[0][1]))


def test_the_first_hour_stays_where_the_cache_was_cut():
    db = FakeKm(drive(n=500, aside=30), despiked=START + timedelta(seconds=4990))
    db.older_archive = True
    run(db)
    assert spikes(db) == []
    assert db.result["checked"] == 500 - 360


def test_the_live_check_of_a_block_uses_the_settings_too():
    """_despike_block, the path of fetched and imported rows."""

    class BlockKm:
        def __init__(self):
            self.spiked = []

        def cursor(self):
            outer = self

            class C:
                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    return False

                def execute(self, sql, p=()):
                    if "is_spike=true" in sql:
                        outer.spiked += p[2]

                def fetchall(self):
                    return [(r[0], epoch(r[1]), *r[2:6], None) for r in drive()]

            return C()

        def commit(self):
            pass

    loader.use_despike_config(DespikeConfig(jump_kmh=300))
    km = BlockKm()
    loader._despike_block(km, *KEY, START, START + timedelta(days=1), advance_cursor=False)
    assert km.spiked == []
    loader.use_despike_config(DespikeConfig())
    loader._despike_block(km, *KEY, START, START + timedelta(days=1), advance_cursor=False)
    assert km.spiked == [31]
