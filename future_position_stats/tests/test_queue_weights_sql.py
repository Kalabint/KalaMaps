"""DB-backed tests for the cell queue's weights (km_h3_todo.w, km_h3_cell_weight,
km_h3_todo_episode), for the claim's guard on the res-6 region (km_h3_region_take) and for
the order a rules change's remake works its regions in (km_h3_todo.ord, km_h3_region_ord).

A step's cost follows the data stored under the cells, not the number of entries it carries
(the measured cost spans 659x, and the correlation with entries per step is 0.36), so the
queue carries a weight per entry and one round of work is measured against it:
  - km_h3_cell_weight(cell9, hod) is 1 + the points stored under the cell, by index lookups;
  - every enqueue sets w through it and adds what it actually inserted to the episode;
  - the step that finds the queue empty ends the episode;
  - a claim holds the region's lock before it takes an entry, so two workers never take part
    of one res-6 region and re-read its surroundings twice;
  - a claim walks the queue in claim order and tries the guards as entries come up, taking at
    most one region lock per step, so other workers keep claiming while a step runs.

A change of the rules counts as a rebuild, so half of one lies evenly over the map:
  - the two rolling enqueues give every entry of a region the same number, drawn from the
    episode's seed, and different regions draw different ones;
  - every other enqueue leaves it NULL;
  - a claim takes the NULL ones first (live-ish work must not wait behind a whole remake) and
    then the remake's regions lowest first, still a whole region at a time.

Runs against a throwaway database: the schema fixture builds every table and function from
the repository's own SQL files, the ones ingestor.py applies, after the two stub tables the
schema's LANGUAGE sql functions read at CREATE time. As in tests/test_stats_sql.py the work
of a test is rolled back; the claim test commits, because two connections have to see the
same queue, and removes what it seeded.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/ -q
Skips (not fails) when no postgis is reachable.
"""

import os
import sys

import psycopg2
import pytest

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE)

import ingestor  # noqa: E402

SERVER = "__test__"
DEVICE = -9003  # a fake, very negative id: no real row can collide with it

# three res-12 cells well away from any traffic (as in test_stats_sql.py), one per subject:
# the weight of a cell, the enqueues, and the claim's guard on a region. The order tests below
# take their res-6 regions around two of them, so each stays independent of the others.
WEIGHT_CELL = 0x8C70494AB02A9FF
ENQUEUE_CELL = 0x8C1F4D34D2E9BFF
CLAIM_CELL = 0x8C11A69A6D259FF

# The tables the schema's LANGUAGE sql functions read and the schema does not create. On a
# throwaway database they must exist before those functions are created (Postgres checks a SQL
# function's body at CREATE time); they stay empty here. km_pruned carries the columns the order
# test writes a bead with (d_log2 is NOT NULL in the pruner's own archive), so the same insert
# works on a database that already has it and on one made here.
STUB_TABLES = """
CREATE TABLE IF NOT EXISTS km_pruned (
    server_id text, id bigint, deviceid bigint, fixtime timestamp, geom geometry, speed float8,
    d_log2 smallint, t_log2 smallint, skipped_points integer);
CREATE TABLE IF NOT EXISTS km_devices (
    server_id text, device_id bigint, h3_enabled boolean NOT NULL DEFAULT false,
    disabled boolean NOT NULL DEFAULT false);
"""


def _password():
    if os.environ.get("POSTGRES_PASSWORD"):
        return os.environ["POSTGRES_PASSWORD"]
    try:
        with open(os.path.join(os.path.dirname(BASE), ".env")) as f:
            for line in f:
                if line.strip().startswith("POSTGRES_PASSWORD="):
                    return line.strip().split("=", 1)[1]
    except OSError:
        pass
    return "change_me_db_password"


def _connect():
    return psycopg2.connect(
        dbname=os.environ.get("POSTGRES_DB", "kalamaps_db"),
        user=os.environ.get("POSTGRES_USER", "kalamaps_user"),
        password=_password(),
        host=os.environ.get("POSTGRES_HOST", "127.0.0.1"),
        port=int(os.environ.get("POSTGRES_PORT", "5446")),
        connect_timeout=3,
    )


