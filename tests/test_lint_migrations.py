"""lint_migrations.py: what it flags, what it lets through, and which files it scans."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import lint_migrations as lm  # noqa: E402


def scan(tmp_path, rel, body):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)
    return lm.run(tmp_path, [rel])


def hits(tmp_path, rel, body):
    """The 'file:line' of every finding."""
    return [f.split(": ", 1)[0] for f in scan(tmp_path, rel, body)]


SQL = "loader/schema.sql"


@pytest.mark.parametrize(
    "stmt",
    [
        "ALTER TABLE t ADD COLUMN x int;",
        "alter index i rename to j;",
        "ALTER SEQUENCE s RESTART;",
        "ALTER VIEW v RENAME TO w;",
        "ALTER MATERIALIZED VIEW v RENAME TO w;",
        "ALTER FUNCTION f(int) OWNER TO u;",
        "ALTER TYPE t ADD VALUE 'x';",
        "DROP TABLE t;",
        "DROP INDEX i;",
        "DROP VIEW v;",
        "DROP MATERIALIZED VIEW v;",
        "DROP TRIGGER tr ON t;",
        "DROP TYPE t;",
        "DROP SEQUENCE s;",
        "DROP SCHEMA s;",
        "DROP EXTENSION e;",
        "SELECT 1 FROM information_schema.columns;",
        "SELECT 1 FROM pg_attribute;",
    ],
)
def test_flagged_form_reports_file_and_line(tmp_path, stmt):
    assert hits(tmp_path, SQL, f"CREATE TABLE t (a int);\n\n{stmt}\n") == [f"{SQL}:3"]


def test_report_names_the_migrations_file(tmp_path):
    out = scan(tmp_path, "pruner/schema.sql", "DROP TABLE t;\n")
    assert out == ["pruner/schema.sql:1: DROP TABLE t;  -> pruner/migrations.sql (DROP TABLE)"]
    out = scan(tmp_path, "kalaMaps_webservice/src/a.ts", "const s = `ALTER TABLE t ADD x int`;\n")
    assert "-> kalaMaps_webservice/src/lib/server/storage/migrations.ts" in out[0]


def test_python_and_ts_strings_are_scanned(tmp_path):
    assert hits(tmp_path, "loader/a.py", 'x = 1\ncur.execute("ALTER TABLE t ADD y int")\n') == [
        "loader/a.py:2"
    ]
    assert hits(tmp_path, "kalaMaps_webservice/src/b.ts", "a;\nb;\nq('DROP TABLE t');\n") == [
        "kalaMaps_webservice/src/b.ts:3"
    ]


def test_temp_table_drop_passes_only_for_a_table_the_file_creates_temp(tmp_path):
    body = "CREATE TEMP TABLE _a AS SELECT 1;\nCREATE TEMPORARY TABLE _b (x int);\n"
    assert hits(tmp_path, SQL, body + "DROP TABLE IF EXISTS _a;\nDROP TABLE _b;\n") == []
    assert hits(tmp_path, SQL, body + "DROP TABLE IF EXISTS _c;\n") == [f"{SQL}:3"]
    # a plain table of the same name is not a temp table
    assert hits(tmp_path, SQL, "CREATE TABLE _a (x int);\nDROP TABLE _a;\n") == [f"{SQL}:2"]


def test_drop_if_exists_then_create_of_same_name_passes(tmp_path):
    ok = (
        "DROP TRIGGER IF EXISTS tr ON t;\n"
        "CREATE TRIGGER tr BEFORE INSERT ON t EXECUTE FUNCTION f();\n"
        "DROP VIEW IF EXISTS v;\nCREATE OR REPLACE VIEW v AS SELECT 1;\n"
        "DROP INDEX IF EXISTS i;\nCREATE UNIQUE INDEX i ON t (a);\n"
    )
    assert hits(tmp_path, SQL, ok) == []


def test_drop_of_name_the_file_does_not_create_is_flagged(tmp_path):
    body = "CREATE VIEW other AS SELECT 1;\nDROP VIEW IF EXISTS v;\nDROP INDEX IF EXISTS i;\n"
    assert hits(tmp_path, SQL, body) == [f"{SQL}:2", f"{SQL}:3"]
    # without IF EXISTS the recreate exception does not apply
    assert hits(tmp_path, SQL, "DROP VIEW v;\nCREATE VIEW v AS SELECT 1;\n") == [f"{SQL}:1"]


FUNC = (
    "CREATE OR REPLACE FUNCTION f(p_a text, p_b bigint DEFAULT 5, OUT r int)\n"
    "RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\n"
)


def test_drop_function_with_matching_signature_passes(tmp_path):
    assert hits(tmp_path, SQL, "DROP FUNCTION IF EXISTS f(text, bigint);\n" + FUNC) == []
    assert hits(tmp_path, SQL, "DROP FUNCTION f(a text,b int8);\n" + FUNC) == []


def test_drop_function_with_other_signature_is_flagged(tmp_path):
    assert hits(tmp_path, SQL, "DROP FUNCTION IF EXISTS f(text);\n" + FUNC) == [f"{SQL}:1"]
    assert hits(tmp_path, SQL, "DROP FUNCTION IF EXISTS f(text, int);\n" + FUNC) == [f"{SQL}:1"]
    assert hits(tmp_path, SQL, "DROP FUNCTION IF EXISTS g(text, bigint);\n" + FUNC) == [f"{SQL}:1"]
    assert hits(tmp_path, SQL, "DROP FUNCTION IF EXISTS f(text);\n") == [f"{SQL}:1"]


@pytest.mark.parametrize(
    "dropped,created",
    [
        ("int", "integer"),
        ("int4", "int"),
        ("bigint", "int8"),
        ("timestamp", "timestamp without time zone"),
        ("timestamptz", "timestamp with time zone"),
        ("float8", "double precision"),
        ("bool", "boolean"),
        ("varchar", "character varying"),
        ("BIGINT[]", "int8 []"),
        ("Timestamp  Without  Time  Zone", "timestamp"),
    ],
)
def test_signature_aliases_match(tmp_path, dropped, created):
    body = (
        f"DROP FUNCTION IF EXISTS g({dropped});\n"
        f"CREATE OR REPLACE FUNCTION g(IN p_x {created} DEFAULT NULL) RETURNS void AS $$ $$;\n"
    )
    assert hits(tmp_path, SQL, body) == []


def test_alias_does_not_hide_a_real_difference(tmp_path):
    body = (
        "DROP FUNCTION IF EXISTS g(int);\n"
        "CREATE OR REPLACE FUNCTION g(p_x bigint) RETURNS void AS $$ $$;\n"
    )
    assert hits(tmp_path, SQL, body) == [f"{SQL}:1"]


def test_multiline_create_signature_is_read(tmp_path):
    body = (
        "DROP FUNCTION IF EXISTS g(text, timestamp, boolean[]);\n"
        "CREATE OR REPLACE FUNCTION g(p text,\n    p_t timestamp without time zone,\n"
        "    p_b boolean[] DEFAULT NULL) RETURNS void AS $$ $$;\n"
    )
    assert hits(tmp_path, SQL, body) == []


def test_comments_are_ignored(tmp_path):
    sql = "-- ALTER TABLE t ADD x int;\nSELECT 1; -- DROP TABLE t;\n"
    assert hits(tmp_path, SQL, sql) == []
    py = "# ALTER TABLE t\n    // DROP TABLE t\n * DROP TABLE t\n/* ALTER TABLE t */\n-- DROP TABLE t\n"
    assert hits(tmp_path, "loader/c.py", py) == []
    assert hits(tmp_path, "kalaMaps_webservice/src/c.ts", py) == []


def test_marker_with_reason_skips_its_line_and_the_next(tmp_path):
    same = "DROP TABLE t; -- migrations-lint: allow (scratch table of a prototype)\n"
    above = "-- migrations-lint: allow (run-time check)\nDROP TABLE t;\n"
    assert hits(tmp_path, SQL, same) == []
    assert hits(tmp_path, SQL, above) == []
    py = (
        "x(\n    # migrations-lint: allow (run-time check)\n"
        '    "SELECT 1 FROM information_schema.columns"\n)\n'
    )
    assert hits(tmp_path, "pruner/p.py", py) == []


def test_marker_covers_only_the_line_below_it(tmp_path):
    body = "-- migrations-lint: allow (reason)\nSELECT 1;\nDROP TABLE t;\n"
    assert hits(tmp_path, SQL, body) == [f"{SQL}:3"]


@pytest.mark.parametrize(
    "marker",
    [
        "-- migrations-lint: allow ()",
        "-- migrations-lint: allow (   )",
        "-- migrations-lint: allow",
    ],
)
def test_marker_without_reason_is_a_finding_and_skips_nothing(tmp_path, marker):
    out = scan(tmp_path, SQL, f"{marker}\nDROP TABLE t;\n")
    assert [f.split(": ", 1)[0] for f in out] == [f"{SQL}:1", f"{SQL}:2"]
    assert "marker without a reason" in out[0]


def test_migrations_files_tests_and_docs_are_excluded(tmp_path):
    stmt = "ALTER TABLE t ADD x int;\n"
    rels = [
        "loader/migrations.sql",
        "pruner/migrations.sql",
        "future_position_stats/migrations.sql",
        "kalaMaps_webservice/src/lib/server/storage/migrations.ts",
        "loader/tests/test_a.py",
        "loader/tests/helper.sql",
        "kalaMaps_webservice/src/lib/x.test.ts",
        "kalaMaps_webservice/src/tests/y.ts",
        "future_position_stats/test_ingestor.sql",
        "loader/README.md",
        "docs/note.sql",
        "kalaMaps_webservice/other/z.ts",
        "loader/schema.txt",
    ]
    for rel in rels:
        assert not lm.in_scope(rel), rel
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(stmt)
    assert lm.run(tmp_path, rels) == []
    assert lm.in_scope("loader/schema.sql") and lm.in_scope("kalaMaps_webservice/src/a.ts")


def test_files_tracked_but_absent_are_skipped(tmp_path):
    assert lm.run(tmp_path, ["loader/gone.sql"]) == []


def test_main_exit_codes(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(lm, "tracked_files", lambda root: ["loader/schema.sql"])
    (tmp_path / "loader").mkdir()
    (tmp_path / "loader/schema.sql").write_text("CREATE TABLE t (a int);\n")
    assert lm.main(["x", str(tmp_path)]) == 0
    assert capsys.readouterr().out == ""
    (tmp_path / "loader/schema.sql").write_text("ALTER TABLE t ADD b int;\n")
    assert lm.main(["x", str(tmp_path)]) == 1
    cap = capsys.readouterr()
    assert "loader/schema.sql:1: ALTER TABLE t ADD b int;" in cap.out
    assert "migrations" in cap.err
