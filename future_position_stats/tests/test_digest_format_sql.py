"""DB-backed tests for the patch of the tdigest extension (postgis/build/tdigest-packed.patch):
the packed storage, and the finer merge.

km_h3_agg holds plain digests (written before the extension's 2.0.0-dev-packed) next to packed
ones, and no answer may depend on which of the two a row carries. The plain ones are made here
with the original library, which the image keeps beside the packed one.

A merge of digests must give the exact percentiles to within a km/h or so, also where a cell
holds a slow and a fast road, and the same ones in whatever order the rows are read.

Everything runs in a rolled-back transaction, on values and temporary objects only.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/test_digest_format_sql.py -q
Skips (not fails) when postgis isn't reachable or its tdigest does not pack.
"""

import os
import random
import struct
from bisect import bisect_left
from itertools import accumulate

import psycopg2
import pytest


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
def cur():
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
        with conn.cursor() as c:
            c.execute("SELECT extversion FROM pg_extension WHERE extname = 'tdigest'")
            version = (c.fetchone() or ("none",))[0]
            if not version.endswith("-packed"):
                pytest.skip(f"tdigest {version} in the database, a packed one needed")
            c.execute(
                "CREATE FUNCTION pg_temp.plain(cstring) RETURNS tdigest"
                " AS 'tdigest', 'tdigest_in' LANGUAGE C IMMUTABLE STRICT"
            )
            yield c
    finally:
        conn.rollback()
        conn.close()


def digest(*centroids, compression=100, flags=1):
    """The text form of a digest: (mean as written, count) pairs."""
    body = "".join(f" ({m}, {c})" for m, c in centroids)
    total = sum(c for _, c in centroids)
    return f"flags {flags} count {total} compression {compression} centroids {len(centroids)}{body}"


MERGED = 500  # the compression of a merge of coarser digests (MERGE_COMPRESSION in the patch)
ONE_PASS = digest(*[("50.25", 1)] * 8)
DIGESTS = {
    "one pass": ONE_PASS,
    "one entry": digest(("0.30000000000000004", 1)),
    "two passes": digest(*[("-3.5", 1)] * 4, *[("12.125", 1)] * 9),
    # counts of one, two and three varint bytes, with a mean met again further on
    "merged entries": digest(("40", 1), ("40", 2), ("40", 130), ("41", 7), ("40", 20000)),
    "both zeros": digest(("-0", 1), ("0", 1), ("0", 1)),
    "extreme values": digest(("-1.7976931348623157e+308", 1), ("5e-324", 2**62)),
    "large compression": digest(("7", 3), compression=10000),
}


@pytest.mark.parametrize("text", DIGESTS.values(), ids=DIGESTS.keys())
def test_a_packed_digest_holds_the_same_centroids_in_less_space(cur, text):
    cur.execute(
        """SELECT p::text, tdigest_send(p) = tdigest_send(o), pg_column_size(p), pg_column_size(o)
             FROM (SELECT %s::tdigest p, pg_temp.plain(%s) o) x""",
        (text, text),
    )
    back, same_bits, packed, plain = cur.fetchone()
    assert back == text
    assert same_bits
    assert packed < plain


def test_the_entries_of_one_pass_are_stored_once(cur):
    cur.execute(
        "CREATE TEMP TABLE one ON COMMIT DROP AS SELECT %s::tdigest p, pg_temp.plain(%s) o",
        (ONE_PASS, ONE_PASS),
    )
    cur.execute("SELECT pg_column_size(p), pg_column_size(o) FROM one")
    # length, tag, compression, group header (1 byte each) and one mean; plain: 8 entries of 16
    assert cur.fetchone() == (12, 24 + 8 * 16)


def test_sums_of_the_oldest_format_are_read_as_means(cur):
    text = digest(("100", 2), ("30", 1), flags=0)
    cur.execute("SELECT %s::tdigest::text", (text,))
    assert cur.fetchone()[0] == digest(("50", 2), ("30", 1))


