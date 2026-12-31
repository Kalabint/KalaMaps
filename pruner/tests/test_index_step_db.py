"""The start-up steps for km_pruned: an older database ends with the indexes a new one gets, the
old ones going without holding anybody up however long a reader holds the table, and with the
value notes column.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and KM_DB=kmi_...), which it
creates and drops."""

import os
import subprocess
import sys
import time

import psycopg2
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "pruner"))

if os.environ.get("KM_TEST_THROWAWAY_DB") != "1" or not os.environ.get("KM_DB", "").startswith(
    "kmi_"
):
    pytest.skip("needs a throwaway database", allow_module_level=True)

import pruner  # noqa: E402

GONE = {
    "km_pruned_d_idx": "(server_id, deviceid, d_log2, fixtime)",
    "km_pruned_t_idx": "(server_id, deviceid, t_log2, fixtime)",
    **{
        f"km_pruned_geom_d{n}": f"USING GIST (geom) WHERE d_log2 >= {n}"
        for n in (6, 7, 8, 9, 10, 11, 12, 13, 14, 15)
    },
    **{
        f"km_pruned_geom_d{n}_c": f"USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= {n}"
        for n in (6, 7, 8, 10, 12)
    },
}
D7_IDX = "(server_id, deviceid, d_log2, fixtime) WHERE d_log2 >= 7"
# The coarse tiers' indexes, which a new database has in place of theirs.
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


SETTING = "autovacuum_vacuum_insert_scale_factor"
ANALYZE = "autovacuum_analyze_scale_factor"
THRESHOLD = "autovacuum_analyze_threshold"
OPTIONS = [f"{SETTING}=0.02", f"{ANALYZE}=0.002", f"{THRESHOLD}=50000"]


def table(km):
    """km_pruned's options and whether it has been vacuumed."""
    return run(
        km,
        "SELECT reloptions, last_vacuum IS NOT NULL FROM pg_class "
        "JOIN pg_stat_user_tables ON relid = oid WHERE oid = 'km_pruned'::regclass",
    )[0]


def start(km):
    """A pruner start, waited for until its drop of old indexes is over."""
    drop = pruner.bootstrap(km)
    if drop:
        drop.join(30)
        assert not drop.is_alive()
    return drop


def held():
    """A reader with a transaction left open on km_pruned."""
    reader = pruner.connect()
    with reader.cursor() as cur:
        cur.execute("SELECT count(*) FROM km_pruned")
    return reader


def older(km):
    run(km, f"ALTER TABLE km_pruned RESET ({SETTING}, {ANALYZE}, {THRESHOLD})")
    run(km, f"DROP INDEX km_pruned_d7_i, {', '.join(TILE)}")
    for name, what in GONE.items():
        run(km, f"CREATE INDEX {name} ON km_pruned {what}")


def test_older_database_ends_like_a_new_one(km):
    new = indexes(km)
    assert {"km_pruned_d7_i", *TILE} <= new.keys() and not GONE.keys() & new.keys()
    assert table(km) == (OPTIONS, False)
    older(km)
    run(km, "CREATE INDEX owners_own ON km_pruned (deviceid)")
    start(km)
    assert indexes(km) == {**new, "owners_own": indexes(km)["owners_own"]}
    assert table(km) == (OPTIONS, True)
    # Set once: an owner's own value outlasts the next start.
    run(km, f"ALTER TABLE km_pruned SET ({SETTING} = 0.1, {ANALYZE} = 0.05)")
    assert start(km) is None
    assert sorted(table(km)[0]) == sorted(
        [f"{SETTING}=0.1", f"{ANALYZE}=0.05", f"{THRESHOLD}=50000"]
    )


@pytest.mark.parametrize("both", [False, True])
def test_the_btree_without_geom_gives_way(km, both):
    new = indexes(km)
    if not both:
        run(km, "DROP INDEX km_pruned_d7_i")
    run(km, f"CREATE INDEX km_pruned_d7_idx ON km_pruned {D7_IDX}")
    assert start(km)
    assert indexes(km) == new
    assert start(km) is None


def test_a_long_reader_holds_nobody_up(km):
    new = indexes(km)
    older(km)
    reader = held()
    drop = pruner.bootstrap(km)
    drop.join(2)
    assert drop.is_alive()
    other = pruner.connect()
    run(other, "SET lock_timeout = '1s'")
    run(other, "SELECT count(*) FROM km_pruned")
    run(
        other,
        "INSERT INTO km_pruned (id, deviceid, fixtime, geom, d_log2) "
        "VALUES (1, 1, '2001-01-01', ST_SetSRID(ST_MakePoint(0, 0), 4326), 9)",
    )
    # The steps while the old ones still stand: a build, even IF NOT EXISTS, would wait for
    # the drop's lock.
    second = pruner.connect()
    run(second, "SET statement_timeout = '5s'")
    with open(pruner.MIGRATIONS_FILE) as f:
        run(second, f.read())
    reader.rollback()
    drop.join(30)
    assert indexes(km) == new
    for c in (reader, other, second):
        c.close()


def test_an_interrupted_drop_is_finished_at_the_next_start(km):
    new = indexes(km)
    run(km, f"CREATE INDEX km_pruned_d7_idx ON km_pruned {D7_IDX}")
    reader = held()
    drop = pruner.bootstrap(km)
    drop.join(2)
    run(
        km,
        "SELECT pg_cancel_backend(pid) FROM pg_stat_activity "
        "WHERE datname = current_database() AND query LIKE 'DROP INDEX CONCURRENTLY%'",
    )
    drop.join(30)
    invalid = "SELECT indexrelid::regclass::text FROM pg_index WHERE NOT indisvalid"
    assert run(km, invalid) == [("km_pruned_d7_idx",)]
    reader.rollback()
    reader.close()
    assert start(km)
    assert indexes(km) == new


def test_a_killed_pruner_leaves_no_drop_waiting(km):
    run(km, f"CREATE INDEX km_pruned_d7_idx ON km_pruned {D7_IDX}")
    reader = held()
    code = "import pruner; pruner.bootstrap(pruner.connect()).join()"
    child = subprocess.Popen([sys.executable, "-c", code], cwd=os.path.join(ROOT, "pruner"))
    dropping = (
        "SELECT count(*) FROM pg_stat_activity "
        "WHERE datname = current_database() AND query LIKE 'DROP INDEX CONCURRENTLY%'"
    )

    def wait_for(count):
        end = time.monotonic() + 30
        while run(km, dropping) != [(count,)]:
            assert time.monotonic() < end
            time.sleep(0.2)

    wait_for(1)
    child.kill()
    child.wait()
    wait_for(0)
    reader.rollback()
    reader.close()


def test_the_notes_column_is_added_once(km):
    columns = (
        "SELECT attnum, attname, atttypid::regtype::text, attnotnull, atthasdef "
        "FROM pg_attribute WHERE attrelid = 'km_pruned'::regclass AND attnum > 0 "
        "AND NOT attisdropped ORDER BY attname"
    )
    new = [c[1:] for c in run(km, columns)]
    run(km, "ALTER TABLE km_pruned DROP COLUMN att_compressed")
    start(km)
    added = run(km, columns)
    assert [c[1:] for c in added] == new
    start(km)
    assert run(km, columns) == added
    # With the column there the steps ask for no lock that a reader is in the way of.
    reader = held()
    run(km, "SET lock_timeout = '1s'")
    with open(pruner.MIGRATIONS_FILE) as f:
        run(km, f.read())
    reader.close()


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
