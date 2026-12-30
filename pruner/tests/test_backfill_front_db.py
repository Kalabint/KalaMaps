"""pruner.backfill on real tables while the loader is still checking rows for GPS jumps: the
stored front stops at the checked rows, so the incremental run carries on from there.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and KM_DB=kmi_...), which it
creates and drops. All coordinates are invented."""

import os
import re
import sys
from datetime import datetime, timedelta, timezone

import psycopg2
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "loader"))
sys.path.insert(0, os.path.join(ROOT, "pruner"))

if os.environ.get("KM_TEST_THROWAWAY_DB") != "1" or not os.environ.get("KM_DB", "").startswith(
    "kmi_"
):
    pytest.skip("needs a throwaway database", allow_module_level=True)

import loader  # noqa: E402
import pruner  # noqa: E402

SID = "osmand"
FIRST = datetime(2024, 5, 1)
DAYS = 20  # more than one backfill chunk
STEP_S = 120
END = FIRST + timedelta(days=DAYS)
MID = FIRST + timedelta(days=8)
NOW = END.replace(tzinfo=timezone.utc).timestamp() + 30 * 86400


def _admin(sql):
    c = psycopg2.connect(
        host=pruner.PGHOST,
        port=pruner.PGPORT,
        user=pruner.PGUSER,
        password=pruner.PGPASS,
        dbname="postgres",
    )
    c.autocommit = True
    with c.cursor() as cur:
        cur.execute(sql)
    c.close()


@pytest.fixture
def km():
    name = os.environ["KM_DB"]
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    _admin(f'CREATE DATABASE "{name}"')
    with open(os.path.join(ROOT, "kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts")) as f:
        schema = re.search(r"const SCHEMA_SQL = `(.*?)\n`;", f.read(), re.S)[1]
    conn = loader.connect()
    with conn.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS postgis")
        cur.execute(schema)
    conn.commit()
    loader.bootstrap(conn)
    pruner.bootstrap(conn)
    yield conn
    conn.close()
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def run(km, sql, *args):
    with km.cursor() as cur:
        cur.execute(sql, args)
        got = cur.fetchall() if cur.description else None
    km.commit()
    return got


def drive(km, device):
    """A fix every STEP_S, always on the move, none of them checked yet."""
    run(
        km,
        "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed) "
        "SELECT %s, n + 1, %s, %s + make_interval(secs => n * %s), "
        "8.0 + (n %% 5000) * 0.002, 47.0 + 0.01 * sin(n / 7.0), 20 "
        "FROM generate_series(0, %s) n",
        SID,
        device,
        FIRST,
        STEP_S,
        int((END - FIRST).total_seconds()) // STEP_S,
    )


def check_up_to(km, device, upto):
    """What the loader's jump check leaves behind once it has reached `upto`."""
    run(
        km,
        "UPDATE km_positions SET is_spike = false WHERE deviceid = %s AND fixtime <= %s",
        device,
        upto,
    )
    run(
        km,
        "INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime) VALUES (%s, %s, %s) "
        "ON CONFLICT (server_id, deviceid) DO UPDATE SET despiked_fixtime = EXCLUDED.despiked_fixtime",
        SID,
        device,
        upto,
    )


def job(km, params=None):
    [(job_id,)] = run(
        km,
        "INSERT INTO km_jobs (kind, status) VALUES ('pruner.backfill', 'running') RETURNING id",
    )
    status, _result = pruner.run_backfill(km, job_id, params or {}, pruner.load_tiers(km), NOW)
    assert status == "done"
    [(progress,)] = run(km, "SELECT progress FROM km_jobs WHERE id = %s", job_id)
    return progress


def state(km, device):
    return pruner.load_state(km, SID, device)[1]


def newest_bead(km, device):
    return run(km, "SELECT max(fixtime) FROM km_pruned WHERE deviceid = %s", device)[0][0]


def holes(km, device):
    """Beads whose claim differs from the checked rows before them."""
    gaps = pruner.archive_gaps(km, SID, device, FIRST - timedelta(days=1), END)
    return [g for g in gaps if g[2] != g[3]]