@pytest.fixture(scope="session")
def schema():
    """The schema the tests need, from the repository's SQL files in the order ingestor.py
    applies them. Idempotent and committed: the tests read it."""
    # It commits the ingestor schema and the claim test empties km_h3_todo: never on a running
    # database (the default port is a running stack's), only where the caller says it is a
    # throwaway one.
    if os.environ.get("KM_TEST_THROWAWAY_DB") != "1":
        pytest.skip(
            "commits schema and clears the queue: set KM_TEST_THROWAWAY_DB=1 on a throwaway database"
        )
    try:
        conn = _connect()
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    conn.autocommit = False
    cur = conn.cursor()
    cur.execute(STUB_TABLES)
    for name in ingestor._SQL_FILES:
        with open(os.path.join(BASE, name)) as f:
            cur.execute(f.read())
    conn.commit()
    conn.close()


def _conn(schema):
    """A connection with an open transaction that is always rolled back."""
    try:
        conn = _connect()
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    conn.autocommit = False
    return conn


@pytest.fixture()
def db(schema):
    conn = _conn(schema)
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


@pytest.fixture()
def second(schema):
    """A second connection: the claim runs in two at once."""
    conn = _conn(schema)
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


# ── helpers ──────────────────────────────────────────────────────────────────


def _scalar(cur, sql, params=()):
    cur.execute(sql, params)
    return cur.fetchone()[0]


def _rows(cur, sql, params=()):
    cur.execute(sql, params)
    return [r[0] for r in cur.fetchall()]


def _child(cur, cell, res):
    """One child of the cell at res (the library returns them in the same order every time)."""
    return _scalar(
        cur, "SELECT x::bigint FROM h3_cell_to_children(%s::h3index, %s) x LIMIT 1", (cell, res)
    )


def _children(cur, cell, res, n):
    """The first n children of the cell at res, in id order."""
    return _rows(
        cur,
        "SELECT x::bigint FROM (SELECT x::bigint FROM h3_cell_to_children(%s::h3index, %s) x"
        " ORDER BY 1 LIMIT %s) s",
        (cell, res, n),
    )


def _agg_row(cur, cell, hod, n):
    cur.execute(
        "INSERT INTO km_h3_agg (h3_index, hour_of_day, direction_bin, n, t, sum_speed, m2,"
        " sum_cos, sum_sin, lowest_fixtime, highest_fixtime)"
        " VALUES (%s, %s, 0, %s, 10.0, 200.0, 4.0, 8.0, 3.0, now(), now())",
        (cell, hod, n),
    )


def _rollup_row(cur, cell, n):
    cur.execute(
        "INSERT INTO km_h3_agg_all (resolution, cell, n, t, sum_speed, m2)"
        " VALUES (10, %s, %s, 10.0, 200.0, 4.0)",
        (cell, n),
    )


def _regions(cur, cell, n):
    """n res-6 regions other than the one the cell lies in, in id order. The cell is any
    resolution: the regions are those around its res-6 parent, whose children at res 9 the
    callers below take (h3_cell_to_children refuses a child resolution no higher than the
    cell's own)."""
    return _rows(
        cur,
        "SELECT r FROM (SELECT DISTINCT x::bigint r"
        " FROM h3_grid_disk(h3_cell_to_parent(%s::h3index, 6), 2) x"
        " WHERE x <> h3_cell_to_parent(%s::h3index, 6) ORDER BY 1 LIMIT %s) s",
        (cell, cell, n),
    )


def _queue(cur, cells, hod=-1, w=1, order=None):
    """Queue entries for these cells; order is the number a remake's regions drew (None: none)."""
    cur.executemany(
        "INSERT INTO km_h3_todo (cell9, hod, w, ord) VALUES (%s, %s, %s, %s)",
        [(c, hod, w, order) for c in cells],
    )


def _ords(cur, cells):
    """The numbers these entries carry, one per cell in the order given."""
    cur.execute(
        "SELECT ord FROM km_h3_todo WHERE cell9 = ANY(%s::bigint[]) AND hod = -1 ORDER BY cell9",
        (cells,),
    )
    return [r[0] for r in cur.fetchall()]


def _one_ord(cur, cells, what):
    """The number every entry of one res-6 region carries (they must all carry the same)."""
    got = set(_ords(cur, cells))
    assert len(got) == 1, f"{what}: the entries of one region carry {sorted(got, key=str)}"
    return next(iter(got))


