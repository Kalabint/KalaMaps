"""Where pulse.ts cuts drives, run on invented rows.

The statements are read out of pulse.ts by node and given a VALUES list in place of
km_pruned, so nothing is written: any PostGIS will do (POSTGRES_HOST, POSTGRES_PORT), and
without one or without node the tests skip.
"""

import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

import psycopg2
import pytest

PULSE_TS = Path(__file__).parents[1] / "kalaMaps_webservice/src/lib/server/storage/pulse.ts"
T0 = datetime(2030, 3, 4, 8, 0)
M_PER_DEG = 111_195


# The statements and all they are made of, as plain JavaScript: this part of pulse.ts has no
# types but these.
STATEMENTS_JS = r"""
const [pulse, trips] = process.argv.slice(1).map((f) => require('fs').readFileSync(f, 'utf8'));
const part = pulse.slice(pulse.indexOf('const RESTART_S'), pulse.indexOf('export const FLEET_PARTS'));
// The speed bands are the page's, and their statement is not run here.
const bands = 'const SPEED_BANDS = [];';
// Of trips.ts only the rules' default values: the rest of it is typed and has imports.
const rule = (k) => trips.match(new RegExp(`\\t${k}: ([\\d *]+)`))[1];
const rules =
	`const TRIP_GAP_S = ${rule('tripGapS')}, MIN_TRIP_EXTENT_M = ${rule('minTripM')}, STOP_S = ${rule('stopS')};`;
const js = (bands + rules + part)
	.replace(/export interface [\s\S]*?\n}\n/g, '')
	.replace(/^export /gm, '')
	.replace(/^(\t\w+): string,$/gm, '$1,')
	.replace(/ as string\[\]/g, '');
const names = '{ PULSE_TRIPS_SQL, PULSE_SERIES_SQL, PULSE_FLEET_SQL }';
console.log(JSON.stringify(new Function(js + 'return ' + names)()));
"""


@pytest.fixture(scope="module")
def statements():
    if not shutil.which("node"):
        pytest.skip("node not found")
    trips_ts = PULSE_TS.parents[2] / "shared/trips.ts"
    cmd = ["node", "-e", STATEMENTS_JS, str(PULSE_TS), str(trips_ts)]
    return json.loads(subprocess.run(cmd, check=True, capture_output=True, text=True).stdout)


@pytest.fixture(scope="module")
def cur(statements):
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
    cursor = conn.cursor()
    yield lambda name, values, args, **kw: _run(cursor, statements[name], values, args, **kw)
    conn.close()


def _run(cursor, sql, rows, own, first="'UTC'"):
    """rows: (seconds, metres north, speed km/h, attributes text) of one device; own: the
    statement's own parameters from $7 on; first: its $1."""
    values = ",".join(
        cursor.mogrify(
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
    args = [first, "'s'", "'{1}'", "'2030-01-01'", "'2031-01-01'", "900", *own]
    sql = sql.replace("WITH base AS", table, 1)
    cursor.execute(re.sub(r"\$(\d+)", lambda m: args[int(m.group(1)) - 1], sql))
    return cursor.fetchall()


def drives(cur, rows):
    """[(start s, end s)] of the drives the statement lists."""
    t0 = (T0 - datetime(1970, 1, 1)).total_seconds()
    found = cur("PULSE_TRIPS_SQL", rows, ["200", "20", "300"])
    return [(round(r[1] / 1000 - t0), round(r[2] / 1000 - t0)) for r in found]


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


def lying(t, m, minutes, attrs=None):
    """A phone that goes on reporting from where it lies: a fix a minute, 25 m to either side."""
    return [(t + 60 * i, m + 25 * (-1) ** i, 1, attrs) for i in range(1, minutes + 1)]


def test_a_drive_ends_where_a_phone_lies_and_goes_on_reporting(cur):
    # it may take the first minute at the place to the drive
    assert drives(cur, leg(0, 0, None) + lying(90, 900, 60)) == [(0, 150)]
    # six minutes there and then a silence: it had arrived all the same
    assert drives(cur, leg(0, 0, None) + lying(90, 900, 8)) == [(0, 150)]


def test_a_drive_starts_where_the_phone_leaves(cur):
    rows = lying(0, 0, 60)
    assert drives(cur, rows + leg(3660, 0, None)) == [(3660, 3750)]


def test_a_quarter_of_an_hour_at_a_place_parts_two_drives_and_less_does_not(cur):
    rows = leg(0, 0, None) + lying(90, 900, 25)
    assert drives(cur, rows + leg(1680, 900, None)) == [(0, 150), (1680, 1770)]
    rows = leg(0, 0, None) + lying(90, 900, 10)
    assert drives(cur, rows + leg(750, 900, None)) == [(0, 840)]


def test_creeping_on_is_no_stay(cur):
    # 15 m a minute: a queue, or a slow walk with many halts
    rows = leg(0, 0, None) + [(90 + 60 * i, 900 + 15 * i, 1, None) for i in range(1, 60)]
    assert drives(cur, rows + leg(3690, 1800, None)) == [(0, 3780)]


def test_a_tracker_that_knows_its_ignition_is_left_to_it(cur):
    rows = leg(0, 0, ign(True)) + lying(90, 900, 60, ign(True))
    assert drives(cur, rows) == [(0, 3690)]
    # even where it says so late in the run
    rows = leg(0, 0, None) + lying(90, 900, 60) + leg(3700, 900, ign(True))
    assert drives(cur, rows) == [(0, 3790)]


def test_series_and_list_count_the_drives_metres(cur):
    # out before midnight, half an hour there over it, and back
    rows = leg(56_000, 0, None) + lying(56_090, 900, 30) + leg(57_910, 900, None)
    found = cur("PULSE_TRIPS_SQL", rows, ["200", "20", "300"])
    metres = sum(r[4] for r in found)
    assert 1800 <= metres <= 1900
    whole = "'{2030-01-01}'"
    for name, own, kw in (
        ("PULSE_SERIES_SQL", ["900", "200", whole, "300"], {}),
        ("PULSE_FLEET_SQL", ["200", "300"], {"first": whole}),
    ):
        assert sum(r[-1] or 0 for r in cur(name, rows, own, **kw)) == pytest.approx(metres)
