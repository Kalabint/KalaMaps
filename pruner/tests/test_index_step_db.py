"""The start-up step for km_pruned's indexes: an older database ends with the indexes a new one
gets, also while a reader holds the table past the schema's lock timeout.

Runs only against a throwaway database (KM_TEST_THROWAWAY_DB=1 and KM_DB=kmi_...), which it
creates and drops."""

import os
import sys
import threading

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
        f"km_pruned_geom_d{n}": f"USING GIST (geom) WHERE d_log2 >= {n}" for n in (7, 8, 10, 12, 13)
    },
}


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


def older(km):
    run(km, "DROP INDEX km_pruned_d7_idx")
    for name, what in GONE.items():
        run(km, f"CREATE INDEX {name} ON km_pruned {what}")


def test_older_database_ends_like_a_new_one(km):
    new = indexes(km)
    assert "km_pruned_d7_idx" in new and not GONE.keys() & new.keys()
    older(km)
    run(km, "CREATE INDEX owners_own ON km_pruned (deviceid)")
    pruner.bootstrap(km)
    assert indexes(km) == {**new, "owners_own": indexes(km)["owners_own"]}


def test_a_long_reader_is_waited_out(km, monkeypatch):
    new = indexes(km)
    older(km)
    monkeypatch.setattr(pruner, "SCHEMA_LOCK_TIMEOUT", "1s")
    reader = pruner.connect()
    with reader.cursor() as cur:
        cur.execute("SELECT count(*) FROM km_pruned")  # the transaction keeps its lock
    release = threading.Timer(4, reader.rollback)
    release.start()
    # A start that fails as a whole would build km_pruned_d7_idx again on every try.
    retries = []
    monkeypatch.setattr(pruner.log, "warning", lambda msg, *a: retries.append(msg))
    pruner.bootstrap(km)
    release.join()
    reader.close()
    assert indexes(km) == new
    assert retries == []