def _without_a_number(cur, what):
    """Nothing in the queue carries the remake's number: this enqueue left it out."""
    assert _scalar(cur, "SELECT count(*) FROM km_h3_todo WHERE ord IS NOT NULL") == 0, (
        f"{what} put a number on an entry"
    )


def _hour_row(cur, cells, day="2026-01-01", hod=8):
    """The device's hour rows: the cells it was in that hour. Set, not added: a call above may
    have made the rows again (km_device_hours_set drops what it finds no beads for) and the
    hour below takes the same one, so the same hour is set rather than inserted twice."""
    cur.execute(
        "INSERT INTO km_device_hour_cells (server_id, deviceid, day, hod, n_cells, cells)"
        " VALUES (%s, %s, %s, %s, %s, %s::bigint[])"
        " ON CONFLICT (server_id, deviceid, day, hod)"
        " DO UPDATE SET n_cells = EXCLUDED.n_cells, cells = EXCLUDED.cells",
        (SERVER, DEVICE, day, hod, len(cells), cells),
    )


def _clear_queue(cur):
    cur.execute("DELETE FROM km_h3_todo")
    cur.execute("DELETE FROM km_h3_todo_episode")


def _queue_state(cur):
    """(entries, the sum of their weights, entries whose weight is not their cell's)."""
    cur.execute(
        "SELECT count(*), coalesce(sum(w), 0)::bigint,"
        " coalesce(sum((w <> km_h3_cell_weight(cell9, hod))::int), 0) FROM km_h3_todo"
    )
    return cur.fetchone()


# ── the weight of a cell ─────────────────────────────────────────────────────


def test_cell_weight_is_one_plus_the_data_under_the_cell(db):
    cur = db.cursor()
    cell = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 9)::bigint", (WEIGHT_CELL,))
    kids12 = _children(cur, cell, 12, 2)
    rollup = _child(cur, cell, 10)
    sibling = _children(
        cur, _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 6)::bigint", (cell,)), 9, 2
    )[1]

    # 11 points under the cell: two res-12 children for one hour, and the same 11 in the
    # res-10 rollup of one of its children
    _agg_row(cur, kids12[0], 8, 5)
    _agg_row(cur, kids12[1], 8, 6)
    _rollup_row(cur, rollup, 11)

    assert _scalar(cur, "SELECT km_h3_cell_weight(%s, %s)", (cell, -1)) == 12
    assert _scalar(cur, "SELECT km_h3_cell_weight(%s, %s)", (cell, 8)) == 12
    # nothing stored under it: the entry alone, for an hour and for every hour alike
    assert _scalar(cur, "SELECT km_h3_cell_weight(%s, %s)", (cell, 9)) == 1
    assert _scalar(cur, "SELECT km_h3_cell_weight(%s, %s)", (sibling, -1)) == 1
    # the cells a rules change queues, grouped over km_h3_agg: the weight the cell carries for
    # every hour of the day, summed once per cell rather than worked out per res-12 row
    assert _scalar(cur, "SELECT w FROM km_h3_cells9_weighted() WHERE cell9 = %s", (cell,)) == 12


# ── the enqueues ─────────────────────────────────────────────────────────────


def _assert_queued(cur, what):
    """Every entry carries the weight of its cell, and the episode holds what was inserted."""
    n, total, wrong = _queue_state(cur)
    assert wrong == 0, f"{what}: an entry's weight is not its cell's"
    assert total == _scalar(cur, "SELECT w_total FROM km_h3_todo_episode"), what
    return n, total


