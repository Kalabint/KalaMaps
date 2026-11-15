"""DB-backed tests for route-stats' accel and hour_fallback reads (read_cell_stats,
read_hour_first in bp_route_stats.py).

Executes the SQL against postgis with synthetic km_h3_agg rows inside a
rolled-back transaction, as test_stats_sql.py does. Negative h3 indexes cannot
collide with real cells.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/ -q
Skips (not fails) when postgis isn't reachable.
"""

import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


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


DSN = {
    "dbname": os.environ.get("POSTGRES_DB", "kalamaps_db"),
    "user": os.environ.get("POSTGRES_USER", "kalamaps_user"),
    "password": _password(),
    "host": os.environ.get("POSTGRES_HOST", "127.0.0.1"),
    "port": int(os.environ.get("POSTGRES_PORT", "5446")),
}

CELL = -777101  # fake h3 indexes: negative = guaranteed no real-cell collision
THIN = -777102
HOUR = 7


@pytest.fixture()
def db():
    """Connection with an open transaction that is always rolled back."""
    try:
        conn = psycopg2.connect(connect_timeout=3, **DSN)
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    # bp_route_stats imports db.py, whose pool connects at import: point it here.
    for k, v in (("POSTGRES_HOST", DSN["host"]), ("POSTGRES_PORT", str(DSN["port"]))):
        os.environ.setdefault(k, v)
    os.environ.setdefault("POSTGRES_PASSWORD", DSN["password"])
    conn.autocommit = False
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def _seed(cur, cell, hour, n, speeds, accels):
    cur.execute(
        """INSERT INTO km_h3_agg
             (h3_index, hour_of_day, direction_bin, n, t, sum_speed, m2,
              sum_cos, sum_sin, lowest_fixtime, highest_fixtime, t_digest_state, a_digest_state)
           VALUES (%s, %s, 0, %s, 100.0, %s, 0, 0, 0, now(), now(),
                   (SELECT tdigest(v, 100) FROM unnest(%s::float8[]) v),
                   (SELECT tdigest(v, 100) FROM unnest(%s::float8[]) v))""",
        (cell, hour, n, 100.0 * sum(speeds) / len(speeds), speeds, accels),
    )


def test_accel_adds_acdf_and_sum_speed_and_leaves_the_rest(db):
    from bp_route_stats import ACCEL_EDGES, read_cell_stats

    cur = db.cursor()
    _seed(cur, CELL, HOUR, 40, [40.0, 50.0, 60.0], [-2.0, -1.0, 0.0, 1.0, 2.0])
    key = f"{CELL}:0:3"

    plain = read_cell_stats(cur, [(CELL, 0, 3)])[key]
    assert set(plain) == {"n", "t", "cdf"}

    s = read_cell_stats(cur, [(CELL, 0, 3)], accel=True)[key]
    assert {k: s[k] for k in plain if k != "cdf"} == {k: plain[k] for k in plain if k != "cdf"}
    assert s["cdf"] == plain["cdf"]
    assert s["sum_speed"] / s["t"] == pytest.approx(50.0)
    acdf = s["acdf"]
    assert len(acdf) == len(ACCEL_EDGES)
    assert all(b >= a - 1e-9 for a, b in zip(acdf, acdf[1:]))
    at = dict(zip(ACCEL_EDGES, acdf))
    assert at[-8.0] == pytest.approx(0.0, abs=1e-6)
    assert at[0.0] == pytest.approx(0.5, abs=0.05)
    assert at[8.0] == pytest.approx(1.0, abs=1e-6)


def test_hour_first_uses_the_hour_only_where_the_cell_carries_it(db):
    from bp_route_stats import read_hour_first

    cur = db.cursor()
    # CELL: 40 in the hour (>= T2 = 30) plus other hours. THIN: 12 in the hour, under T2.
    _seed(cur, CELL, HOUR, 40, [80.0], [0.0])
    _seed(cur, CELL, HOUR + 1, 40, [20.0], [0.0])
    _seed(cur, THIN, HOUR, 12, [80.0], [0.0])
    _seed(cur, THIN, HOUR + 1, 40, [20.0], [0.0])

    out = read_hour_first(cur, [(CELL, 0, 3), (THIN, 0, 3)], HOUR, accel=True)
    c, t = out[f"{CELL}:0:3"], out[f"{THIN}:0:3"]
    assert c.get("hour") is True and c["n"] == 40
    assert c["sum_speed"] / c["t"] == pytest.approx(80.0)
    # THIN falls back to all hours: both rows, no hour flag.
    assert "hour" not in t and t["n"] == 52
    assert t["sum_speed"] / t["t"] == pytest.approx(50.0)
