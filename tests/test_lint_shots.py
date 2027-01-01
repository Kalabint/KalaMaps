"""lint_shots.py: one case per fault, and the clean one."""

import struct
import sys
import zlib
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import lint_shots as ls  # noqa: E402

MAP = "docs/screenshots/map.png"
MAP_BRIGHT = "docs/screenshots/map-bright.png"


def write(tmp_path, rel, grey, width=8, kind=0):
    """A grey picture whose top row is filtered with `kind`."""
    row = [grey] * (width * 3)
    left = [0] * 3 + row[:-3]
    sub = [
        (v - (a // 2 if kind == 3 else a if kind in (1, 4) else 0)) & 255 for v, a in zip(row, left)
    ]
    chunks = [
        (b"IHDR", struct.pack(">IIBBBBB", width, 2, 8, 2, 0, 0, 0)),
        (b"IDAT", zlib.compress(bytes([kind, *sub, 0, *row]))),
    ]
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + b"".join(struct.pack(">I4s", len(b), n) + b + bytes(4) for n, b in chunks)
    )
    return rel


@pytest.mark.parametrize("kind", range(5))
def test_top_row_of_every_filter(tmp_path, kind):
    write(tmp_path, MAP, 200, kind=kind)
    assert ls.read_png(tmp_path / MAP) == ((8, 2), 200)


def test_a_clean_pair_passes(tmp_path):
    both = {write(tmp_path, MAP, 40), write(tmp_path, MAP_BRIGHT, 230)}
    assert ls.check_pictures(tmp_path, both) + ls.check_staged(both) == []


def test_missing_twin(tmp_path):
    (found,) = ls.check_pictures(tmp_path, {write(tmp_path, MAP, 40)})
    assert "no docs/screenshots/map-bright.png" in found


def test_different_sizes(tmp_path):
    both = {write(tmp_path, MAP, 40), write(tmp_path, MAP_BRIGHT, 230, width=9)}
    (found,) = ls.check_pictures(tmp_path, both)
    assert "differ in size" in found


def test_wrong_look(tmp_path):
    both = {write(tmp_path, MAP, 230), write(tmp_path, MAP_BRIGHT, 230)}
    (found,) = ls.check_pictures(tmp_path, both)
    assert found.startswith(f"{MAP}: brightness 230")


def test_half_a_pair_staged():
    (found,) = ls.check_staged({MAP_BRIGHT})
    assert found.startswith(MAP_BRIGHT)


@pytest.mark.parametrize(
    "dark, image, faults",
    [(MAP, MAP_BRIGHT, 0), (MAP_BRIGHT, MAP, 1), (MAP, MAP, 1)],
)
def test_readme_sources(tmp_path, dark, image, faults):
    (tmp_path / "README.md").write_text(
        f'<picture>\n<source srcset="{dark}">\n<img src="{image}">\n</picture>\n'
    )
    assert len(ls.check_readme(tmp_path)) == faults