def test_every_enqueue_sets_the_weight_and_adds_it_to_the_episode(db):
    cur = db.cursor()
    cell = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 9)::bigint", (ENQUEUE_CELL,))
    kids12 = _children(cur, cell, 12, 2)
    _agg_row(cur, kids12[0], 8, 5)
    _agg_row(cur, kids12[1], 8, 6)
    _rollup_row(cur, _child(cur, cell, 10), 11)
    hour = [cell]  # the device's hour row: the res-9 cell it was in

    # km_h3_queue_changed: the cells of one changed hour, for that hour of the day, with the
    # neighbours a res-12 cell's parent can lie next to
    _clear_queue(cur)
    _hour_row(cur, hour)
    queued = _scalar(
        cur,
        "SELECT km_h3_queue_changed(%s, %s, %s::timestamp[], %s)",
        (SERVER, DEVICE, ["2026-01-01 08:00"], False),
    )
    assert queued > 1
    assert _assert_queued(cur, "km_h3_queue_changed")[0] == queued
    assert _scalar(cur, "SELECT min(hod) FROM km_h3_todo") == 8
    # the same hour again: the entries are already queued, their rows are kept and nothing goes
    # to the episode (the call above made the device's hour rows again, from nothing)
    _hour_row(cur, hour)
    before = _scalar(cur, "SELECT w_total FROM km_h3_todo_episode")
    assert (
        _scalar(
            cur,
            "SELECT km_h3_queue_changed(%s, %s, %s::timestamp[], %s)",
            (SERVER, DEVICE, ["2026-01-01 08:00"], False),
        )
        == 0
    )
    assert _scalar(cur, "SELECT w_total FROM km_h3_todo_episode") == before

    # km_h3_drop: a device that left the statistics, for every hour of the day
    _clear_queue(cur)
    _hour_row(cur, hour)
    assert _scalar(cur, "SELECT km_h3_drop(%s, %s)", (SERVER, DEVICE)) > 1
    assert _assert_queued(cur, "km_h3_drop")[0] > 1
    assert _scalar(cur, "SELECT min(hod) FROM km_h3_todo") == -1

    # km_h3_rolling_start: every cell holding statistics, weighted by the points under it
    _clear_queue(cur)
    assert _scalar(cur, "SELECT km_h3_rolling_start()") >= 1
    assert _assert_queued(cur, "km_h3_rolling_start")[1] >= 12
    assert _scalar(cur, "SELECT w FROM km_h3_todo WHERE cell9 = %s", (cell,)) == 12

    # km_h3_todo_refill: the queue made again from the data, with and without every cell
    _clear_queue(cur)
    _hour_row(cur, hour)
    assert _scalar(cur, "SELECT km_h3_todo_refill(%s)", (False,)) > 1
    assert _assert_queued(cur, "km_h3_todo_refill(false)")[0] > 1
    _clear_queue(cur)
    assert _scalar(cur, "SELECT km_h3_todo_refill(%s)", (True,)) > 1
    assert _assert_queued(cur, "km_h3_todo_refill(true)")[0] > 1


# ── the episode ──────────────────────────────────────────────────────────────


def test_the_step_that_finds_the_queue_empty_resets_the_episode(db):
    cur = db.cursor()
    cell = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 9)::bigint", (CLAIM_CELL,))
    _clear_queue(cur)
    cur.execute(
        "INSERT INTO km_h3_todo_episode (id, w_total, since) VALUES (1, 9, now() - interval '1 day')"
    )

    # a step with work in it leaves the episode alone, even when it empties the queue
    cur.execute("INSERT INTO km_h3_todo (cell9, hod, w) VALUES (%s, -1, 9)", (cell,))
    cur.execute("SELECT remade, weight FROM km_h3_todo_step(343, 'light')")
    assert cur.fetchone() == (1, 9)
    assert _scalar(cur, "SELECT w_total FROM km_h3_todo_episode") == 9

    # the next step finds nothing to claim and the queue empty: the episode is over
    cur.execute("SELECT remade, weight FROM km_h3_todo_step(343, 'light')")
    assert cur.fetchone() == (0, 0)
    assert _scalar(cur, "SELECT w_total FROM km_h3_todo_episode") == 0
    assert (
        _scalar(cur, "SELECT since > now() - interval '1 minute' FROM km_h3_todo_episode") is True
    )


