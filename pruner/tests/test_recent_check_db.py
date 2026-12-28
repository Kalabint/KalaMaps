"""The recent window's check reads gap by gap only from the first day that changed since it was
last found sound. Whatever a check of the whole window repairs, it repairs too.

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

SID, DEV = "osmand", 1
FIRST = datetime(2024, 5, 1)
DAYS = 20  # longer than the recent window
STEP_S = 120
END = FIRST + timedelta(days=DAYS)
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


def run(km, sql, *args):
    with km.cursor() as cur:
        cur.execute(sql, args)
        got = cur.fetchall() if cur.description else None
    km.commit()
    return got


@pytest.fixture(scope="module")
def template():
    """An archive of DAYS days of driving with two silent days, found sound once. Each test works
    on a copy of its files, which keeps every row's xmin."""
    name = os.environ["KM_DB"]
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    _admin(f'CREATE DATABASE "{name}"')
    with open(os.path.join(ROOT, "kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts")) as f:
        schema = re.search(r"const SCHEMA_SQL = `(.*?)\n`;", f.read(), re.S)[1]
    km = loader.connect()
    run(km, "CREATE EXTENSION IF NOT EXISTS postgis")
    with km.cursor() as cur:
        cur.execute(schema)
    km.commit()
    loader.bootstrap(km)
    pruner.bootstrap(km)
    # ids ten apart, so late rows fit between
    run(
        km,
        "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed, is_spike) "
        "SELECT %s, n * 10 + 1, %s, %s + make_interval(secs => n * %s), "
        "8.0 + n * 0.00002, 47.0, 1, false "  # 1.5 m a fix: a bead claims several
        "FROM generate_series(0, %s) n WHERE (n * %s) / 86400 NOT IN (10, 11)",
        SID,
        DEV,
        FIRST,
        STEP_S,
        int((END - FIRST).total_seconds()) // STEP_S,
        STEP_S,
    )
    run(
        km,
        "INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime) VALUES (%s, %s, %s)",
        SID,
        DEV,
        END,
    )
    tiers = pruner.load_tiers(km)
    while pruner.process_device_incremental(km, SID, DEV, tiers, NOW)[1]:
        pass
    pruner._save_verify(km, SID, DEV, {"verify_pass_at": NOW})  # only the recent window is due
    # the first check archives what lies before the incremental run's start, the next finds it sound
    for later in (0, pruner.VERIFY_RECENT_S):
        assert pruner.verify_archive(km, SID, DEV, tiers, NOW + later)[1] is False
    assert pruner.load_state(km, SID, DEV)[1]["verify_seen"]
    km.close()
    yield name
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture
def km(template, monkeypatch):
    copy = template + "_copy"
    _admin(f'DROP DATABASE IF EXISTS "{copy}" WITH (FORCE)')
    _admin(f'CREATE DATABASE "{copy}" TEMPLATE "{template}"')
    monkeypatch.setattr(pruner, "KM_DB", copy)
    conn = pruner.connect()
    yield conn
    conn.close()
    _admin(f'DROP DATABASE IF EXISTS "{copy}" WITH (FORCE)')


def newest(km):
    [(t,)] = run(km, "SELECT max(fixtime) FROM km_pruned")
    return t.replace(tzinfo=timezone.utc).timestamp()


def repairs(monkeypatch, check):
    """What `check` sets out to repair, with nothing written."""
    calls = []
    with monkeypatch.context() as m:
        m.setattr(pruner, "_move_credit", lambda km, s, d, *a: calls.append(("move", *a)))
        m.setattr(
            pruner,
            "repair_gap",
            lambda km, s, d, tiers, start, end, dl: (
                calls.append(("repair", start, end)) or (0, True)
            ),
        )
        check()
    return calls


def both(km, monkeypatch):
    """(repairs of a check of the whole window, repairs of the recent check)."""
    window = pruner.VERIFY_WINDOW_DAYS * 86400
    top = newest(km)
    state = pruner.load_state(km, SID, DEV)[1]
    whole = repairs(
        monkeypatch,
        lambda: pruner._check_window(km, SID, DEV, [], top - window, window + 1, float("inf")),
    )
    recent = repairs(
        monkeypatch,
        lambda: pruner._check_recent(km, SID, DEV, [], state, top, float("inf")),
    )
    return whole, recent


def bead(km, day, n=0):
    """The n-th bead from the start of `day` (days from FIRST): (fixtime, id, claim)."""
    [row] = run(
        km,
        "SELECT fixtime, id, skipped_points FROM km_pruned WHERE fixtime >= %s "
        "ORDER BY fixtime, id OFFSET %s LIMIT 1",
        FIRST + timedelta(days=day),
        n,
    )
    return row


def wide_bead(km, day):
    """A bead from `day` on claiming at least two rows."""
    [row] = run(
        km,
        "SELECT fixtime, id, skipped_points FROM km_pruned WHERE fixtime >= %s "
        "AND skipped_points >= 2 ORDER BY fixtime, id LIMIT 1",
        FIRST + timedelta(days=day),
    )
    return row


def late(km, before, ident):
    """A clean row a second before the fix at `before`."""
    run(
        km,
        "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed, is_spike) "
        "VALUES (%s, %s, %s, %s, 8.5, 47.5, 20, false)",
        SID,
        ident,
        DEV,
        before - timedelta(seconds=1),
    )


