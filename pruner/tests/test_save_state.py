"""save_state merges into km_pruner_state.state; it does not replace it.

The archive check keeps its place and its result in the same record (_save_verify:
verify_*, verified_to, verified_since). A replace erased them with every batch of new
data, so every moving device restarted its whole check and the loader's reap, which
reads verified_to / verified_since, deleted nothing. last_fixtime still never goes back.

Runs against the scratch Postgres on a TEMP copy of km_pruner_state (it shadows the
real table for this connection only); skipped when no database is reachable.
"""

import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

SERVER, DEVICE = "__test__", -9001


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
def km():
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
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.km_pruner_state')")
        if cur.fetchone()[0] is None:
            conn.close()
            pytest.skip("km_pruner_state not bootstrapped")
        cur.execute("CREATE TEMP TABLE km_pruner_state (LIKE public.km_pruner_state INCLUDING ALL)")
    conn.commit()
    try:
        yield conn
    finally:
        conn.close()  # drops the temp table


def _state(km):
    with km.cursor() as cur:
        cur.execute(
            "SELECT state FROM km_pruner_state WHERE server_id = %s AND deviceid = %s",
            (SERVER, DEVICE),
        )
        return cur.fetchone()[0]


def test_new_data_keeps_the_archive_check_result(km):
    pruner.save_state(km, SERVER, DEVICE, 10, 100.0, {"last_run": 1})
    done = {"verify_at": None, "verify_pass_at": 7, "verified_to": 90.0, "verified_since": 80.0}
    pruner._save_verify(km, SERVER, DEVICE, done)
    pruner.save_state(km, SERVER, DEVICE, 11, 200.0, {"last_run": 2, "despiked_seen": 3})
    s = _state(km)
    assert {k: s[k] for k in done} == done
    assert (s["last_fixtime"], s["last_run"], s["despiked_seen"]) == (200.0, 2, 3)


def test_last_fixtime_never_goes_back(km):
    pruner.save_state(km, SERVER, DEVICE, 10, 200.0, {"last_run": 1})
    pruner.save_state(km, SERVER, DEVICE, 11, 150.0, {"last_run": 2})
    s = _state(km)
    assert (s["last_fixtime"], s["last_run"]) == (200.0, 2)
