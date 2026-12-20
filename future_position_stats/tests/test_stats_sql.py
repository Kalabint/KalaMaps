"""DB-backed tests for the stats.py tier queries (sql_mode_a/b/c).

Regression net for the light-mode C column swap (2026-07-06): the tier-1/4
placeholder branches emitted (direction_bin, tier, ...) while the real branches
emit (tier, direction_bin, ...). UNION ALL is positional and takes names from
the FIRST branch, so the whole CTE came back name-swapped — "tier" carried
direction-bin values (KeyError: 0 in bp_query, HTTP 500, empty HUD fields).
A string assertion on the generated SQL would just re-encode the mistake, so
the execution tests run the SQL against postgis with synthetic rows
inside a rolled-back transaction. Negative h3 indexes cannot collide with real
cells. The tier/table routing checks below DO assert on the generated SQL text:
routing is which table each tier scans, which an executed query only shows
indirectly, and these run without a database.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/ -q
Execution tests skip (not fail) when postgis isn't reachable.
"""

import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from stats import (  # noqa: E402
    _ALL_SERVERS,
    _COLS_A,
    _COLS_B,
    _COLS_C,
    TIER_LABELS,
    _params_mode_a,
    _params_mode_b,
    _params_mode_c,
    derive_stats,
    sql_mode_a,
    sql_mode_b,
    sql_mode_c,
)

# a real res-12 cell in the open Pacific (the direction bins come from its geometry), far from
# any traffic
CELL = 0x8C70494AB02A9FF
HOUR = 14
TIME_BIN = 3 * 24 + HOUR  # Thursday 14:xx


# Tier/table routing (generated SQL text, no database needed). The tier split:
# week-hour tiers 1/4 scan the fine head km_h3_stats and fire in heavy only; every other
# tier (2/3/5/6) scans the device-blind km_h3_agg in BOTH modes. Counts per generated
# query: mode a has tier 1 x2 and tier 4 x2 on the fine head (each tier-4 branch wraps
# _nbr_rows), tiers 2/3/5/6 x cur/nxt on km_h3_agg; modes b/c have tier 1 and tier 4 on
# the fine head, tiers 2/3/5/6 once each on km_h3_agg.
def test_heavy_week_hour_tiers_scan_fine_head_others_scan_agg():
    # plus two mentions in the CTE that lists the servers (see _SERVERS_CTE)
    assert sql_mode_a("heavy").count("km_h3_stats") == 4 + 2
    assert sql_mode_a("heavy").count("km_h3_agg") == 8
    assert sql_mode_b("heavy").count("km_h3_stats") == 2 + 2
    assert sql_mode_b("heavy").count("km_h3_agg") == 4
    assert sql_mode_c("heavy").count("km_h3_stats") == 2 + 2
    assert sql_mode_c("heavy").count("km_h3_agg") == 4


def test_light_has_no_fine_head_and_week_hour_tiers_fire_nowhere():
    for fn in (sql_mode_a, sql_mode_b, sql_mode_c):
        light = fn("light")
        # tier 1/4 are refused: nothing touches the fine head or filters time_bin
        assert "km_h3_stats" not in light
        assert "time_bin" not in light
    # the hour-of-day fallback is intact: tiers 2/3/5/6 still read km_h3_agg
    assert sql_mode_a("light").count("km_h3_agg") == 8
    assert sql_mode_b("light").count("km_h3_agg") == 4
    assert sql_mode_c("light").count("km_h3_agg") == 4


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
    """Connection with an open transaction that is always rolled back."""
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


def _seed_light(cur, bins=(0, 3)):
    """km_h3_agg rows over the gates (T2=30/T3=25): tier 2 must win in light.
    direction_bin 0 is deliberate — pre-fix it surfaced as tier=0 (KeyError)."""
    for b in bins:
        cur.execute(
            """INSERT INTO km_h3_agg
                 (h3_index, hour_of_day, direction_bin, n, t, sum_speed, m2,
                  sum_cos, sum_sin, lowest_fixtime, highest_fixtime, t_digest_state)
               VALUES (%s, %s, %s, 100, 500.0, 10000.0, 50.0, 400.0, 100.0,
                       now(), now(),
                       (SELECT tdigest(v, 100) FROM unnest(ARRAY[15.0, 20.0, 25.0]) v))""",
            (CELL, HOUR, b),
        )


