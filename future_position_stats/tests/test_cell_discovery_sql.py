"""DB-backed tests for the hour rows the statistics ingest writes (km_device_hour_cells,
through km_h3_ingest_chunk and km_device_hours_add in cell_discovery.sql).

Pins the contract the Pulse "cells explored" tile and the fingerprint depend on:
  - one row per (server_id, deviceid, day, hod), cells deduplicated within
    the hour
  - a SECOND chunk MERGES into the same day/hour row (array union, fingerprint
    summed) rather than duplicating or dropping it
  - the cells a moving segment crosses count, a gap's do not
  - (0,0) null-island placeholders give no cell, but count in the fingerprint
  - the cursor walks forward in time: a bead older than the cursor is not taken in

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


def _insert_fix(cur, pos_id, ts, lon, lat, speed=20):
    cur.execute(
        """INSERT INTO km_pruned
             (server_id, id, deviceid, fixtime, geom, speed, d_log2)
           VALUES (%s, %s, %s, %s::timestamp,
                   ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, 12)""",
        (SERVER, pos_id, DEVICE, ts, lon, lat, speed),
    )


def _ingest(cur, chunk=50000):
    cur.execute(
        "SELECT groups_upserted, new_cursor, beads FROM km_h3_ingest_chunk(%s, %s, %s, 'light')",
        (SERVER, DEVICE, chunk),
    )
    return cur.fetchone()


def _row(cur, day, hod):
    cur.execute(
        "SELECT n_cells, cardinality(cells), n_points, sum_ids FROM km_device_hour_cells "
        "WHERE server_id=%s AND deviceid=%s AND day=%s AND hod=%s",
        (SERVER, DEVICE, day, hod),
    )
    return cur.fetchone()


@pytest.fixture(autouse=True)
def _clean(db):
    cur = db.cursor()
    cur.execute("DELETE FROM system_cursors WHERE server_id=%s", (SERVER,))
    cur.execute("DELETE FROM km_device_hour_cells WHERE server_id=%s", (SERVER,))
    cur.execute("DELETE FROM km_pruned WHERE server_id=%s", (SERVER,))


def test_one_row_per_device_day_hour_deduped(db):
    cur = db.cursor()
    # Three fixes in the same hour, far apart in time (no moving segment): two share a cell.
    _insert_fix(cur, BASE_ID + 1, "2026-09-20 10:00:00", 8.5, 47.4)
    _insert_fix(cur, BASE_ID + 2, "2026-09-20 10:10:00", 8.5, 47.4)  # same cell
    _insert_fix(cur, BASE_ID + 3, "2026-09-20 10:20:00", 8.6, 47.4)  # different cell
    _ingest(cur)
    n_cells, arr_len, n_points, sum_ids = _row(cur, "2026-09-20", 10)
    assert (n_cells, arr_len) == (2, 2)  # deduplicated, not 3
    assert n_points == 3
    assert sum_ids == 3 * BASE_ID + 6


def test_second_chunk_merges_into_the_same_day_hour_row(db):
    cur = db.cursor()
    _insert_fix(cur, BASE_ID + 10, "2026-09-21 08:00:00", 8.5, 47.4)
    _insert_fix(cur, BASE_ID + 11, "2026-09-21 08:30:00", 9.0, 48.0)
    _ingest(cur, chunk=1)
    _ingest(cur, chunk=1)
    cur.execute(
        "SELECT count(*) FROM km_device_hour_cells WHERE server_id=%s AND day='2026-09-21'",
        (SERVER,),
    )
    assert cur.fetchone()[0] == 1  # still one row
    n_cells, _, n_points, sum_ids = _row(cur, "2026-09-21", 8)
    assert (n_cells, n_points, sum_ids) == (2, 2, 2 * BASE_ID + 21)


def test_a_moving_segment_adds_the_cells_it_crosses_a_gap_does_not(db):
    cur = db.cursor()
    # 2 km east in 30 s (240 km/h, a move): the res-9 cells between the two beads count.
    _insert_fix(cur, BASE_ID + 40, "2026-09-24 07:00:00", 8.5, 47.4, speed=130)
    _insert_fix(cur, BASE_ID + 41, "2026-09-24 07:00:30", 8.5265, 47.4, speed=130)
    # The same 2 km in 60 s: a gap (more than 30 s), only the two beads' cells.
    _insert_fix(cur, BASE_ID + 42, "2026-09-24 09:00:00", 8.5, 47.5, speed=65)
    _insert_fix(cur, BASE_ID + 43, "2026-09-24 09:01:00", 8.5265, 47.5, speed=65)
    _ingest(cur)
    moved = _row(cur, "2026-09-24", 7)[0]
    gapped = _row(cur, "2026-09-24", 9)[0]
    assert gapped == 2
    assert moved > 3  # ~350 m cells along 2 km


def test_null_island_counts_in_the_fingerprint_but_gives_no_cell(db):
    cur = db.cursor()
    _insert_fix(cur, BASE_ID + 20, "2026-09-22 09:00:00", 0, 0, speed=0)
    _ingest(cur)
    n_cells, arr_len, n_points, _ = _row(cur, "2026-09-22", 9)
    assert (n_cells, arr_len, n_points) == (0, 0, 1)


def test_the_cursor_walks_forward_in_time(db):
    cur = db.cursor()
    _insert_fix(cur, BASE_ID + 30, "2026-09-23 12:00:00", 8.5, 47.4)
    _ingest(cur)
    # A later-loaded bead with a higher id but an OLDER time is behind the cursor: the
    # forward walk does not take it in (the fingerprint check finds it), and a call with
    # nothing ahead reports no beads.
    _insert_fix(cur, BASE_ID + 31, "2026-09-23 11:00:00", 8.6, 47.4)
    groups, cursor, beads = _ingest(cur)
    assert (groups, beads) == (0, 0)
    assert cursor == BASE_ID + 30
    assert _row(cur, "2026-09-23", 11) is None