def test_answers_do_not_depend_on_the_format_of_the_rows(cur):
    """The readers' functions over 300 rows of one to forty passes: all plain, all packed, mixed."""
    cur.execute("SELECT setseed(0.42)")
    cur.execute(
        """CREATE TEMP TABLE digests ON COMMIT DROP AS
           SELECT i, i % 12 AS cell, d AS packed, pg_temp.plain(d::text::cstring) AS plain
             FROM (SELECT i, tdigest(random() * 120 - 10, (1 + random() * 30)::bigint, 100) d
                     FROM generate_series(1, 300) i, generate_series(1, 1 + i % 40) pass
                    GROUP BY i ORDER BY i) x"""
    )
    cur.execute("SELECT sum(pg_column_size(packed)) < sum(pg_column_size(plain)) FROM digests")
    assert cur.fetchone()[0]

    def answers(column):
        cur.execute(
            f"""SELECT cell, d::text, tdigest_percentile(d, ARRAY[0, 0.1, 0.5, 0.9, 1]::float8[]),
                       tdigest_percentile_of(d, ARRAY[-5, 0, 2.5, 60, 200]::float8[])
                  FROM (SELECT cell, tdigest({column} ORDER BY i) d FROM digests GROUP BY cell) x
                 UNION ALL
                SELECT i, {column}::text, tdigest_percentile({column}, ARRAY[0.05, 0.5]::float8[]),
                       ARRAY[tdigest_percentile_of({column}, 50)]
                  FROM digests ORDER BY 1, 2"""
        )
        return cur.fetchall()

    plain = answers("plain")
    assert len(plain) == 312
    assert answers("packed") == plain
    assert answers("CASE WHEN i % 2 = 0 THEN packed ELSE plain END") == plain


def test_a_plain_row_is_packed_when_more_is_counted_into_it(cur):
    cur.execute("CREATE TEMP TABLE agg (d tdigest) ON COMMIT DROP")
    cur.execute("INSERT INTO agg VALUES (pg_temp.plain(%s))", (ONE_PASS,))
    cur.execute(
        """UPDATE agg SET d = (SELECT tdigest(x) FROM (VALUES (agg.d), (%s::tdigest)) v(x))
           RETURNING d::text""",
        (digest(("60", 1)),),
    )
    assert cur.fetchone()[0] == digest(*[("50.25", 1)] * 8, ("60", 1), compression=MERGED)
    cur.execute("SELECT pg_column_size(d) FROM agg")
    assert cur.fetchone()[0] == 13 + 9  # the larger compression takes a second byte


def two_roads(cur, rows):
    """A table of digests, one to four passes each, of a slow and a fast road that share a cell,
    half of the time on each: 20 to 30 km/h and 85 to 105 km/h. Returns the exact percentiles."""
    rnd = random.Random(7)
    passes, share = [], [0, 0]
    for i in range(rows):
        for _ in range(rnd.randint(1, 4)):
            fast = share[1] <= share[0]  # keeps the two within one pass of each other
            v, w = rnd.uniform(85, 105) if fast else rnd.uniform(20, 30), rnd.randint(1, 12)
            share[fast] += w
            passes.append((i, v, w))
    cur.execute("CREATE TABLE test_two_roads (i int, d tdigest) WITH (parallel_workers = 2)")
    cur.execute(
        """INSERT INTO test_two_roads SELECT i, tdigest(v, w, 100)
             FROM unnest(%s::int[], %s::float8[], %s::bigint[]) x(i, v, w) GROUP BY i""",
        [list(c) for c in zip(*passes)],
    )
    passes.sort(key=lambda p: p[1])
    below = list(accumulate(w for _, _, w in passes))
    return [passes[bisect_left(below, q * below[-1])][1] for q in QUANTILES]


QUANTILES = (0.1, 0.46, 0.54, 0.9)
MERGE = f"""SELECT d::text, tdigest_percentile(d, ARRAY{list(QUANTILES)}::float8[])
              FROM (SELECT tdigest(d %s) d FROM test_two_roads) x"""


def test_a_merge_is_exact_and_the_same_in_every_order(cur):
    exact = two_roads(cur, 600)
    merges = []
    for seed in range(10):
        cur.execute(MERGE % f"ORDER BY md5((i + {seed})::text)")
        merges.append(cur.fetchone())
    assert len({text for text, _ in merges}) == 1
    # 46 % and 54 % lie at the edges of the gap: a coarse digest answers from inside it
    assert merges[0][1] == pytest.approx(exact, abs=0.5)


def test_parallel_workers_merge_to_the_same_digest(cur):
    two_roads(cur, 600)
    cur.execute("SET LOCAL max_parallel_workers_per_gather = 0")
    cur.execute(MERGE % "")
    alone = cur.fetchone()
    for name in ("parallel_setup_cost", "parallel_tuple_cost", "min_parallel_table_scan_size"):
        cur.execute(f"SET LOCAL {name} = 0")
    cur.execute("SET LOCAL max_parallel_workers_per_gather = 2")
    cur.execute("EXPLAIN " + MERGE % "")
    assert "Partial Aggregate" in str(cur.fetchall())
    cur.execute(MERGE % "")
    assert cur.fetchone() == alone


