"""lint_theme.py: what it flags, what a data-colour mark covers, and which files it scans."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import lint_theme as lt  # noqa: E402

PAGE = "kalaMaps_webservice/src/lib/a.svelte"
SHEET = "kalaMaps_webservice/src/lib/a.css"
THEME = lt.THEME


def write(tmp_path, rel, body):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)
    return rel


def lines(tmp_path, rel, body):
    """The line number of every finding in one file."""
    return [int(f.split(":")[1]) for f in lt.run(tmp_path, [write(tmp_path, rel, body)])]


@pytest.mark.parametrize(
    "rule",
    [
        "a { color: #fff; }",
        "a { color: #1E1e1e; }",
        "a { color: #11223344; }",
        "a { background: rgb(1, 2, 3); }",
        "a { border: 1px solid rgba(1, 2, 3, 0.5); }",
        "a { color: hsl(1 2% 3%); }",
        "a { color: white; }",
        "a { border-top: 1px solid black; }",
        "a { background: linear-gradient(red, transparent); }",
        "a { color-scheme: dark; }",
    ],
)
def test_colour_in_a_sheet_is_flagged(tmp_path, rule):
    assert lines(tmp_path, SHEET, f"\n{rule}\n") == [2]


@pytest.mark.parametrize(
    "markup",
    [
        '<rect fill="#444" />',
        '<line stroke="red" />',
        '<i style="background:#3b82f6"></i>',
        '<i style:color="white"></i>',
        '<div class="h-px bg-neutral-700"></div>',
        '<div class="text-white"></div>',
        "<script>const c = '#3b82f6';</script>",
        "<style>a { color: #999; }</style>",
    ],
)
def test_colour_in_a_component_is_flagged(tmp_path, markup):
    assert lines(tmp_path, PAGE, markup) == [1]


@pytest.mark.parametrize(
    "text",
    [
        "a { color: transparent; border-color: currentColor; fill: inherit; }",
        "a { white-space: nowrap; }",
        "/* #fff, rgba(0, 0, 0, 1) and color-scheme in a comment */",
        "<!-- #fff -->",
        "// '#fff'",
        "{#each rows as row}{/each}",
        "<span>&#160;</span>",
        '<a href="#add-new">x</a>',
        '<i class="red-dot" data-tone="red"></i>',
    ],
)
def test_what_is_not_a_colour_passes(tmp_path, text):
    assert lines(tmp_path, PAGE, text) == []


def test_mark_covers_its_line_and_the_next(tmp_path):
    body = (
        "<script>\n"
        "const a = '#111111'; // theme-lint: data colour (track)\n"
        "// theme-lint: data colour (track)\n"
        "const b = '#222222';\n"
        "const c = '#333333';\n"
        "</script>\n"
    )
    assert lines(tmp_path, PAGE, "\n\n\n" + body) == [8]


def test_mark_covers_the_block_it_opens(tmp_path):
    css = (
        "a {}\nb {}\nc {}\n"
        "/* theme-lint: data colour (map marker) */\n"
        ".dot,\n.pin {\n  color: #111;\n  background: #222;\n}\n"
        ".panel { color: #333; }\n"
    )
    assert lines(tmp_path, SHEET, css) == [10]
    js = (
        "<script>\n\n\n// theme-lint: data colour (heat scale)\n"
        "const STOPS = [\n  '#111111',\n  '#222222'\n];\nconst x = '#333333';\n</script>\n"
    )
    assert lines(tmp_path, PAGE, js) == [9]


def test_mark_covers_the_element_it_stands_above(tmp_path):
    body = (
        "<p></p>\n<p></p>\n<p></p>\n"
        "<!-- theme-lint: data colour (speed scale) -->\n"
        '<div\n  class="bar"\n  on:click={() => go()}\n  style="background: #111111"\n>\n'
        '  <div style="color: #222222"></div>\n'
        "</div>\n"
        '<div style="color: #333333"></div>\n'
    )
    assert lines(tmp_path, PAGE, body) == [12]


def test_mark_at_the_top_covers_the_file(tmp_path):
    body = "/* theme-lint: data colour (gauges) */\n\n\n\n\n\na { color: #111; }\n"
    assert lines(tmp_path, SHEET, body) == []


def test_mark_does_not_allow_a_color_scheme(tmp_path):
    body = "/* theme-lint: data colour (x) */\na { color-scheme: dark; }\n"
    assert lines(tmp_path, SHEET, body) == [2]


@pytest.mark.parametrize("mark", ["theme-lint: data colour", "theme-lint: data colour ( )"])
def test_mark_without_the_data_is_a_finding_and_covers_nothing(tmp_path, mark):
    assert lines(tmp_path, SHEET, f"/* {mark} */\na {{ color: #111; }}\n") == [1, 2]


def test_tokens_must_be_defined_and_used(tmp_path):
    theme = write(
        tmp_path,
        THEME,
        ":root {\n  --km-a: #111;\n  --km-b: light-dark(#222, #333);\n  --km-c: #444;\n}\n",
    )
    page = write(
        tmp_path,
        PAGE,
        "<style>a { color: var(--km-a); fill: var(--km-nope); }</style>\n"
        "<script>paint(colour('--km-b'), colour('--km-typo'));</script>\n",
    )
    out = lt.run(tmp_path, [theme, page])
    assert [f.split("  ")[0] for f in out] == [
        f"{PAGE}:1: --km-nope",
        f"{PAGE}:2: --km-typo",
        f"{THEME}:4: --km-c",
    ]


def test_a_name_defined_elsewhere_or_with_a_fallback_passes(tmp_path):
    theme = write(tmp_path, THEME, ":root { --km-a: #111; }\n")
    page = write(
        tmp_path,
        PAGE,
        "<script>el.style.setProperty('--km-top', '1px');</script>\n"
        "<style>a { --km-r: 3px; border-radius: var(--km-r); top: var(--km-top);\n"
        "font-family: var(--km-mono, monospace); color: var(--km-a); }</style>\n",
    )
    assert lt.run(tmp_path, [theme, page]) == []
    write(tmp_path, PAGE, "<style>a { color: var(--km-gone, var(--km-a)); }</style>\n")
    assert len(lt.run(tmp_path, [theme, page])) == 1


def test_exempt_files_and_other_places_are_not_scanned(tmp_path):
    body = "<style>a { color: #111; }</style>\n"
    rels = list(lt.EXEMPT) + ["kalaMaps_webservice/src/lib/a.ts", "kalaMaps_webservice/b.svelte"]
    assert lt.run(tmp_path, [write(tmp_path, rel, body) for rel in rels]) == []


def test_tracked_but_absent_files_are_skipped(tmp_path):
    assert lt.run(tmp_path, [PAGE]) == []


def test_main_exit_codes(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(lt, "tracked_files", lambda root: [SHEET])
    write(tmp_path, SHEET, "a { color: inherit; }\n")
    assert lt.main(["x", str(tmp_path)]) == 0
    assert capsys.readouterr().out == ""
    write(tmp_path, SHEET, "a { color: #111; }\n")
    assert lt.main(["x", str(tmp_path)]) == 1
    cap = capsys.readouterr()
    assert f"{SHEET}:1: #111" in cap.out
    assert "theme.css" in cap.err
