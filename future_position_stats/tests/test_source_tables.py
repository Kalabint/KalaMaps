"""SOURCE_TABLES lists exactly the other services' tables that the schema's LANGUAGE sql
functions read.

Postgres checks a SQL function's body at CREATE time, so a table missing from the list
makes the schema fail on a fresh volume until its owner has created it (the fuposta
container then crash-loops at start). Existing installs never show it, so it is pinned
here, without a database: every table a LANGUAGE sql body names, minus the tables the
schema files create themselves, must be in SOURCE_TABLES, and nothing else may be.
"""

import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingestor  # noqa: E402

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FUNC = re.compile(
    r"CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(\w+)(?P<head>.*?)\bAS\s+(?P<q>\$\w*\$)(?P<body>.*?)(?P=q)(?P<tail>[^;]*)",
    re.S | re.I,
)
CREATED = re.compile(r"CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)", re.I)
# A relation after FROM / JOIN / UPDATE / INTO; a name followed by "(" is a function call.
USED = re.compile(r"\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)\b(?!\s*\()", re.I)


def _schema():
    return "\n".join(open(os.path.join(BASE, f)).read() for f in ingestor._SQL_FILES)


def _sql_functions(text):
    """(name, body) of every LANGUAGE sql function, the language given before or after AS."""
    out = []
    for m in FUNC.finditer(text):
        lang = re.search(r"\bLANGUAGE\s+(\w+)", m.group("head") + m.group("tail"), re.I)
        if lang and lang.group(1).lower() == "sql":
            out.append((m.group(1), m.group("body")))
    return out


def foreign_tables():
    text = _schema()
    own = {n.lower() for n in CREATED.findall(text)}
    used = set()
    for _, body in _sql_functions(text):
        used |= {n.lower() for n in USED.findall(body) if n.lower().startswith(("km_", "system_"))}
    return used - own


def test_parser_sees_the_sql_functions():
    names = {n for n, _ in _sql_functions(_schema())}
    assert {"km_h3_segments", "km_h3_agg_chunk", "km_h3_cells9"} <= names


def test_source_tables_match_what_the_sql_functions_read():
    assert foreign_tables() == set(ingestor.SOURCE_TABLES)
