"""km_pruned as a new database gets it: its indexes and vacuum settings, a second start that
asks for no exclusive lock, and tiles read from the index alone.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and KM_DB=kmi_...), which it
creates and drops."""

import os
import sys

import psycopg2
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "pruner"))

if os.environ.get("KM_TEST_THROWAWAY_DB") != "1" or not os.environ.get("KM_DB", "").startswith(
    "kmi_"
):
    pytest.skip("needs a throwaway database", allow_module_level=True)

import pruner  # noqa: E402

# The coarse tiers' indexes, which hold what a tile reads.
TILE = [f"km_pruned_geom_d{n}_i" for n in (6, 7, 8, 10, 12)]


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


def run(km, sql):
    with km.cursor() as cur:
        cur.execute(sql)
        got = cur.fetchall() if cur.description else None
    km.commit()
    return got


def indexes(km):
    return dict(run(km, "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'km_pruned'"))


@pytest.fixture
def km():
    name = os.environ["KM_DB"]
    _admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    _admin(f'CREATE DATABASE "{name}"')
    c = pruner.connect()
    pruner.bootstrap(c)
    yield c
    c.close()
    _admin(f'DROP DATABASE "{name}" WITH (FORCE)')


OPTIONS = [
    "autovacuum_vacuum_insert_scale_factor=0.02",
    "autovacuum_analyze_scale_factor=0.002",
    "autovacuum_analyze_threshold=50000",
]


def options(km):
    return run(km, "SELECT reloptions FROM pg_class WHERE oid = 'km_pruned'::regclass")[0][0]


def test_a_new_database_has_the_indexes_and_vacuum_settings(km):
    assert {"km_pruned_d7_i", "km_pruned_fix_idx", *TILE} <= indexes(km).keys()
    assert options(km) == OPTIONS


def test_a_second_start_asks_for_no_exclusive_lock(km):
    new = indexes(km)
    # A reader with a transaction left open: an exclusive lock would wait for it.
    reader = pruner.connect()
    with reader.cursor() as cur:
        cur.execute("SELECT count(*) FROM km_pruned")
    run(km, "SET lock_timeout = '1s'")
    with open(pruner.SCHEMA_FILE) as f:
        run(km, f.read())
    reader.close()
    assert indexes(km) == new
    assert options(km) == OPTIONS


def test_a_tile_reads_no_table_page(km):
    run(
        km,
        "INSERT INTO km_pruned (id, deviceid, fixtime, geom, speed, course, altitude, d_log2) "
        "SELECT i, 1, timestamp '2001-01-01' + i * interval '1 s', "
        "ST_SetSRID(ST_MakePoint(i % 100 * 0.001, i / 100 * 0.001), 4326), 1, 2, 3, 6 + i % 10 "
        "FROM generate_series(1, 5000) i",
    )
    km.autocommit = True
    run(km, "VACUUM ANALYZE km_pruned")
    # A table this small is cheapest by a btree: without the others the tile indexes are left.
    run(km, "ALTER TABLE km_pruned DROP CONSTRAINT km_pruned_pkey")
    run(km, f"DROP INDEX {', '.join(indexes(km).keys() - set(TILE))}")
    run(km, "SET enable_seqscan = off; SET enable_bitmapscan = off")
    for tier in (12, 10, 9, 8, 7, 6):
        plan = run(
            km,
            "EXPLAIN SELECT server_id, deviceid, id, geom, fixtime, speed, course, altitude "
            "FROM km_pruned WHERE (server_id, deviceid) IN (SELECT 'traccar', 1::bigint) "
            "AND fixtime BETWEEN '2000-01-01' AND '2030-01-01' "
            f"AND d_log2 >= {tier} AND ST_Intersects(geom, ST_MakeEnvelope(0, 0, 1, 1, 4326))",
        )
        assert "Index Only Scan using km_pruned_geom_d" in "".join(r[0] for r in plan), tier
