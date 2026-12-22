#!/usr/bin/env python3
"""Fail when an interface colour is written outside the web app's theme.css.

theme.css defines every colour once, as light-dark(bright, dark), and everything else names it
with var(--km-...). This scans the tracked .svelte and .css files under the web app's source.

Flagged:
  1. a colour literal: #hex, rgb()/rgba()/hsl()/hsla(), a named colour in a colour property or
     attribute, or a Tailwind colour class. transparent, currentColor and inherit are not colours.
  2. color-scheme: the root's, in theme.css, is the only switch between the modes
  3. var(--km-...), or a '--km-...' name in script, that nothing defines
  4. a token of theme.css that nothing uses

A data colour (heat and speed scales, device colours, tracks, map markers: the same in every
mode) is marked `theme-lint: data colour (<what>)`, on its line or the line above. Above a line
that opens a block, a bracket or an element the mark covers all of it; in the first three lines
of a file it covers the file. A mark without the <what> is itself a finding.

.ts files hold only data colours and are read for rules 3 and 4 alone; one that gets an
interface colour belongs in TS_SCANNED.

Exit 0 and no output when clean; exit 1 with the findings otherwise.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

WEB_SRC = "kalaMaps_webservice/src"
THEME = f"{WEB_SRC}/lib/styles/theme.css"
TS_SCANNED: frozenset[str] = frozenset()
# Files whose colours are not checked, and why.
NO_USER = "page without a user: one look in every mode"
EXEMPT = {
    f"{WEB_SRC}/lib/components/map/VehicleGauges.svelte": "gauges drawn over the map: data colours",
    f"{WEB_SRC}/routes/+page.svelte": NO_USER,
    f"{WEB_SRC}/routes/tripshare/[token]/+page.svelte": NO_USER,
    f"{WEB_SRC}/routes/tripshare/[token]/+error.svelte": NO_USER,
}

MARKER_RE = re.compile(r"theme-lint:\s*data colou?r\b(?:\s*\((.*?)\))?", re.I)

NAMED = (
    "aqua|black|blue|coral|crimson|cyan|darkgr[ae]y|dimgr[ae]y|fuchsia|gainsboro|gold|gr[ae]y|"
    "green|lightgr[ae]y|lime|magenta|maroon|navy|olive|orange|pink|purple|red|silver|teal|"
    "tomato|white|whitesmoke|yellow"
)
LITERAL_RE = re.compile(
    r"(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])"
    r"|(?<![\w-])(?:rgba?|hsla?)\(",
    re.I,
)
PROPERTY = (
    r"(?:accent-color|background(?:-color|-image)?|border(?:-[a-z]+)*|box-shadow|caret-color|"
    r"color|fill|outline(?:-color)?|scrollbar-color|stop-color|stroke|text-decoration(?:-color)?|"
    r"text-shadow)"
)
# A colour property (declaration or style: directive) or attribute, and its value.
VALUE_RE = re.compile(rf"(?<![\w-]){PROPERTY}\s*(?::\s*[^;{{}}\"']*|=\s*[\"'{{][^\"'{{}};]*)", re.I)
NAMED_RE = re.compile(rf"(?<![\w.-])(?:{NAMED})(?![\w.(-])", re.I)
TAILWIND_RE = re.compile(
    r"(?<![\w-])(?:bg|border|text|fill|stroke|from|via|to|ring|divide|outline|accent|shadow|"
    r"placeholder|decoration)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|"
    r"yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})"
    r"(?![\w-])"
)
SCHEME_RE = re.compile(r"(?<![\w-])(?:color-scheme|colorScheme)\b")
# var(--km-x), a quoted name handed to script, or Tailwind's (--km-x)
USE_RE = re.compile(r"var\(\s*(--km-[\w-]+)(\s*,)?|[\"'](--km-[\w-]+)[\"']|\((--km-[\w-]+)\)")
DEFINE_RE = re.compile(r"(?<![\w(-])(--km-[\w-]+)\s*:|setProperty\(\s*[\"'](--km-[\w-]+)")
VOID_TAGS = frozenset("area br col embed hr img input link meta source track wbr".split())


def _blank(match: re.Match) -> str:
    return re.sub(r"[^\n]", " ", match.group(0))


def strip_comments(rel: str, raw: str) -> str:
    """Blank comment text, keeping every offset."""
    text = re.sub(r"/\*.*?\*/", _blank, raw, flags=re.S)
    if not rel.endswith(".css"):
        text = re.sub(r"<!--.*?-->", _blank, text, flags=re.S)
        text = re.sub(r"(?m)(?:^|(?<=[\s;{}(),]))//.*$", _blank, text)
    return text


def _element_end(text: str, start: int) -> int:
    """Offset after the element whose tag opens at start."""
    name = re.match(r"<([\w:.-]+)", text[start:]).group(1)
    depth = 0
    # an attribute value may hold ">": quoted, or inside {...}
    tag = re.compile(
        rf"<(/?){re.escape(name)}(?![\w:.-])((?:\"[^\"]*\"|'[^']*'|\{{[^{{}}]*\}}|[^>\"'{{}}])*)>"
    )
    for m in tag.finditer(text, start):
        if m.group(1):
            depth -= 1
        elif not (m.group(2).endswith("/") or name in VOID_TAGS):
            depth += 1
        if depth <= 0:
            return m.end()
    return len(text)


def _block_end(text: str, start: int) -> int:
    """Offset where what opens on the line at start is closed again."""
    eol = text.find("\n", start)
    first = text[start : len(text) if eol < 0 else eol].lstrip()
    if re.match(r"<\w", first):
        return _element_end(text, text.index("<", start))
    depth = 0
    for i in range(start, len(text)):
        if text[i] in "([{":
            depth += 1
        elif text[i] in ")]}":
            depth -= 1
        elif text[i] == "\n" and depth <= 0:
            # a selector list runs on over its commas
            if not text[start:i].rstrip().endswith(","):
                return i
    return len(text)


def marked_lines(rel: str, raw: str) -> tuple[set[int], list[int]]:
    """Line numbers a data-colour mark covers, and the marks that name nothing."""
    text = strip_comments(rel, raw)
    lines = raw.split("\n")
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line) + 1)
    covered: set[int] = set()
    empty = []
    for number, line in enumerate(lines, 1):
        mark = MARKER_RE.search(line)
        if not mark:
            continue
        if not (mark.group(1) or "").strip():
            empty.append(number)
            continue
        if number <= 3:
            return set(range(1, len(lines) + 1)), empty
        covered.add(number)
        # the first line after the mark that holds code
        below = number
        while below < len(lines) and not text[starts[below] : starts[below + 1]].strip():
            below += 1
        if below < len(lines):
            end = _block_end(text, starts[below])
            last = text.count("\n", 0, max(end - 1, starts[below])) + 1
            covered.update(range(number, last + 1))
    return covered, empty


def scan_text(rel: str, raw: str) -> list[tuple[int, str, str]]:
    """Colour and color-scheme findings of one file: (line number, what, reason)."""
    text = strip_comments(rel, raw)
    found: dict[int, tuple[str, str]] = {}

    def add(offset: int, what: str, why: str) -> None:
        found[offset] = (what, why)

    for m in LITERAL_RE.finditer(text):
        add(m.start(), m.group(0), "colour literal")
    for value in VALUE_RE.finditer(text):
        for m in NAMED_RE.finditer(value.group(0)):
            add(value.start() + m.start(), m.group(0), "named colour")
    for m in TAILWIND_RE.finditer(text):
        add(m.start(), m.group(0), "Tailwind colour class")
    for m in SCHEME_RE.finditer(text):
        add(m.start(), m.group(0), "color-scheme outside theme.css")

    covered, empty = marked_lines(rel, raw)
    out = []
    for offset, (what, why) in sorted(found.items()):
        line = text.count("\n", 0, offset) + 1
        if why.startswith("color-scheme") or line not in covered:
            out.append((line, what, why))
    out += [(n, "theme-lint", "mark without saying what the data is") for n in empty]
    return sorted(out)


def scanned(rel: str) -> bool:
    """Whether a file's colours are checked."""
    if rel == THEME or rel in EXEMPT or not rel.startswith(WEB_SRC + "/"):
        return False
    return rel.endswith((".svelte", ".css")) or rel in TS_SCANNED