def test_an_idle_step_takes_exactly_the_hour_rows_of_the_devices_that_left(db):
    cur = db.cursor()
    cell = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 9)::bigint", (CLAIM_CELL,))
    _clear_queue(cur)
    cur.execute("DELETE FROM km_device_hour_cells")
    # (server, device): enabled; cursor only; neither; h3 off; the same id on two servers
    desired, cursor, gone, off = (SERVER, 1), (SERVER, 2), (SERVER, 3), (SERVER, 4)
    twin_gone, twin_kept = ("__other__", 1), ("__other__", 3)
    for server, device in (desired, cursor, gone, off, twin_gone, twin_kept):
        for hod in (0, 1, 2):
            cur.execute(
                "INSERT INTO km_device_hour_cells (server_id, deviceid, day, hod, n_cells, cells)"
                " VALUES (%s, %s, '2026-01-02', %s, 1, ARRAY[%s::bigint])",
                (server, device, hod, cell),
            )
    for (server, device), on in ((desired, True), (off, False), (twin_kept, True)):
        cur.execute(
            "INSERT INTO km_devices (server_id, device_id, h3_enabled) VALUES (%s, %s, %s)",
            (server, device, on),
        )
    cur.execute(
        "INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id,"
        " last_fixtime) VALUES ('h3', %s, %s, 1, '2026-01-02')",
        cursor,
    )

    def holding():
        cur.execute("SELECT DISTINCT server_id, deviceid FROM km_device_hour_cells ORDER BY 1, 2")
        return cur.fetchall()

    # queued work: the hour rows are what the queue is made from again, so they stay
    cur.execute("INSERT INTO km_h3_todo (cell9, hod, w) VALUES (%s, -1, 1)", (cell,))
    cur.execute("SELECT remade FROM km_h3_todo_step(343, 'light')")
    assert len(holding()) == 6

    cur.execute("SELECT remade FROM km_h3_todo_step(343, 'light')")
    assert holding() == sorted([desired, cursor, twin_kept])
    assert _scalar(cur, "SELECT count(*) FROM km_device_hour_cells") == 9

    # a device leaving later is due at the next idle step, with nothing queued in between
    cur.execute("DELETE FROM system_cursors WHERE server_id = %s AND device_id = %s", cursor)
    cur.execute("SELECT remade FROM km_h3_todo_step(343, 'light')")
    assert holding() == sorted([desired, twin_kept])


# ── the claim's guard on the region ──────────────────────────────────────────


def test_two_claims_never_take_the_same_region(db, second):
    cur, cur2 = db.cursor(), second.cursor()
    region = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 6)::bigint", (CLAIM_CELL,))
    neighbour = _scalar(
        cur,
        "SELECT x::bigint FROM h3_grid_disk(%s::h3index, 2) x WHERE x <> %s::h3index LIMIT 1",
        (region, region),
    )
    # three entries in each of two res-6 regions: a claim takes a region's entries together
    ours = _children(cur, region, 9, 3)
    theirs = _children(cur, neighbour, 9, 3)

    _clear_queue(cur)
    cur.executemany(
        "INSERT INTO km_h3_todo (cell9, hod, w) VALUES (%s, 5, %s)",
        [(c, 2) for c in ours] + [(c, 3) for c in theirs],
    )
    db.commit()  # both connections have to see the same queue

    try:
        # the first connection takes the region its entries lie in: the lock the claim takes
        # before it takes an entry, the same one a remake takes
        assert _scalar(cur2, "SELECT km_h3_region_take(%s)", (ours[0],)) is True
        # one lock per region: the second connection cannot take it while it is held, and
        # taking it twice in one transaction is free, so the remake does not wait on itself
        assert _scalar(cur, "SELECT km_h3_region_take(%s)", (ours[0],)) is False
        assert _scalar(cur2, "SELECT km_h3_region_take(%s)", (ours[0],)) is True

        # so a claim here passes the held region over and takes the other one, whole
        cur.execute("SELECT remade, weight FROM km_h3_todo_step(1000, 'light')")
        assert cur.fetchone() == (3, 9)
        assert _rows(cur, "SELECT cell9 FROM km_h3_todo ORDER BY cell9") == ours
        assert _rows(
            cur, "SELECT DISTINCT h3_cell_to_parent(cell9::h3index, 6)::bigint FROM km_h3_todo"
        ) == [region]
    finally:
        db.rollback()
        _clear_queue(cur)
        db.commit()


def _holds_advisory_key(cur, key):
    """Whether this backend holds the advisory lock of this 64-bit key (granted). pg_locks
    splits a single bigint key into classid = high 32 bits and objid = low 32 bits."""
    return (
        _scalar(
            cur,
            "SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory'"
            " AND l.pid = pg_backend_pid() AND l.granted"
            " AND l.classid = ((%s::bigint >> 32) & 4294967295::bigint)::oid"
            " AND l.objid = (%s::bigint & 4294967295::bigint)::oid",
            (key, key),
        )
        == 1
    )