def test_a_merge_too_large_for_the_buffer_does_not_depend_on_the_format(cur):
    """More than 20 000 entries, so the merge is compacted on the way."""
    exact = two_roads(cur, 3000)
    cur.execute("SELECT sum(tdigest_count(d)) FROM test_two_roads")
    assert cur.fetchone()[0] > 40_000
    results = []
    for value in ("d", "pg_temp.plain(d::text::cstring)"):
        cur.execute(MERGE.replace("tdigest(d %s)", f"tdigest({value} ORDER BY i)"))
        results.append(cur.fetchone())
    assert results[0] == results[1]
    assert results[0][1] == pytest.approx(exact, abs=0.5)


@pytest.mark.parametrize("compression, merged", [(100, MERGED), (1000, 1000), (5000, 5000)])
def test_the_finest_compression_wins_whichever_comes_first(cur, compression, merged):
    a, b = digest(("50", 3), ("60", 2)), digest(("70", 4), ("80", 1), compression=compression)
    got = []
    for order in ("", "DESC"):
        cur.execute(
            f"""SELECT tdigest(x ORDER BY i {order})::text
                  FROM (VALUES (1, %s::tdigest), (2, %s::tdigest)) v(i, x)""",
            (a, b),
        )
        got.append(cur.fetchone()[0])
    assert got[0] == got[1]
    assert f"count 10 compression {merged} " in got[0]


MEAN = struct.pack("=d", 50.0).hex()


def test_a_digest_in_order_is_read_without_merging_it_again(cur):
    """A hundred entries of the same weight with a gap in the middle. Compacting them at 100
    makes one entry of those around the gap; as they stand, 48 % is the 48th of them."""
    means = [*range(1, 51), *range(101, 151)]
    entries = [(str(m), 10) for m in means]
    read = "SELECT tdigest_percentile(%s::tdigest, ARRAY[0, 0.48, 1])"
    cur.execute(read, (digest(*entries),))
    assert cur.fetchone()[0] == pytest.approx([1, 48.5, 150], abs=0.1)
    # out of order they are compacted first, which puts them in order
    cur.execute(read, (digest(*entries[::-1]),))
    low, _, high = cur.fetchone()[0]
    assert (low, high) == (1, 150)


@pytest.mark.parametrize(
    "value",
    [
        "02",  # no compression
        "0205" + "02" + MEAN,  # compression 5, below the smallest
        "0264" + "02" + MEAN[:-2],  # a mean cut short
        "0264" + "00" + MEAN,  # a group of nothing
        "0264" + "05" + MEAN + "01",  # two counts announced, one there
        "0264" + "03" + MEAN + "00",  # a count of nothing
        "0264" + "ffffff7f" + MEAN,  # more entries than a digest can hold
        "0264" + "ffffffffffffffffffffff",  # a number without an end
    ],
)
def test_a_damaged_value_is_an_error_and_not_a_guess(cur, value):
    cur.execute("CREATE CAST (bytea AS tdigest) WITHOUT FUNCTION")
    cur.execute("SELECT decode(%s, 'hex')::tdigest::text", ("026402" + MEAN,))
    assert cur.fetchone()[0] == digest(("50", 1))  # the undamaged one reads
    for read in ("tdigest_percentile({}, 0.5)", "tdigest({})"):
        cur.execute("SAVEPOINT damaged")
        with pytest.raises(psycopg2.errors.DataCorrupted, match="invalid packed t-digest"):
            cur.execute(f"SELECT {read.format("decode(%s, 'hex')::tdigest")}", (value,))
        cur.execute("ROLLBACK TO damaged")


def test_no_function_is_left_with_the_library_that_cannot_read_packed_values(cur):
    cur.execute(
        """SELECT p.probin, count(*) FROM pg_proc p
             JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid
             JOIN pg_extension e ON e.oid = d.refobjid
            WHERE d.refclassid = 'pg_extension'::regclass AND e.extname = 'tdigest'
              AND p.prokind = 'f' GROUP BY 1"""
    )
    libraries = dict(cur.fetchall())
    assert set(libraries) == {"tdigest_packed"}
