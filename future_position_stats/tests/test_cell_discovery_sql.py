"""DB-backed tests for km_cell_discovery_chunk (cell_discovery.sql).

Pins the contract the Pulse "cells explored" tile depends on:
  - one row per (server_id, deviceid, day, hod), cells deduplicated within
    the hour
  - a SECOND chunk call over a later id range MERGES into the same day/hour
    row (array union, not overwrite) rather than duplicating or dropping it
  - the cursor advances to the max id actually read, and a chunk with no new
    rows returns groups_upserted=0 without moving the cursor
  - (0,0) null-island placeholders are excluded, matching pulse.ts's own gate

Follows tests/test_stats_sql.py's pattern: real SQL against postgis
inside a transaction that is always rolled back. A fake, very negative
device id keeps synthetic rows from colliding with real data.
"""

import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

SERVER = "__test__"
DEVICE = -9001
BASE_ID = 900_500_000_000  # id space disjoint from any real km_pruned row


def _password():
    if os.environ.get("POSTGRES_PASSWORD"):
        return os.environ["POSTGRES_PASSWORD"]
    env = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".env"
    )
    try:
        with open(env) as f:
            for line in f:
                if line.strip().startswith("POSTGRES_PASSWORD="):
                    return line.strip().split("=", 1)[1]
    except OSError:
        pass
    return "change_me_db_password"


@pytest.fixture()
def db():
    try:
        conn = psycopg2.connect(
            dbname=os.environ.get("POSTGRES_DB", "kalamaps_db"),
            user=os.environ.get("POSTGRES_USER", "kalamaps_user"),
            password=_password(),
            host=os.environ.get("POSTGRES_HOST", "127.0.0.1"),
            port=int(os.environ.get("POSTGRES_PORT", "5446")),
            connect_timeout=3,
        )
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    conn.autocommit = False
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def _insert_fix(cur, pos_id, day, hour, lon, lat):
    cur.execute(
        """INSERT INTO km_pruned
             (server_id, id, deviceid, fixtime, geom, speed, d_log2)
           VALUES (%s, %s, %s, %s::timestamp,
                   ST_SetSRID(ST_MakePoint(%s, %s), 4326), 20, 12)""",
        (SERVER, pos_id, DEVICE, f"{day} {hour:02d}:00:00", lon, lat),
    )


def test_one_row_per_device_day_hour_deduped(db):
    cur = db.cursor()
    # Two fixes in the SAME hour, one repeated lon/lat: the row must carry a
    # single hour bucket with the duplicate cell collapsed by DISTINCT.
    _insert_fix(cur, BASE_ID + 1, "2026-09-20", 10, 8.5, 47.4)
    _insert_fix(cur, BASE_ID + 2, "2026-09-20", 10, 8.5, 47.4)  # same cell
    _insert_fix(cur, BASE_ID + 3, "2026-09-20", 10, 8.6, 47.4)  # different cell

    cur.execute("SELECT * FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 50000))
    groups, new_cursor = cur.fetchone()
    assert groups == 1  # one (day, hod) group
    assert new_cursor == BASE_ID + 3

    cur.execute(
        "SELECT n_cells, array_length(cells, 1) FROM km_device_hour_cells "
        "WHERE server_id=%s AND deviceid=%s AND day='2026-09-20' AND hod=10",
        (SERVER, DEVICE),
    )
    n_cells, arr_len = cur.fetchone()
    assert n_cells == 2  # deduplicated, not 3
    assert arr_len == 2


def test_second_chunk_merges_into_the_same_day_hour_row(db):
    cur = db.cursor()
    _insert_fix(cur, BASE_ID + 10, "2026-09-21", 8, 8.5, 47.4)
    cur.execute("SELECT * FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 1))

    # A later fix in the SAME hour, ingested as its own chunk (simulating the
    # round-robin worker catching up in small steps): must UNION into the
    # existing row's cell array, not create a second row or overwrite it.
    _insert_fix(cur, BASE_ID + 11, "2026-09-21", 8, 9.0, 48.0)
    cur.execute("SELECT * FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 50000))

    cur.execute(
        "SELECT count(*), n_cells FROM km_device_hour_cells "
        "WHERE server_id=%s AND deviceid=%s AND day='2026-09-21' AND hod=8 "
        "GROUP BY n_cells",
        (SERVER, DEVICE),
    )
    row = cur.fetchone()
    assert row == (1, 2)  # still one row, now covering both cells


def test_null_island_is_excluded(db):
    cur = db.cursor()
    cur.execute(
        """INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, d_log2)
           VALUES (%s, %s, %s, '2026-09-22 09:00:00'::timestamp,
                   ST_SetSRID(ST_MakePoint(0, 0), 4326), 0, 12)""",
        (SERVER, BASE_ID + 20, DEVICE),
    )
    cur.execute(
        "SELECT groups_upserted FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 50000)
    )
    groups = cur.fetchone()[0]
    assert groups == 0  # the only fix was null-island; nothing to log


def test_cursor_does_not_move_when_nothing_new(db):
    cur = db.cursor()
    _insert_fix(cur, BASE_ID + 30, "2026-09-23", 12, 8.5, 47.4)
    cur.execute("SELECT * FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 50000))
    first_cursor = cur.fetchone()[1]

    # No new rows past the cursor: must report zero groups and an unchanged cursor.
    cur.execute("SELECT * FROM km_cell_discovery_chunk(%s, %s, %s)", (SERVER, DEVICE, 50000))
    groups, cursor = cur.fetchone()
    assert groups == 0
    assert cursor == first_cursor