def test_mode_c_light_tier_and_direction_come_back_unswapped(db):
    cur = db.cursor()
    _seed_light(cur)
    cur.execute(sql_mode_c("light"), _params_mode_c(CELL, [CELL], TIME_BIN, HOUR))
    rows = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]

    assert rows, "expected per-direction rows for the seeded cell"
    # THE regression asserts: tier must be a tier, direction_bin a direction
    assert all(r["tier"] in TIER_LABELS for r in rows), rows
    assert {r["direction_bin"] for r in rows} == {0, 3}, rows
    # light cannot serve tier 1 (no time_bin); hour-of-day (2) is the best
    assert all(r["tier"] == 2 for r in rows), rows
    # derive_stats consumes the row end-to-end as bp_query does
    s = derive_stats(rows[0], TIER_LABELS[rows[0]["tier"]], bin_bearing=15.0)
    assert s["n"] == 100 and abs(s["mean_speed"] - 20.0) < 0.01
    assert s["p50"] is not None


def test_mode_c_heavy_tier_and_direction_come_back_unswapped(db):
    cur = db.cursor()
    for b in (0, 3):
        cur.execute(
            """INSERT INTO km_h3_stats
                 (server_id, h3_index, time_bin, direction_bin, device_id, n, t,
                  sum_speed, m2, sum_cos, sum_sin, lowest_fixtime, highest_fixtime,
                  highest_pos_id, t_digest_state)
               VALUES ('__test__', %s, %s, %s, 999, 100, 500.0, 10000.0, 50.0,
                       400.0, 100.0, now(), now(), 1,
                       (SELECT tdigest(v, 100) FROM unnest(ARRAY[15.0, 20.0, 25.0]) v))""",
            (CELL, TIME_BIN, b),
        )
    cur.execute(sql_mode_c("heavy"), _params_mode_c(CELL, [CELL], TIME_BIN, HOUR))
    rows = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]

    assert rows
    assert all(r["tier"] in TIER_LABELS for r in rows), rows
    assert {r["direction_bin"] for r in rows} == {0, 3}, rows
    # heavy has the 168-bin head: hour-of-week (tier 1, n=100 >= T1) wins
    assert all(r["tier"] == 1 for r in rows), rows


def test_mode_b_light_single_row_best_tier(db):
    cur = db.cursor()
    _seed_light(cur)
    cur.execute(sql_mode_b("light"), _params_mode_b(CELL, [CELL], TIME_BIN, HOUR))
    row = cur.fetchone()

    assert row is not None
    r = dict(zip(_COLS_B, row))
    assert r["tier"] == 2 and r["n"] == 200  # both direction bins folded
    s = derive_stats(r, TIER_LABELS[r["tier"]])
    assert abs(s["mean_speed"] - 20.0) < 0.01


def test_mode_b_heavy_serves_hour_of_day_from_agg(db):
    """Heavy reads tiers 2/3/5/6 from km_h3_agg too (2026-12 split): with only the
    aggregate seeded, heavy must still return tier 2. Before the split, heavy scanned
    km_h3_stats for tier 2 and this came back empty."""
    cur = db.cursor()
    _seed_light(cur)
    cur.execute(sql_mode_b("heavy"), _params_mode_b(CELL, [CELL], TIME_BIN, HOUR))
    row = cur.fetchone()

    assert row is not None, "expected heavy to serve tier 2 from km_h3_agg"
    r = dict(zip(_COLS_B, row))
    # no km_h3_stats rows here, so the fine head's tier 1 cannot fire; tier 2 wins
    assert r["tier"] == 2 and r["n"] == 200


def _seed_fine(cur, cell, servers, bins=(0, 3), n=100):
    """km_h3_stats rows for one cell, one device per server, with values that differ per row."""
    for i, server in enumerate(servers):
        for b in bins:
            cur.execute(
                """INSERT INTO km_h3_stats
                     (server_id, h3_index, time_bin, direction_bin, device_id, n, t,
                      sum_speed, m2, sum_cos, sum_sin, lowest_fixtime, highest_fixtime,
                      highest_pos_id, t_digest_state)
                   VALUES (%s, %s, %s, %s, 999, %s, 500.0, %s, 50.0, 400.0, 100.0, now(), now(), 1,
                           (SELECT tdigest(v, 100) FROM unnest(ARRAY[15.0, 20.0, 25.0]) v))""",
                (server, cell, TIME_BIN, b, n, 10000.0 + 1000 * i + 100 * b),
            )


def _queries():
    """(sql, params, columns) of every heavy mode, for CELL with M and N as its neighbours"""
    pair_next = (M, [CELL, N], 0, 3)
    return (
        (
            sql_mode_a("heavy"),
            _params_mode_a(CELL, [M, N], TIME_BIN, HOUR, 0, 3, *pair_next),
            _COLS_A,
        ),
        (sql_mode_b("heavy"), _params_mode_b(CELL, [M, N], TIME_BIN, HOUR), _COLS_B),
        (sql_mode_c("heavy"), _params_mode_c(CELL, [M, N], TIME_BIN, HOUR), _COLS_C),
    )


