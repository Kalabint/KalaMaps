"""Where pulse.ts's PULSE_TRIPS_SQL cuts drives, run on invented rows.

The statement is read out of pulse.ts and given a VALUES list in place of km_pruned, so
nothing is written: any PostGIS will do (POSTGRES_HOST, POSTGRES_PORT), and without one
the tests skip.
"""

import os
import re
from datetime import datetime, timedelta
from pathlib import Path

import psycopg2
import pytest

PULSE_TS = Path(__file__).parents[1] / "kalaMaps_webservice/src/lib/server/storage/pulse.ts"
T0 = datetime(2030, 3, 4, 8, 0)
M_PER_DEG = 111_195


def _trips_sql():
    src = PULSE_TS.read_text()

    def const(name):
        m = re.search(rf"const {name} = `((?:\\.|[^`\\])*)`;", src, re.S)
        if m:
            return m.group(1).replace("\\`", "`")
        return re.search(rf"const {name} = (\d+);", src).group(1)

    sql = const("PULSE_TRIPS_SQL")
    while m := re.search(r"\$\{(\w+)\}", sql):
        sql = sql.replace(m.group(0), const(m.group(1)))
    return sql


@pytest.fixture(scope="module")
def cur():
    try:
        conn = psycopg2.connect(
            dbname=os.environ.get("POSTGRES_DB", "kalamaps_db"),
            user=os.environ.get("POSTGRES_USER", "kalamaps_user"),
            password=os.environ.get("POSTGRES_PASSWORD", "change_me_db_password"),
            host=os.environ.get("POSTGRES_HOST", "127.0.0.1"),
            port=int(os.environ.get("POSTGRES_PORT", "5446")),
            connect_timeout=3,
        )
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    conn.set_session(readonly=True, autocommit=True)
    yield conn.cursor()
    conn.close()


def drives(cur, rows):
    """rows: (seconds, metres north, speed km/h, attributes text) of one device.
    Returns [(start s, end s)] of the drives the statement lists."""
    values = ",".join(
        cur.mogrify(
            "('s', 1, %s::timestamp, ST_SetSRID(ST_MakePoint(8.0, %s), 4326),"
            " %s::float, 5::float, NULL::int, %s::text)",
            (T0 + timedelta(seconds=s), 47 + m / M_PER_DEG, kmh / 1.852, attrs),
        ).decode()
        for s, m, kmh, attrs in rows
    )
    table = (
        "WITH km_pruned(server_id, deviceid, fixtime, geom, speed, accuracy, t_log2, attributes)"
        f" AS (VALUES {values}), base AS"
    )
    args = {1: "'UTC'", 2: "'s'", 3: "'{1}'", 4: "'2030-01-01'", 5: "'2031-01-01'"}
    args |= {6: "900", 7: "200", 8: "20"}
    sql = _trips_sql().replace("WITH base AS", table, 1)
    sql = re.sub(r"\$(\d)(?!\d)", lambda m: args[int(m.group(1))], sql)
    cur.execute(sql)
    t0 = (T0 - datetime(1970, 1, 1)).total_seconds()
    return [(round(r[1] / 1000 - t0), round(r[2] / 1000 - t0)) for r in cur.fetchall()]


def ign(on):
    return '{"ignition": %s, "motion": true}' % ("true" if on else "false")


def leg(t, m, attrs, n=10):
    """n rows 10 s and 100 m apart."""
    return [(t + 10 * i, m + 100 * i, 36, attrs) for i in range(n)]


def test_ignition_off_for_a_minute_ends_the_drive(cur):
    rows = leg(0, 0, ign(True)) + [(100, 900, 0, ign(False)), (170, 900, 0, ign(False))]
    rows += leg(200, 900, ign(True))
    assert drives(cur, rows) == [(0, 90), (200, 290)]


def test_off_rows_are_neither_start_nor_end(cur):
    rows = [(0, 0, 0, ign(False))] + leg(30, 0, ign(True)) + [(400, 900, 0, ign(False))]
    assert drives(cur, rows) == [(30, 120)]


def test_a_restart_keeps_one_drive(cur):
    rows = leg(0, 0, ign(True)) + [(100, 900, 0, ign(False))] + leg(130, 900, ign(True))
    assert drives(cur, rows) == [(0, 220)]


def test_a_long_silence_on_the_spot_ends_the_drive_of_an_ignition_tracker(cur):
    rows = leg(0, 0, ign(True)) + leg(90 + 500, 905, ign(True))
    assert drives(cur, rows) == [(0, 90), (590, 680)]


def test_a_silence_that_covers_ground_is_a_tunnel(cur):
    rows = leg(0, 0, ign(True)) + leg(90 + 500, 5000, ign(True))
    assert drives(cur, rows) == [(0, 680)]


def test_without_ignition_only_the_trip_gap_cuts(cur):
    rows = leg(0, 0, '{"motion": true}') + leg(90 + 500, 905, None)
    assert drives(cur, rows) == [(0, 680)]
    rows = leg(0, 0, None) + leg(90 + 1000, 905, None)
    assert drives(cur, rows) == [(0, 90), (1090, 1180)]