def tracked_files(root: Path) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True
    ).stdout.decode()
    return [p for p in out.split("\0") if p]


def run(root: Path, rels: list[str]) -> list[str]:
    """Findings as printable lines for the given repo-relative paths."""
    texts = {}
    for rel in sorted(rels):
        if not (rel.startswith(WEB_SRC + "/") and rel.endswith((".svelte", ".css", ".ts"))):
            continue
        path = root / rel
        if path.is_file():  # sparse checkout: tracked but absent on disk
            texts[rel] = path.read_text(encoding="utf-8", errors="replace")

    code = {rel: strip_comments(rel, raw) for rel, raw in texts.items()}
    tokens = {}
    for m in DEFINE_RE.finditer(code.get(THEME, "")):
        tokens.setdefault(m.group(1), code[THEME].count("\n", 0, m.start()) + 1)
    defined = {m.group(1) or m.group(2) for c in code.values() for m in DEFINE_RE.finditer(c)}

    lines = []
    used = set()
    for rel, text in code.items():
        if scanned(rel):
            lines += [f"{rel}:{n}: {what}  ({why})" for n, what, why in scan_text(rel, texts[rel])]
        if ".test." in rel:
            continue
        for m in USE_RE.finditer(text):
            name = m.group(1) or m.group(3) or m.group(4)
            used.add(name)
            # an undefined name with its own fallback is a knob, not a typo
            fallback = m.group(2) and not re.match(r"\s*(?:var\(|rgb|hsl|#)", text[m.end() :])
            if name not in defined and not fallback:
                n = text.count("\n", 0, m.start()) + 1
                lines.append(f"{rel}:{n}: {name}  (not defined)")
    lines += [
        f"{THEME}:{n}: {name}  (token never used)"
        for name, n in sorted(tokens.items(), key=lambda t: t[1])
        if name not in used
    ]
    return lines


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent
    found = run(root, tracked_files(root))
    if not found:
        return 0
    print("\n".join(found))
    print(
        f"lint_theme: interface colours live in {THEME}; name one with var(--km-...), add the "
        "token there, or mark a data colour with `theme-lint: data colour (what)`.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