@pytest.mark.parametrize("own_n, tier", [(100, 1), (4, 4)])
def test_heavy_folds_every_server_like_a_read_without_the_server_condition(db, own_n, tier):
    """The server condition is there for the index only: the same rows must come back
    without it. own_n = 4 (24 in all) is under tier 1's gate, so the neighbours' tier 4 answers."""
    cur = db.cursor()
    servers = ("__a__", "__b__", "zz-last")
    _seed_fine(cur, CELL, servers, n=own_n)
    for cell in (M, N):
        _seed_fine(cur, cell, servers, bins=range(6))
    for sql, params, cols in _queries():
        assert _ALL_SERVERS in sql
        plain = sql.replace(f" AND x.{_ALL_SERVERS}", "").replace(f"{_ALL_SERVERS} AND ", "")
        assert _ALL_SERVERS not in plain
        cur.execute(sql, params)
        rows = cur.fetchall()
        cur.execute(plain, params)
        assert rows == cur.fetchall()
        assert tier in {dict(zip(cols, r))["tier"] for r in rows}, rows
    cur.execute(sql_mode_b("heavy"), _params_mode_b(CELL, [M, N], TIME_BIN, HOUR))
    row = dict(zip(_COLS_B, cur.fetchone()))
    # every server counted: 3 servers x 2 bins of CELL, or x 6 bins of two neighbours
    assert row["n"] == (3 * 2 * own_n if tier == 1 else 3 * 6 * 2 * 100)


def test_heavy_on_an_empty_fine_head_returns_no_rows(db):
    cur = db.cursor()
    cur.execute("DELETE FROM km_h3_stats")
    for sql, params, _cols in _queries():
        cur.execute(sql, params)
        assert cur.fetchall() == []


def test_heavy_reads_the_fine_head_through_the_index_from_its_first_column(db):
    """Regression net for 2026-12-20: without server_id the planner could only walk the
    whole index or table. Every node on km_h3_stats must be an index probe that starts with
    server_id, whatever the table's size."""
    cur = db.cursor()
    _seed_fine(cur, CELL, ("__a__", "__b__"))
    cur.execute("SET LOCAL enable_seqscan = off")

    def nodes(p):
        yield p
        for c in p.get("Plans", []):
            yield from nodes(c)

    for sql, params, _cols in _queries():
        cur.execute("EXPLAIN (FORMAT JSON) " + sql, params)
        reads = [
            p
            for p in nodes(cur.fetchone()[0][0]["Plan"])
            if p.get("Relation Name") == "km_h3_stats" and "Index Only" not in p["Node Type"]
        ]
        assert reads
        for p in reads:
            cond = p.get("Index Cond") or " ".join(
                c.get("Index Cond", "") for c in p.get("Plans", [])
            )
            assert "server_id = ANY" in cond, p


# two neighbouring cells on either side of a base-cell boundary, where H3's frame turns: the
# same direction has another bin id in each
M = 0x8C1F4D34D2E9BFF  # base cell 15
N = 0x8C11A69A6D259FF  # base cell 8


def test_mode_c_reads_a_neighbour_in_the_cells_own_bins(db):
    cur = db.cursor()
    # the direction from M towards N, as a bin of each cell
    cur.execute(
        "SELECT km_dir_bin(c::h3index, degrees(ST_Azimuth(km_geog(h3_cell_to_latlng(%s::bigint::h3index)),"
        " km_geog(h3_cell_to_latlng(%s::bigint::h3index))))) FROM unnest(%s::bigint[]) c",
        (M, N, [M, N]),
    )
    b_m, b_n = (r[0] for r in cur.fetchall())
    assert b_m != b_n, "expected the frame to turn across this boundary"
    cur.execute(
        """INSERT INTO km_h3_agg
             (h3_index, hour_of_day, direction_bin, n, t, sum_speed, m2,
              sum_cos, sum_sin, lowest_fixtime, highest_fixtime, t_digest_state)
           VALUES (%s, %s, %s, 40, 200.0, 4000.0, 20.0, 150.0, 50.0, now(), now(),
                   (SELECT tdigest(v, 100) FROM unnest(ARRAY[15.0, 20.0, 25.0]) v))""",
        (N, HOUR, b_n),
    )
    cur.execute(sql_mode_c("light"), _params_mode_c(M, [N], TIME_BIN, HOUR))
    rows = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]
    # only the neighbour has data: it comes back as a neighbour tier, under M's bin
    assert [(r["direction_bin"], r["tier"]) for r in rows] == [(b_m, 5)], rows
