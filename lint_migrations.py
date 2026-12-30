#!/usr/bin/env python3
"""Fail when a step that converts an older database sits outside its service's migrations file.

Schema files hold only the current shape; every conversion step lives in the service's
migrations file (see the header of loader/migrations.sql). This scans tracked source for the
statements that make a conversion step and reports each with the file it belongs in.

Flagged (case-insensitive):
  1. ALTER TABLE|INDEX|SEQUENCE|VIEW|MATERIALIZED VIEW|FUNCTION|TYPE
  2. DROP TABLE|INDEX|VIEW|MATERIALIZED VIEW|TRIGGER|TYPE|SEQUENCE|SCHEMA|EXTENSION, except
       - DROP TABLE of a name the same file makes with CREATE [GLOBAL|LOCAL] TEMP[ORARY] TABLE
       - DROP TRIGGER|VIEW|INDEX IF EXISTS <name> when the same file creates <name>
  3. DROP FUNCTION|PROCEDURE name(argtypes), except when the same file creates a function of
     that name with the same argument types (the drop only lets a changed return type replace it)
  4. column-existence probes: information_schema.columns, pg_attribute

Escape hatch: `migrations-lint: allow (<reason>)` on the line or the line above. An empty or
missing reason is itself a finding.

Exit 0 and no output when clean; exit 1 with the findings otherwise.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

SERVICE_DIRS = ("loader", "pruner", "future_position_stats")
WEB_SRC = "kalaMaps_webservice/src"
WEB_MIGRATIONS = "kalaMaps_webservice/src/lib/server/storage/migrations.ts"

# Excluded from the scan: the four migrations files themselves.
MIGRATIONS_FILES = frozenset([f"{d}/migrations.sql" for d in SERVICE_DIRS] + [WEB_MIGRATIONS])

# DROP FUNCTION lines that match no CREATE in their file and are tolerated for now. Each entry
# is (file, line text stripped). Empty: every DROP FUNCTION on the tree has a matching create.
KNOWN_UNMATCHED_DROPS: frozenset[tuple[str, str]] = frozenset()

MARKER_RE = re.compile(r"migrations-lint:\s*allow\b(?:\s*\((.*?)\))?", re.IGNORECASE)

NAME = r'(?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?'

ALTER_RE = re.compile(
    r"\bALTER\s+(?:TABLE|INDEX|SEQUENCE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|TYPE)\b", re.I
)
DROP_RE = re.compile(
    r"\bDROP\s+(TABLE|INDEX|VIEW|MATERIALIZED\s+VIEW|TRIGGER|TYPE|SEQUENCE|SCHEMA|EXTENSION)\b"
    r"(\s+IF\s+EXISTS)?\s*(" + NAME + r"(?:\s*,\s*" + NAME + r")*)?",
    re.I,
)
DROP_FUNC_RE = re.compile(
    r"\bDROP\s+(?:FUNCTION|PROCEDURE)\b(?:\s+IF\s+EXISTS)?\s+(" + NAME + r")\s*\(", re.I
)
PROBE_RE = re.compile(r"\b(?:information_schema\.columns|pg_attribute)\b", re.I)
CREATE_TEMP_RE = re.compile(
    r"\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?TEMP(?:ORARY)?\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("
    + NAME
    + ")",
    re.I,
)
CREATE_OBJ_RE = re.compile(
    r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:UNIQUE\s+)?(?:MATERIALIZED\s+)?(TRIGGER|VIEW|INDEX)\s+"
    r"(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(" + NAME + ")",
    re.I,
)
CREATE_FUNC_RE = re.compile(
    r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(" + NAME + r")\s*\(", re.I
)

# Multi-word types folded to one token, then aliases folded to one spelling.
_MULTIWORD = [
    (r"double\s+precision", "float8"),
    (r"timestamp\s+without\s+time\s+zone", "timestamp"),
    (r"timestamp\s+with\s+time\s+zone", "timestamptz"),
    (r"time\s+without\s+time\s+zone", "time"),
    (r"time\s+with\s+time\s+zone", "timetz"),
    (r"character\s+varying", "varchar"),
    (r"bit\s+varying", "varbit"),
]
_ALIASES = {
    "int": "int4",
    "integer": "int4",
    "bigint": "int8",
    "smallint": "int2",
    "boolean": "bool",
    "real": "float4",
    "double": "float8",
    "decimal": "numeric",
    "character": "bpchar",
    "char": "bpchar",
}


def _unquote_name(name: str) -> str:
    """Lower-case, unquoted, schema-less name for comparing."""
    last = name.split(".")[-1]
    return last.strip('"').lower() if last.startswith('"') else last.lower()


def _split_args(text: str) -> list[str]:
    """Split on commas outside parentheses/brackets."""
    out, depth, cur = [], 0, []
    for ch in text:
        if ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        if ch == "," and depth == 0:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    if "".join(cur).strip():
        out.append("".join(cur))
    return out


def _arg_type(arg: str) -> str | None:
    """Normalised type of one argument; None for an OUT/TABLE argument (not in the identity)."""
    arg = re.split(r"\bDEFAULT\b|=|:=", arg, maxsplit=1, flags=re.I)[0].strip().lower()
    arg = re.sub(r"\s+", " ", arg)
    m = re.match(r"(in out|inout|in|out|variadic) ", arg)
    mode = m.group(1) if m else ""
    if m:
        arg = arg[m.end() :]
    if mode == "out":
        return None
    for pat, repl in _MULTIWORD:
        arg = re.sub(pat, repl, arg)
    arg = re.sub(r"\s*\[\s*\]", "[]", arg)
    arg = re.sub(r"\(\s*[\d\s,]*\)", "", arg)  # varchar(10), numeric(10,2)
    toks = arg.split(" ")
    if len(toks) > 1:  # leading token is the parameter name
        toks = toks[1:]
    typ = " ".join(toks)
    base, brackets = re.match(r"([^\[]*)(.*)", typ).groups()
    base = base.strip()
    if "." in base:
        base = base.split(".")[-1]
    return _ALIASES.get(base, base) + brackets


def _signature(arglist: str) -> tuple[str, ...]:
    types = (_arg_type(a) for a in _split_args(arglist))
    return tuple(t for t in types if t is not None)


def _balanced(text: str, open_idx: int) -> str | None:
    """Text inside the parenthesis that opens at open_idx, or None if unbalanced."""
    depth = 0
    for i in range(open_idx, len(text)):
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
            if depth == 0:
                return text[open_idx + 1 : i]
    return None


def migrations_file_for(rel: str) -> str:
    if rel.startswith(WEB_SRC + "/"):
        return WEB_MIGRATIONS
    return rel.split("/", 1)[0] + "/migrations.sql"


def in_scope(rel: str) -> bool:
    """Whether a repo-relative path is scanned."""
    parts = rel.split("/")
    name = parts[-1]
    if rel in MIGRATIONS_FILES:
        return False
    if "tests" in parts[:-1] or name.startswith("test_") or name.endswith(".test.ts"):
        return False
    if parts[0] in SERVICE_DIRS:
        return name.endswith((".sql", ".py"))
    if rel.startswith(WEB_SRC + "/"):
        return name.endswith(".ts")
    return False


def _strip_comments(rel: str, raw: str) -> str:
    """Blank comment text, keeping line structure so offsets map to the same line numbers."""
    lines = raw.split("\n")
    if rel.endswith(".sql"):
        return "\n".join(ln.split("--", 1)[0] for ln in lines)
    out = []
    for ln in lines:
        s = ln.lstrip()
        out.append("" if s.startswith(("#", "//", "*", "/*", "--")) else ln)
    return "\n".join(out)


def scan_text(rel: str, raw: str) -> list[tuple[int, str, str]]:
    """Findings for one file: (line number, line text, reason)."""
    text = _strip_comments(rel, raw)
    raw_lines = raw.split("\n")
    line_starts = [0]
    for ln in text.split("\n"):
        line_starts.append(line_starts[-1] + len(ln) + 1)

    def line_of(off: int) -> int:
        lo, hi = 0, len(line_starts) - 1
        while lo < hi - 1:
            mid = (lo + hi) // 2
            if line_starts[mid] <= off:
                lo = mid
            else:
                hi = mid
        return lo + 1

    temp_tables = {_unquote_name(m.group(1)) for m in CREATE_TEMP_RE.finditer(text)}
    created: dict[str, set[str]] = {"TRIGGER": set(), "VIEW": set(), "INDEX": set()}
    for m in CREATE_OBJ_RE.finditer(text):
        created[m.group(1).upper()].add(_unquote_name(m.group(2)))
    created_funcs: dict[str, set[tuple[str, ...]]] = {}
    for m in CREATE_FUNC_RE.finditer(text):
        args = _balanced(text, m.end() - 1)
        if args is not None:
            created_funcs.setdefault(_unquote_name(m.group(1)), set()).add(_signature(args))

    raw_found: list[tuple[int, str]] = []
    for m in ALTER_RE.finditer(text):
        raw_found.append((line_of(m.start()), "ALTER of an existing object"))
    for m in DROP_RE.finditer(text):
        kind = re.sub(r"\s+", " ", m.group(1).upper())
        names = [_unquote_name(n.strip()) for n in (m.group(3) or "").split(",") if n.strip()]
        if kind == "TABLE" and names and all(n in temp_tables for n in names):
            continue
        if kind in created and m.group(2) and names and all(n in created[kind] for n in names):
            continue
        raw_found.append((line_of(m.start()), f"DROP {kind}"))
    for m in DROP_FUNC_RE.finditer(text):
        args = _balanced(text, m.end() - 1)
        sig = _signature(args) if args is not None else None
        name = _unquote_name(m.group(1))
        if sig is not None and sig in created_funcs.get(name, ()):
            continue
        raw_found.append(
            (line_of(m.start()), "DROP FUNCTION of a signature the file does not create")
        )
    for m in PROBE_RE.finditer(text):
        raw_found.append((line_of(m.start()), "column-existence probe"))

    findings: list[tuple[int, str, str]] = []
    for ln, why in sorted(set(raw_found)):
        line_text = raw_lines[ln - 1].strip()
        if (rel, line_text) in KNOWN_UNMATCHED_DROPS and why.startswith("DROP FUNCTION"):
            continue
        near = raw_lines[ln - 1] + "\n" + (raw_lines[ln - 2] if ln >= 2 else "")
        m = MARKER_RE.search(near)
        if m and (m.group(1) or "").strip():
            continue
        findings.append((ln, line_text, why))

    # Markers with no reason are findings of their own.
    for i, line in enumerate(raw_lines, 1):
        m = MARKER_RE.search(line)
        if m and not (m.group(1) or "").strip():
            findings.append((i, line.strip(), "migrations-lint marker without a reason"))
    return sorted(findings)


def tracked_files(root: Path) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True
    ).stdout.decode()
    return [p for p in out.split("\0") if p]


def run(root: Path, rels: list[str]) -> list[str]:
    """Findings as printable lines for the given repo-relative paths."""
    lines = []
    for rel in sorted(rels):
        if not in_scope(rel):
            continue
        path = root / rel
        if not path.is_file():  # sparse checkout: tracked but absent on disk
            continue
        for ln, text, why in scan_text(rel, path.read_text(encoding="utf-8", errors="replace")):
            lines.append(f"{rel}:{ln}: {text}  -> {migrations_file_for(rel)} ({why})")
    return lines


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent
    found = run(root, tracked_files(root))
    if not found:
        return 0
    print("\n".join(found))
    print(
        "lint_migrations: a step that converts an older database lives only in its service's "
        "migrations file; move it there, or mark a line that is not a step with "
        "`migrations-lint: allow (reason)`.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
