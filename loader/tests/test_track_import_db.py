"""An import through the real loader and pruner on real tables: beads stay right with rows
before, between and after a Traccar device's own, live rows that come later are still
resolved, coverage is not confused, and a file comes out again.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and KM_DB=kmi_...), which it
creates and drops. All coordinates are invented."""

import gzip
import json
import os
import re
import sys
import time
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

import track_import  # noqa: E402

import loader  # noqa: E402
import pruner  # noqa: E402

SID = "osmand"
DEV = 7
DAY = datetime(2024, 5, 1)


def _admin(sql):
    c = psycopg2.connect(
        host=loader.PGHOST,
        port=loader.PGPORT,
        user=loader.PGUSER,
        password=loader.PGPASS,
        dbname="kalamaps_db",
    )
    c.autocommit = True
    with c.cursor() as cur:
        cur.execute(sql)
    c.close()


def _file(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return f.read()


@pytest.fixture(scope="module")
def database():
    name = os.environ["KM_DB"]
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    _admin(f'CREATE DATABASE "{name}"')
    web = _file("kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts")
    schema = re.search(r"const SCHEMA_SQL = `(.*?)\n`;", web, re.S)[1]
    km = loader.connect()
    with km.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS postgis")
        cur.execute(schema)
    km.commit()
    loader.bootstrap(km)
    pruner.bootstrap(km)
    # what the statistics keep: enough to ask which hours changed
    ingest = _file("future_position_stats/ingestor_schema.sql")
    cells = _file("future_position_stats/cell_discovery.sql")
    with km.cursor() as cur:
        for sql, pattern in (
            (ingest, r"CREATE TABLE IF NOT EXISTS system_cursors .*?\n\);"),
            (cells, r"CREATE TABLE IF NOT EXISTS km_device_hour_cells .*?\n\);"),
            (cells, r"CREATE OR REPLACE FUNCTION km_device_hours_changed.*?\$fn\$;"),
        ):
            cur.execute(re.search(pattern, sql, re.S)[0])
    km.commit()
    km.close()
    yield
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def rows(km, sql, *args):
    with km.cursor() as cur:
        cur.execute(sql, args)
        got = cur.fetchall() if cur.description else None
    km.commit()
    return got


def at(day, second):
    return DAY + timedelta(days=day, hours=10, seconds=second)


def drive(day, seconds):
    """(time, lat, lon) of a drive along one meridian, about 11 m per second."""
    return [(at(day, s), 47 + day * 0.1 + s * 0.0001, 8.0) for s in seconds]


def traccar_rows(km, first_id, fixes):
    for i, (t, lat, lon) in enumerate(fixes):
        rows(
            km,
            "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed) "
            "VALUES (%s,%s,%s,%s,%s,%s,20)",
            SID,
            first_id + i,
            DEV,
            t,
            lon,
            lat,
        )


def gpx(fixes):
    body = "".join(
        f'<trkpt lat="{lat}" lon="{lon}"><time>{t.isoformat()}Z</time></trkpt>'
        for t, lat, lon in fixes
    )
    return f'<gpx version="1.1"><trk><trkseg>{body}</trkseg></trk></gpx>'.encode()


def store(km, data, device=DEV, status="stored"):
    [(file_id,)] = rows(
        km,
        "INSERT INTO km_file_import (server_id, deviceid, name, sha256, file, status) "
        "VALUES (%s,%s,'x.gpx',%s,%s,%s) RETURNING id",
        SID,
        device,
        str(hash(data)),
        psycopg2.Binary(gzip.compress(data)),
        status,
    )
    return file_id


def work(km, expect):
    file_id = track_import.claim(km)
    track_import.process(km, file_id)
    [(status, error, content)] = rows(
        km, "SELECT status, error, content FROM km_file_import WHERE id=%s", file_id
    )
    assert (status, error) == (expect, None)
    return content


def say(km, file_id, status):
    rows(km, "UPDATE km_file_import SET status=%s WHERE id=%s", status, file_id)


def pruner_jobs(km):
    jobs = rows(
        km,
        "UPDATE km_jobs SET status='done' WHERE kind='pruner.reprune' AND status='queued' "
        "RETURNING params",
    )
    for (params,) in jobs:
        status, result = pruner.run_reprune(
            km, 0, params, pruner.load_tiers(km), datetime.now(timezone.utc).timestamp()
        )
        assert status == "done", result
    return len(jobs)


def wrong_gaps(km):
    """Beads whose claim is not the clean rows between it and the one before."""
    gaps = pruner.archive_gaps(km, SID, DEV, DAY - timedelta(days=9), DAY + timedelta(days=99))
    assert gaps
    return [g for g in gaps if not (g[2] == g[3] and (g[4] is None or int(g[4]) == int(g[5])))]


def beads(km):
    return rows(
        km,
        "SELECT id, fixtime FROM km_pruned WHERE server_id=%s AND deviceid=%s ORDER BY fixtime,id",
        SID,
        DEV,
    )


@pytest.fixture
def km(database):
    km = loader.connect()
    for table in (
        "km_positions",
        "km_pruned",
        "km_devices",
        "km_loader_state",
        "km_pruner_state",
        "km_jobs",
        "system_cursors",
        "km_device_hour_cells",
    ):
        rows(km, f"TRUNCATE {table} CASCADE")
    # a Traccar device that drove on day 10, with a silence in the middle, loaded to the end
    own = drive(10, [*range(0, 300), *range(600, 900)])
    rows(
        km,
        "INSERT INTO km_devices (server_id, device_id, name, unique_id, last_fixtime) "
        "VALUES (%s,%s,'t','u',%s)",
        SID,
        DEV,
        own[-1][0].replace(tzinfo=timezone.utc),
    )
    traccar_rows(km, 1000, own)
    now = datetime.now(timezone.utc).timestamp()
    loader.despike_device(km, SID, DEV, now)
    rows(
        km,
        "UPDATE km_loader_state SET backfill_at=%s, earliest_fixtime=%s",
        own[-1][0],
        own[0][0],
    )
    # the later calls let the holdback of a stream that has ended pass
    for later in (0, 2000, 4000):
        pruner.process_device_incremental(km, SID, DEV, pruner.load_tiers(km), now + later)
    assert beads(km) and not wrong_gaps(km)
    yield km
    km.close()


def file_fixes():
    """A day before the device, the silence within its drive, seconds it has, a day after."""
    return [
        *drive(9, range(0, 120)),
        *drive(10, range(250, 650)),
        *drive(11, range(0, 120)),
    ]


def test_check_writes_nothing_and_counts(km):
    store(km, gpx(file_fixes()))
    before = rows(km, "SELECT count(*) FROM km_positions")
    found = work(km, "checked")
    assert rows(km, "SELECT count(*) FROM km_positions") == before
    # of day 10 the seconds 300..599 are new, less the two within one second of the device's
    assert (found["points"], found["added"], found["present"]) == (640, 538, 102)
    assert found["jumps"] == 0 and found["tracks"] == 1


def test_a_marked_fix_the_device_has_is_not_added_again(km):
    """A KalaMaps export holds the GPS errors too; a second copy of one would pass as clean."""
    t = at(10, 450)  # in the device's silence, far from any other fix
    traccar_rows(km, 5000, [(t, 47.9, 8.5)])
    rows(km, "UPDATE km_positions SET is_spike=true WHERE id=5000")
    same = store(km, gpx([(t, 47.9, 8.5)]))
    found = work(km, "checked")
    assert (found["present"], found["added"]) == (1, 0), same
    # another place at that time is not the marked fix: a good position is not lost
    store(km, gpx([(t, 47.0, 8.0)]))
    found = work(km, "checked")
    assert (found["present"], found["added"]) == (0, 1)


def test_import_and_take_out(km):
    own_rows = rows(
        km, "SELECT id, fixtime, is_spike FROM km_positions WHERE deviceid = 7 ORDER BY id"
    )
    own_beads = beads(km)
    # the statistics have taken in the archive as it is
    last = (0, at(20, 0))
    rows(
        km,
        "INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id, "
        "last_fixtime) VALUES ('h3',%s,%s,%s,%s)",
        SID,
        DEV,
        last[0],
        last[1],
    )
    rows(
        km,
        "INSERT INTO km_device_hour_cells (server_id, deviceid, day, hod, n_cells, cells, "
        "n_points, sum_ids) SELECT server_id, deviceid, fixtime::date, "
        "extract(hour FROM fixtime), 0, '{}', count(*), sum(id) FROM km_pruned GROUP BY 1,2,3,4",
    )
    changed = lambda: rows(km, "SELECT * FROM km_device_hours_changed(%s,%s,NULL)", SID, DEV)  # noqa: E731
    assert changed() == []

    # another device, with rows and beads at the same times and ids of its own
    for table in ("km_positions", "km_pruned"):
        rows(
            km,
            f"CREATE TEMP TABLE other AS SELECT * FROM {table};"
            f"UPDATE other SET deviceid = 8; INSERT INTO {table} SELECT * FROM other;"
            "DROP TABLE other",
        )
    other = lambda: [  # noqa: E731
        rows(km, f"SELECT t::text FROM {table} t WHERE deviceid = 8 ORDER BY 1")
        for table in ("km_positions", "km_pruned")
    ]
    untouched = other()
    assert all(untouched)

    file_id = store(km, gpx(file_fixes()))
    work(km, "checked")
    say(km, file_id, "go")
    assert work(km, "loaded")["added"] == 538
    assert rows(km, "SELECT count(*), max(id) < 0 FROM km_positions WHERE id < 0") == [(538, True)]
    assert rows(km, "SELECT count(*) FROM km_positions WHERE is_spike IS DISTINCT FROM false") == [
        (0,)
    ]
    # Traccar's newest fix stays what Traccar says it is
    assert rows(km, "SELECT last_fixtime AT TIME ZONE 'UTC' FROM km_devices") == [(at(10, 899),)]
    assert pruner_jobs(km) == 1
    assert not wrong_gaps(km)
    archived = beads(km)
    assert any(i < 0 and t < at(10, 0) for i, t in archived)
    assert any(i < 0 and at(10, 300) <= t < at(10, 600) for i, t in archived)
    assert any(i < 0 and t > at(11, 0) for i, t in archived)
    # the hours behind the statistics' cursor are marked: days 9, 10 and 11 from 1 May
    assert {h.day for (h,) in changed()} == {10, 11, 12}

    # Traccar's later ids are above the frontier as before and get resolved
    traccar_rows(km, 5000, drive(12, range(0, 600)))
    clean, spikes = loader.despike_device(km, SID, DEV, datetime.now(timezone.utc).timestamp())
    assert clean == 600 and spikes == 0
    assert rows(km, "SELECT count(*) FROM km_positions WHERE is_spike IS NULL") == [(0,)]
    rows(km, "DELETE FROM km_positions WHERE id >= 5000")
    rows(km, "UPDATE km_loader_state SET despiked_fixtime=%s", at(11, 119))

    say(km, file_id, "remove")
    assert work(km, "removed")["removed"] == 538
    assert (
        rows(km, "SELECT id, fixtime, is_spike FROM km_positions WHERE deviceid = 7 ORDER BY id")
        == own_rows
    )
    assert pruner_jobs(km) == 1
    assert [b for b in beads(km) if b[0] < 0] == []
    assert not wrong_gaps(km)
    assert set(beads(km)) >= {own_beads[0], own_beads[-1]}

    # the file is still there: the same again
    say(km, file_id, "go")
    assert work(km, "loaded")["added"] == 538
    assert pruner_jobs(km) == 1
    assert beads(km) == archived
    assert other() == untouched


def test_older_rows_do_not_confuse_the_cursor(km):
    floor = at(10, 0)
    before = loader._resolve_cursor(km, SID, DEV, floor, floor)
    file_id = store(km, gpx(drive(3, range(0, 120))), status="go")
    work(km, "loaded")
    assert file_id
    # Traccar's history starts where it did: nothing to fetch again
    assert loader._resolve_cursor(km, SID, DEV, floor, floor) == before
    # coverage widened to before the fetched block: it is still swept from there
    assert loader._resolve_cursor(km, SID, DEV, at(5, 0), at(5, 0)) == at(5, 0)


def test_a_window_or_a_reaped_span_is_refused(km):
    file_id = store(km, gpx(file_fixes()), status="go")
    rows(km, "UPDATE km_devices SET coverage_window='30 days'")
    track_import.process(km, track_import.claim(km))
    [(status, error)] = rows(km, "SELECT status, error FROM km_file_import WHERE id=%s", file_id)
    assert status == "failed" and "30 days" in error

    rows(km, "UPDATE km_devices SET coverage_window=NULL")
    say(km, file_id, "go")
    work(km, "loaded")
    pruner_jobs(km)
    rows(km, "DELETE FROM km_positions WHERE id > 0")  # only the archive holds the drive
    say(km, file_id, "remove")
    kept = beads(km)
    track_import.process(km, track_import.claim(km))
    [(status, error)] = rows(km, "SELECT status, error FROM km_file_import WHERE id=%s", file_id)
    assert status == "failed" and "archive" in error
    assert beads(km) == kept


def test_a_new_device_and_a_worker_that_ended(km):
    rows(
        km,
        "INSERT INTO km_devices (server_id, device_id, name, source) VALUES (%s,9,'n','import')",
        SID,
    )
    file_id = store(km, gpx(drive(2, range(0, 600))), device=9, status="go")
    assert track_import.claim(km) == file_id
    track_import.recover(km)  # the process ended while working on it
    content = work(km, "loaded")
    assert content["added"] == 600
    assert rows(km, "SELECT count(*) FROM km_positions WHERE deviceid=9 AND is_spike = false") == [
        (600,)
    ]
    assert rows(km, "SELECT last_fixtime AT TIME ZONE 'UTC' FROM km_devices WHERE device_id=9") == [
        (at(2, 599),)
    ]
    for _ in range(3):
        say(km, file_id, "loading")
        rows(km, "UPDATE km_file_import SET attempts = attempts + 1")
        track_import.recover(km)
    assert rows(km, "SELECT status FROM km_file_import") == [("failed",)]


def test_the_loop_runs_a_file_in_its_own_process(km):
    rows(
        km,
        "INSERT INTO km_devices (server_id, device_id, name, source) VALUES (%s,9,'n','import')",
        SID,
    )
    store(km, gpx(drive(2, range(0, 60))), device=9)
    status = []
    try:
        for _ in range(600):
            loader.import_tick(km)
            [(state,)] = rows(km, "SELECT status FROM km_file_import")
            status.append(state)
            if state in ("checked", "failed"):
                break
            time.sleep(0.05)
    finally:
        loader._shutdown_pool()
    assert status[-1] == "checked"


def import_beads(km, file_id):
    return rows(
        km,
        "SELECT id, fixtime FROM km_pruned WHERE deviceid=%s AND attributes LIKE %s "
        "ORDER BY fixtime",
        DEV,
        track_import.mark(file_id),
    )


def load(km, fixes):
    file_id = store(km, gpx(fixes), status="go")
    content = work(km, "loaded")
    pruner_jobs(km)
    return file_id, content


def test_a_reaped_import_is_kept_when_another_file_covers_its_time(km):
    a, _ = load(km, drive(9, range(0, 120)))
    kept = import_beads(km, a)
    assert kept
    # a history window: the loader drops A's input rows, which the archive holds
    now = datetime.now(timezone.utc).timestamp()
    rows(
        km,
        "UPDATE km_pruner_state SET state = coalesce(state, '{}'::jsonb) || %s::jsonb",
        json.dumps({"verified_to": now, "verified_since": now + 60}),
    )
    assert loader.reap_below(km, SID, DEV, at(10, -3600))[0] == 120
    assert import_beads(km, a) == kept

    # the window is gone again and B covers the same time
    b = store(km, gpx(drive(9, range(2, 60))), status="go")
    track_import.process(km, track_import.claim(km))
    rows(km, "UPDATE km_jobs SET status='done' WHERE status='queued' AND kind <> 'pruner.reprune'")
    for (params,) in rows(
        km,
        "UPDATE km_jobs SET status='done' WHERE kind='pruner.reprune' AND status='queued' "
        "RETURNING params",
    ):
        pruner.run_reprune(km, 0, params, pruner.load_tiers(km), now)
    assert import_beads(km, a) == kept
    tiers = pruner.load_tiers(km)
    span = [at(9, 0).replace(tzinfo=timezone.utc), at(9, 119).replace(tzinfo=timezone.utc)]
    assert pruner.reprune_span(km, SID, DEV, tiers, *(t.timestamp() for t in span), now) is None

    say(km, b, "remove")
    track_import.process(km, track_import.claim(km))
    [(status, error)] = rows(km, "SELECT status, error FROM km_file_import WHERE id=%s", b)
    assert status == "failed" and "archive" in error
    pruner_jobs(km)
    assert import_beads(km, a) == kept


def test_files_taken_out_before_the_re_prune_ran(km):
    own = beads(km)
    a, first = load(km, drive(9, range(0, 120, 4)))
    b, _ = load(km, drive(9, range(2, 120, 4)))
    say(km, a, "remove")
    work(km, "removed")
    # A's beads have no input rows until the re-prune runs: it can still go back in
    say(km, a, "go")
    assert work(km, "loaded")["added"] == first["added"]
    pruner_jobs(km)
    say(km, a, "remove")
    work(km, "removed")
    say(km, b, "remove")
    work(km, "removed")
    pruner_jobs(km)
    assert [i for i, _ in beads(km) if i < 0] == []
    assert set(beads(km)) >= {own[0], own[-1]}
    assert not wrong_gaps(km)


def test_a_load_that_died_halfway_starts_clean(km, monkeypatch):
    def added():
        return rows(
            km,
            "SELECT id, fixtime, speed, is_spike, attributes FROM km_positions "
            "WHERE id < 0 ORDER BY id",
        )

    def counts(content):
        return [content[k] for k in ("added", "present", "jumps")]

    monkeypatch.setattr(track_import, "BATCH", 100)
    file_id = store(km, gpx(file_fixes()), status="go")
    first, whole = work(km, "loaded"), added()
    pruner_jobs(km)
    archived = beads(km)
    say(km, file_id, "remove")
    work(km, "removed")
    pruner_jobs(km)

    insert = track_import._insert

    def dies(*args):
        insert(*args)
        raise KeyboardInterrupt  # not caught: the process ends with a batch written

    say(km, file_id, "go")
    monkeypatch.setattr(track_import, "_insert", dies)
    with pytest.raises(KeyboardInterrupt):
        track_import.process(km, track_import.claim(km))
    monkeypatch.setattr(track_import, "_insert", insert)
    assert 0 < len(added()) < len(whole)

    # the loader gave up and the user asks for a new check: the same figures, nothing touched
    part = added()
    say(km, file_id, "stored")
    assert counts(work(km, "checked")) == counts(first)
    assert added() == part

    say(km, file_id, "go")
    assert counts(work(km, "loaded")) == counts(first)
    assert added() == whole
    pruner_jobs(km)
    assert beads(km) == archived
    assert not wrong_gaps(km)


def test_a_file_imported_before_brings_its_values_the_second_time(km):
    ext = "<extensions><hr>140</hr></extensions>"
    data = gpx(drive(9, range(0, 120))).replace(b"</time>", b"</time>" + ext.encode())
    file_id = store(km, data, status="go")
    work(km, "loaded")
    pruner_jobs(km)
    mine = "SELECT attributes::json->>'heartRate' FROM {} WHERE deviceid=%s AND id < 0"
    # as an import that dropped them left the rows
    for table in ("km_positions", "km_pruned"):
        assert set(rows(km, mine.format(table), DEV)) == {("140",)}
        rows(km, f"""UPDATE {table} SET attributes = '{{"import":"f{file_id}"}}' WHERE id < 0""")
    say(km, file_id, "remove")
    work(km, "removed")
    pruner_jobs(km)
    say(km, file_id, "go")
    work(km, "loaded")
    pruner_jobs(km)
    for table in ("km_positions", "km_pruned"):
        assert set(rows(km, mine.format(table), DEV)) == {("140",)}
    assert not wrong_gaps(km)