def test_one_claim_locks_only_its_own_region(db, second):
    """A claim on a queue spanning many regions holds that one region's guard lock and leaves
    the rest claimable: the guards are tried in claim order and stop at the first region got,
    so no other worker is serialised behind the step and no long queue puts thousands of
    advisory locks into one transaction (the old eager WHERE-clause take locked every free
    region in the queue)."""
    cur, cur2 = db.cursor(), second.cursor()
    region0 = _scalar(cur, "SELECT h3_cell_to_parent(%s::h3index, 6)::bigint", (CLAIM_CELL,))
    regions = [region0] + _regions(cur, CLAIM_CELL, 4)  # five regions, two entries each
    pairs = {r: _children(cur, r, 9, 2) for r in regions}
    _clear_queue(cur)
    for r in regions:
        cur.executemany(
            "INSERT INTO km_h3_todo (cell9, hod, w) VALUES (%s, -1, %s)",
            [(c, 2) for c in pairs[r]],
        )
    db.commit()

    try:
        # no entry carries a number, so the claim goes lowest cell9 first and takes that
        # entry's region whole
        first = min(min(cells) for cells in pairs.values())
        claimed = next(r for r in regions if first in pairs[r])
        cur.execute("SELECT remade, weight FROM km_h3_todo_step(1000, 'light')")
        assert cur.fetchone() == (2, 4)

        # the claiming transaction holds exactly one region's guard lock: the one it claimed
        # (failed tries hold nothing, and none were tried past it)
        assert (
            _holds_advisory_key(
                cur, _scalar(cur, "SELECT hashtextextended('h3r:' || %s::text, 0)", (claimed,))
            )
            is True
        )
        assert (
            _holds_advisory_key(
                cur,
                _scalar(cur, "SELECT hashtextextended('h3r:' || %s::text, 0)", (regions[-1],)),
            )
            is False
        )
        # and only one more lock besides: the coarse rollup lock the remake itself takes
        assert (
            _scalar(
                cur,
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'"
                " AND pid = pg_backend_pid() AND granted",
            )
            == 2
        )

        # with that transaction still open, another connection claims a DIFFERENT region:
        # under the eager take every free region here was locked and nothing was left to
        # claim. The claim alone, not a whole step: a step's remake also takes the coarse
        # rollup lock exclusively until its commit (ingestor.sql, km_h3_remake), so two
        # steps would serialise there whatever the region guards do — pre-existing, another concern.
        cur2.execute("SELECT c.hod, c.cell9, c.w FROM km_h3_todo_claim(false) c")
        got = cur2.fetchone()
        assert got is not None, "nothing left to claim while the first step is open"
        assert got[1] not in pairs[claimed], "the second claim took the region the first one holds"
        # and it holds exactly that one region's guard, no more
        assert (
            _scalar(
                cur2,
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'"
                " AND pid = pg_backend_pid() AND granted",
            )
            == 1
        )
    finally:
        db.rollback()
        second.rollback()
        _clear_queue(cur)
        db.commit()


# ── the order a remake works its regions in ──────────────────────────────────