def drop_row(km, ident):
    run(km, "DELETE FROM km_positions WHERE id = %s", ident)


def late_upload(km):
    late(km, bead(km, 15, 3)[0], 5)


def late_upload_first_gap(km):
    # before the window's start: the gap that closes on the first bead checked
    start = pruner._ts(newest(km) - pruner.VERIFY_WINDOW_DAYS * 86400)
    [(t,)] = run(km, "SELECT max(fixtime) FROM km_pruned WHERE fixtime < %s", start)
    late(km, t, 5)


def late_upload_in_the_silence(km):
    late(km, FIRST + timedelta(days=11), 5)


def hole(km):
    for t, ident, _ in [bead(km, 14, 1), bead(km, 14, 2)]:
        run(km, "DELETE FROM km_pruned WHERE (fixtime, id) = (%s, %s)", t, ident)


def rows_deleted(km):
    drop_row(km, wide_bead(km, 13)[1] - 10)


def same_count_other_ids(km):
    t, ident, _ = wide_bead(km, 13)
    drop_row(km, ident - 10)
    late(km, t, ident - 5)


def faults_that_cancel(km):
    # one row moved from a gap to another: the window's counts and id sums stay equal
    ident = wide_bead(km, 9)[1] - 10
    run(
        km,
        "UPDATE km_positions SET fixtime = %s WHERE id = %s",
        wide_bead(km, 16)[0] - timedelta(seconds=1),
        ident,
    )


def old_credit_in_the_wrong_gap(km):
    a, b = wide_bead(km, 13), None
    [b] = run(
        km,
        "SELECT fixtime, id, skipped_points FROM km_pruned WHERE (fixtime, id) > (%s, %s) "
        "ORDER BY fixtime, id LIMIT 1",
        a[0],
        a[1],
    )
    for (t, ident, _), delta in ((a, 1), (b, -1)):
        run(
            km,
            "UPDATE km_pruned SET skipped_points = skipped_points + %s, skipped_idsum = NULL "
            "WHERE (fixtime, id) = (%s, %s)",
            delta,
            t,
            ident,
        )


def verdict_changed(km):
    run(km, "UPDATE km_positions SET is_spike = true WHERE id = %s", wide_bead(km, 17)[1] - 10)


def drop_whole_gaps(km):
    """The rows of the gaps from one bead to another, as the loader's deletion leaves them."""
    between = (bead(km, 14)[0], bead(km, 15)[0])
    run(
        km,
        "CREATE TEMP TABLE gone AS SELECT * FROM km_positions WHERE fixtime >= %s AND fixtime <= %s",
        *between,
    )
    run(km, "DELETE FROM km_positions WHERE fixtime >= %s AND fixtime <= %s", *between)


def history_loaded_again(km):
    # dropped and found sound without it, then back with one row more
    drop_whole_gaps(km)
    state = pruner.load_state(km, SID, DEV)[1]
    pruner._check_recent(km, SID, DEV, [], state, newest(km), float("inf"))
    run(km, "INSERT INTO km_positions SELECT * FROM gone")
    late(km, bead(km, 14, 3)[0], 5)


FAULTS = [
    late_upload,
    late_upload_first_gap,
    late_upload_in_the_silence,
    hole,
    rows_deleted,
    same_count_other_ids,
    faults_that_cancel,
    old_credit_in_the_wrong_gap,
    verdict_changed,
    history_loaded_again,
]


@pytest.mark.parametrize("fault", FAULTS)
def test_the_recent_check_finds_what_a_whole_check_finds(km, monkeypatch, fault):
    fault(km)
    whole, recent = both(km, monkeypatch)
    assert whole and recent == whole


def test_an_unchanged_window_is_not_read_gap_by_gap(km, monkeypatch):
    monkeypatch.setattr(pruner, "archive_gaps", lambda *a, **k: pytest.fail("read again"))
    state = pruner.load_state(km, SID, DEV)[1]
    assert pruner._check_recent(km, SID, DEV, [], state, newest(km), float("inf")) == (0, True)


def test_whole_gaps_the_cache_dropped_are_sound(km, monkeypatch):
    drop_whole_gaps(km)
    state = pruner.load_state(km, SID, DEV)[1]
    assert both(km, monkeypatch) == ([], [])
    pruner._check_recent(km, SID, DEV, [], state, newest(km), float("inf"))
    assert pruner.load_state(km, SID, DEV)[1]["verify_seen"] != state["verify_seen"]


def test_a_repair_is_checked_again_until_sound(km):
    late_upload(km)
    before = pruner.load_state(km, SID, DEV)[1]["verify_seen"]
    tiers = pruner.load_tiers(km)
    pruner._check_recent(km, SID, DEV, tiers, {"verify_seen": before}, newest(km), float("inf"))
    assert pruner.load_state(km, SID, DEV)[1]["verify_seen"] == before  # not sound when marked
    pruner._check_recent(km, SID, DEV, tiers, {"verify_seen": before}, newest(km), float("inf"))
    after = pruner.load_state(km, SID, DEV)[1]["verify_seen"]
    assert after != before
    gaps = pruner.archive_gaps(km, SID, DEV, FIRST, END, bad_only=True)
    assert gaps == []
