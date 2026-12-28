"""DB-backed tests for the packed storage of t-digests (postgis/build/tdigest-packed.patch).

km_h3_agg holds plain digests (written before the extension's 2.0.0-dev-packed) next to packed
ones, and no answer may depend on which of the two a row carries. The plain ones are made here
with the original library, which the image keeps beside the packed one.

Everything runs in a rolled-back transaction, on values and temporary objects only.

Run host-side:  .venv/bin/python -m pytest future_position_stats/tests/test_digest_format_sql.py -q
Skips (not fails) when postgis isn't reachable or its tdigest does not pack.
"""

import os
import struct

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
    assert cur.fetchone()[0] == digest(*[("50.25", 1)] * 8, ("60", 1))
    cur.execute("SELECT pg_column_size(d) FROM agg")
    assert cur.fetchone()[0] == 12 + 9


MEAN = struct.pack("=d", 50.0).hex()


@pytest.mark.parametrize(
    "value",
    [
        "02",  # no compression
        "0205" + "02" + MEAN,  # compression 5, below the smallest
        "0264" + "02" + MEAN[:-2],  # a mean cut short
        "0264" + "00" + MEAN,  # a group of nothing
        "0264" + "05" + MEAN + "01",  # two counts announced, one there
        "0264" + "ffffff7f" + MEAN,  # more entries than a digest can hold
        "0264" + "ffffffffffffffffffffff",  # a number without an end
    ],
)
def test_a_damaged_value_is_an_error_and_not_a_guess(cur, value):
    cur.execute("CREATE CAST (bytea AS tdigest) WITHOUT FUNCTION")
    cur.execute("SELECT decode(%s, 'hex')::tdigest::text", ("026402" + MEAN,))
    assert cur.fetchone()[0] == digest(("50", 1))  # the undamaged one reads
    with pytest.raises(psycopg2.errors.DataCorrupted, match="invalid packed t-digest"):
        cur.execute("SELECT tdigest_percentile(decode(%s, 'hex')::tdigest, 0.5)", (value,))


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