def follow(km, device):
    """The incremental path until it is at its ceiling."""
    tiers = pruner.load_tiers(km)
    while pruner.process_device_incremental(km, SID, device, tiers, NOW)[1]:
        pass


def epoch(t):
    return t.replace(tzinfo=timezone.utc).timestamp()


def test_the_front_stops_at_the_checked_rows(km):
    drive(km, 1)
    drive(km, 2)  # nothing checked yet
    check_up_to(km, 1, MID)

    progress = job(km)

    assert state(km, 1)["last_fixtime"] == epoch(MID) - pruner.HORIZON_S
    assert "despiked_seen" not in state(km, 1)  # the idle clock is the incremental path's
    assert newest_bead(km, 1) < MID
    assert state(km, 2) == {} and newest_bead(km, 2) is None
    frac = {k: v["frac"] for k, v in progress["devices"].items()}
    assert frac == {f"{SID}/1": pytest.approx(8 / DAYS, abs=1e-3), f"{SID}/2": 0.0}
    assert progress["pct"] == pytest.approx(100 * 4 / DAYS, abs=0.1)

    # the check reaches the end: the incremental path carries on from the front
    check_up_to(km, 1, END)
    follow(km, 1)
    assert newest_bead(km, 1) > END - timedelta(hours=1)
    assert holes(km, 1) == []


def test_an_idle_clock_that_has_run_out_is_read_and_kept(km):
    drive(km, 1)
    check_up_to(km, 1, END)
    clock = {"despiked_seen": epoch(END), "despiked_seen_at": NOW - pruner.IDLE_S}
    pruner.save_state(km, SID, 1, 0, None, clock)

    progress = job(km)

    # the stream has ended: its last row is in, as the incremental path would have it
    assert newest_bead(km, 1) == END
    assert {k: state(km, 1)[k] for k in clock} == clock
    assert progress["pct"] == 100


def test_a_ceiling_below_the_start_leaves_the_device_alone(km):
    drive(km, 1)  # sets the job's start: the oldest checked row
    check_up_to(km, 1, END)
    drive(km, 2)
    check_up_to(km, 2, FIRST)

    progress = job(km)

    assert state(km, 2) == {} and newest_bead(km, 2) is None
    assert progress["devices"][f"{SID}/2"]["frac"] == 0.0


def test_a_second_backfill_fills_the_hole_behind_a_front_set_too_far(km):
    drive(km, 1)
    check_up_to(km, 1, MID)
    job(km)
    pruner.save_state(km, SID, 1, 0, NOW - pruner.HORIZON_S, {})  # the front past the check
    check_up_to(km, 1, END)
    follow(km, 1)
    assert newest_bead(km, 1) < MID  # nothing to do, as far as the front says

    job(km)

    assert newest_bead(km, 1) > END - timedelta(hours=1)
    assert holes(km, 1) == []
    assert state(km, 1)["last_fixtime"] == NOW - pruner.HORIZON_S  # never lowered


def beads(km, upto=END):
    return run(
        km,
        "SELECT fixtime, id, skipped_points, skipped_idsum FROM km_pruned "
        "WHERE deviceid = 1 AND fixtime <= %s ORDER BY fixtime, id",
        upto,
    )


@pytest.mark.parametrize("params", [None, {"from_fixtime": epoch(FIRST)}])
def test_beads_older_than_the_first_raw_row_stay(km, params):
    drive(km, 1)
    check_up_to(km, 1, END)
    job(km)
    run(km, "DELETE FROM km_positions WHERE fixtime < %s", MID)
    old = beads(km, MID - timedelta(seconds=1))
    assert old

    job(km, params=params)

    assert beads(km, MID - timedelta(seconds=1)) == old
    assert newest_bead(km, 1) > END - timedelta(hours=1)


def walk(km, params=None):
    """A backfill's one device, in this process (a pool's workers cannot be patched)."""
    [(job_id,)] = run(
        km,
        "INSERT INTO km_jobs (kind, status) VALUES ('pruner.backfill', 'running') RETURNING id",
    )
    from_ts = (params or {}).get("from_fixtime")
    chunk = pruner.BACKFILL_DAYS * 86400
    args = (SID, 1, from_ts, NOW - pruner.HORIZON_S, chunk, pruner.load_tiers(km), job_id, NOW)
    return job_id, pruner._device_backfill(args)