def test_the_rolling_enqueues_order_the_regions_and_the_other_enqueues_do_not(db):
    cur = db.cursor()
    # three res-6 regions around the weight's own cell, two entries each: enough to see that
    # the number is one per region and not one per entry
    regions = _regions(cur, WEIGHT_CELL, 3)
    cells = [_children(cur, r, 9, 2) for r in regions]
    # statistics under them, so km_h3_cells9_weighted returns exactly these cells
    for pair in cells:
        for c in pair:
            _agg_row(cur, _child(cur, c, 12), 8, 5)

    # km_h3_rolling_start draws the remake's seed, keeps it with the episode, and gives every
    # entry of a region the number that function draws from the seed and the region's id
    _clear_queue(cur)
    assert _scalar(cur, "SELECT km_h3_rolling_start()") >= sum(map(len, cells))
    seed = _scalar(cur, "SELECT seed FROM km_h3_todo_episode WHERE id = 1")
    assert seed > 0, "the remake drew no seed to order its regions by"
    ordered = [_one_ord(cur, pair, f"region {r}") for r, pair in zip(regions, cells)]
    for i, drawn in enumerate(ordered):
        assert drawn == _scalar(cur, "SELECT km_h3_region_ord(%s, %s)", (seed, cells[i][0]))
        assert 0.0 <= drawn < 1.0
    assert len(set(ordered)) == len(regions), f"two regions drew the same number: {ordered}"
    # another seed orders the map differently: the number belongs to the remake, not the region
    other = _scalar(cur, "SELECT km_h3_region_ord(%s, %s)", (seed + 1, cells[0][0]))
    assert other != ordered[0], "another remake would work the map in the same order"

    # km_h3_rolling_device queues the device's cells of the same remake, so their regions keep
    # the order km_h3_rolling_start drew for them: one bead inside a child of that cell (so the
    # device's hour rows carry it, made again up to the cursor put under it)
    kid = _child(cur, cells[0][0], 12)
    cur.execute(
        "INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, d_log2)"
        " VALUES (%s, 1, %s, '2026-01-01 08:00:00',"
        " ST_Centroid(h3_cell_to_boundary(%s::h3index)::geometry), 10.0, 0)",
        (SERVER, DEVICE, kid),
    )
    cur.execute(
        "INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id, last_fixtime)"
        " VALUES ('h3', %s, %s, 1, '2026-01-01 08:00:00')",
        (SERVER, DEVICE),
    )
    assert _scalar(cur, "SELECT km_h3_rolling_device(%s, %s)", (SERVER, DEVICE)) > 0
    drawn_again = _ords(cur, [cells[0][0]])
    assert drawn_again, f"the device's cell {cells[0][0]} was not queued"
    assert drawn_again[0] == ordered[0], "the device's enqueue re-drew the region's number"
    # and no entry anywhere else carries another remake's number
    wrong = _scalar(
        cur,
        "SELECT count(*) FROM km_h3_todo t"
        " WHERE t.ord IS DISTINCT FROM km_h3_region_ord((SELECT seed FROM km_h3_todo_episode"
        " WHERE id = 1), t.cell9)",
    )
    assert wrong == 0, f"{wrong} entries carry another remake's number"

    # every other enqueue leaves the number out, so its work keeps the spatial order
    _clear_queue(cur)
    assert (
        _scalar(
            cur,
            "SELECT km_h3_queue_changed(%s, %s, %s::timestamp[], %s)",
            (SERVER, DEVICE, ["2026-01-01 08:00"], False),
        )
        > 0
    )
    _without_a_number(cur, "km_h3_queue_changed")

    _clear_queue(cur)
    assert _scalar(cur, "SELECT km_h3_drop(%s, %s)", (SERVER, DEVICE)) > 0
    _without_a_number(cur, "km_h3_drop")

    _clear_queue(cur)
    assert _scalar(cur, "SELECT km_h3_todo_refill(%s)", (True,)) > 0
    _without_a_number(cur, "km_h3_todo_refill")


def test_a_claim_takes_the_entries_queued_outside_a_remake_first(db):
    cur = db.cursor()
    regions = _regions(cur, CLAIM_CELL, 3)
    live = _children(cur, regions[0], 9, 3)  # queued outside a remake: no number
    low = _children(cur, regions[1], 9, 3)  # a remake's regions, drawn lowest first
    high = _children(cur, regions[2], 9, 3)
    _clear_queue(cur)
    _queue(cur, live, w=4)
    _queue(cur, low, w=2, order=0.2)
    _queue(cur, high, w=2, order=0.9)

    # the remake waits behind the live-ish work, and still takes one region whole
    cur.execute("SELECT remade, weight FROM km_h3_todo_step(343, 'light')")
    assert cur.fetchone() == (3, 12)
    assert sorted(_rows(cur, "SELECT cell9 FROM km_h3_todo")) == sorted(low + high)
    # then the remake's regions in the order they drew, one at a time
    cur.execute("SELECT remade, weight FROM km_h3_todo_step(343, 'light')")
    assert cur.fetchone() == (3, 6)
    assert sorted(_rows(cur, "SELECT cell9 FROM km_h3_todo")) == sorted(high)
    cur.execute("SELECT remade, weight FROM km_h3_todo_step(343, 'light')")
    assert cur.fetchone() == (3, 6)
    assert _scalar(cur, "SELECT count(*) FROM km_h3_todo") == 0
