"""Tests for the tile read of flow_field: key ranges, the cached-ring skip, and the rows on the real table.

The range test is pure. The ring test runs H3FlowField._ensure against a recording cursor. The DB test reads
km_h3_agg read-only and compares the range query with the hour-index query it replaces; it skips when the
postgis is not reachable.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/ -q
"""

import os
import random
import sys
import time

import h3
import h3_utils
import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import flow_field as F  # noqa: E402
from test_stats_sql import _password  # noqa: E402

BERN = "881f8342cdfffff"  # res-8 tile of Bern station

# The tile query before the key-range read: hour index, all 24 hours listed, parent filter.
_HOUR_INDEX_SQL = F._SQL.replace(
    "WHERE {ranges}",
    "WHERE hour_of_day = ANY(%(hours)s)\n"
    "  AND h3_cell_to_parent(h3_index::h3index, 8) = ANY(%(tiles)s::h3index[])",
)


def test_child_range_spans_exactly_the_children():
    random.seed(4)
    cells = [
        h3.latlng_to_cell(random.uniform(45.8, 47.8), random.uniform(5.9, 10.5), 8)
        for _ in range(40)
    ]
    cells.append(h3.cell_to_center_child(h3.get_pentagons(0)[3], 8))  # a pentagon tile
    for t in cells:
        ch = [h3.str_to_int(c) for c in h3.cell_to_children(t, F.CELL_RES)]
        assert h3_utils.child_range(t, F.CELL_RES) == (min(ch), max(ch)), t


class _Cursor:
    def __init__(self):
        self.calls = []

    def execute(self, sql, params):
        self.calls.append((sql, params))

    def fetchall(self):
        return []


def test_cached_ring_tiles_are_not_queried():
    F._cache.clear()
    disk = h3.grid_disk(BERN, 1)
    cached = [t for t in disk if t != BERN][:4]
    for t in cached:
        F._cache[(t, 8)] = (time.monotonic() + 60, {})
    cur = _Cursor()
    field = F.H3FlowField(cur, 8)
    field._ensure(h3.cell_to_center_child(BERN, 12))
    assert len(cur.calls) == 1
    sql, params = cur.calls[0]
    assert sql.count("BETWEEN") == len(disk) - len(cached)
    assert field.tiles_loaded == len(disk) - len(cached)
    assert field.loaded == set(disk)
    F._cache.clear()


def _entry(n_rows, ttl=60):
    return (time.monotonic() + ttl, dict.fromkeys(range(n_rows)))


def test_cache_holds_no_more_rows_than_its_bound():
    c = F._Cache(10)
    for k in "abc":
        c[k] = _entry(3)  # 4 with the entry itself
    assert (c.get("a"), len(c), c.rows) == (None, 2, 8)
    c["b"] = _entry(1)  # put again: counted once, and the youngest
    assert c.rows == 6
    c["d"] = _entry(4)
    assert (c.get("c"), len(c), c.rows) == (None, 2, 7)
    c["huge"] = _entry(50)  # over the bound on its own: the request that loaded it still reads it
    assert (len(c), c.rows) == (1, 51)


def test_cache_bounds_empty_entries():
    c = F._Cache(10)
    for k in range(100):
        c[k] = _entry(0)
    assert (len(c), c.rows) == (10, 10)


def test_cache_drops_expired_entries():
    c = F._Cache(1000)
    c["a"] = _entry(3, ttl=-1)
    c["b"] = _entry(2)
    assert (c.get("a"), len(c), c.rows) == (None, 1, 3)
    c.clear()
    assert (len(c), c.rows) == (0, 0)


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
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def _rows(cur, sql, params):
    """The eight sums per (cell, bin); the tile query adds the bin's centre after them."""
    cur.execute(sql, params)
    return {(int(r[0]), int(r[1])): [float(x or 0) for x in r[2:10]] for r in cur.fetchall()}


def test_range_query_returns_the_hour_index_rows(db):
    cur = db.cursor()
    disk = h3.grid_disk(BERN, 1)
    hw = [7, 8, 9]
    sql, params = F._tile_sql(disk)
    params["hw"] = hw
    new = _rows(cur, sql, params)
    old = _rows(cur, _HOUR_INDEX_SQL, {"hw": hw, "hours": list(range(24)), "tiles": disk})
    if not old:
        pytest.skip("no km_h3_agg rows around Bern in this database")
    assert new.keys() == old.keys()
    # the order of a float sum differs between the plans
    for k, v in old.items():
        assert new[k] == pytest.approx(v, rel=1e-9, abs=1e-9), k