def archived(km):
    """A pruned drive in which nine fixes of ten stand on the first one's spot, so that the
    beads have rows to count."""
    drive(km, 1)
    run(
        km,
        "UPDATE km_positions p SET lon = q.lon, lat = q.lat FROM km_positions q "
        "WHERE q.deviceid = p.deviceid AND q.id = p.id - p.id %% 10 AND q.id <> p.id",
    )
    check_up_to(km, 1, END)
    job(km)
    assert holes(km, 1) == []


def test_a_piece_with_beads_without_rows_is_left_and_counted(km):
    archived(km)
    # in the older of the two pieces, well past the first raw row
    gone = (FIRST + timedelta(days=3), FIRST + timedelta(days=4))
    run(km, "DELETE FROM km_positions WHERE fixtime >= %s AND fixtime < %s", *gone)
    newer = END - timedelta(days=pruner.BACKFILL_DAYS)
    old = beads(km, newer - timedelta(hours=1))
    run(km, "UPDATE km_pruned SET d_log2 = 0")

    _job_id, (_unit, _kept, frac, left) = walk(km)

    assert (frac, left) == (1.0, 1)
    assert beads(km, newer - timedelta(hours=1)) == old
    assert run(km, "SELECT count(*) FROM km_pruned WHERE d_log2 = 0")[0][0] > 0
    assert run(km, "SELECT count(*) FROM km_pruned WHERE d_log2 > 0")[0][0] > 0
    [(status, result)] = [
        pruner.run_backfill(km, _job_id, {}, pruner.load_tiers(km), NOW),
    ]
    assert (status, result["left"]) == ("done", 1)


def test_the_first_bead_on_the_rows_keeps_what_it_counts_of_rows_gone(km):
    archived(km)
    # cut between two beads: the later one counts a row that is gone and one that is left
    [bead] = run(
        km,
        "SELECT fixtime, id, skipped_points, skipped_idsum FROM km_pruned "
        "WHERE skipped_points >= 2 AND fixtime > %s ORDER BY fixtime LIMIT 1",
        MID,
    )
    run(km, "DELETE FROM km_positions WHERE fixtime < %s", bead[0] - timedelta(seconds=STEP_S))

    job(km)

    assert bead in beads(km)


def test_claims_that_do_not_add_up_fail_the_job_and_change_nothing(km, monkeypatch):
    archived(km)
    old = beads(km)
    forward = pruner.forward_credit
    monkeypatch.setattr(
        pruner,
        "forward_credit",
        lambda keys, bead_keys: ({k: (99, 0) for k in forward(keys, bead_keys)[0]}, 0),
    )

    with pytest.raises(RuntimeError, match="do not add up"):
        walk(km)

    assert beads(km) == old


@pytest.mark.parametrize("stop", ["cancel", "crash"])
def test_a_stopped_backfill_leaves_a_complete_archive(km, monkeypatch, stop):
    archived(km)
    run(km, "UPDATE km_pruned SET d_log2 = 0")
    swap = pruner._swap_piece

    def once(conn, *args):
        monkeypatch.setattr(pruner, "_swap_piece", dies)
        done = swap(conn, *args)
        if stop == "cancel":
            monkeypatch.setattr(pruner, "_swap_piece", swap)
            run(km, "UPDATE km_jobs SET status = 'cancel_requested' WHERE status = 'running'")
        return done

    def dies(conn, *args):
        # written and not committed, then gone
        monkeypatch.setattr(pruner, "_claims_hold", lambda *a: 1 / 0)
        return swap(conn, *args)

    monkeypatch.setattr(pruner, "_swap_piece", once)
    if stop == "crash":
        with pytest.raises(ZeroDivisionError):
            walk(km)
    else:
        assert walk(km)[1][2] is None

    assert holes(km, 1) == []
    newer = END - timedelta(days=pruner.BACKFILL_DAYS)
    levels = "SELECT min(d_log2), max(d_log2) FROM km_pruned WHERE fixtime "
    assert run(km, levels + "< %s", newer - timedelta(days=1)) == [(0, 0)]
    assert run(km, levels + "> %s", newer + timedelta(days=1))[0][0] > 0
