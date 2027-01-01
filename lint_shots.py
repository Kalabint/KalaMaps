#!/usr/bin/env python3
"""Fail when a picture of the docs exists, or is committed, in one look alone.

Each picture in docs/screenshots is <id>.png dark and <id>-bright.png bright, of one size, both
committed together, and a <picture> of the README offers the two in that order.
"""

from __future__ import annotations

import re
import struct
import subprocess
import sys
import zlib
from itertools import accumulate
from pathlib import Path

SHOT_DIR = "docs/screenshots"
# Mean brightness of the top row, 0 to 255: above is a bright picture.
LIMIT = 130


def read_png(path: Path) -> tuple[tuple[int, int], float]:
    """Size of an 8 bit RGB(A) PNG without interlace, and the mean brightness of its top row."""
    data = path.read_bytes()
    width, height, depth, colour, _, _, interlace = struct.unpack(">IIBBBBB", data[16:29])
    assert depth == 8 and colour in (2, 6) and not interlace, f"{path}: unsupported PNG"
    bpp = 3 if colour == 2 else 4
    idat, pos = b"", 8
    while pos < len(data):
        length, name = struct.unpack(">I4s", data[pos : pos + 8])
        if name == b"IDAT":
            idat += data[pos + 8 : pos + 8 + length]
        pos += length + 12
    raw = zlib.decompressobj().decompress(idat, width * bpp + 1)
    kind, row = raw[0], raw[1:]
    # No row above the first: 2 is the plain bytes, 1 and 4 add the left byte, 3 half of it.
    step = {1: lambda a, x: x + a, 3: lambda a, x: x + a // 2, 4: lambda a, x: x + a}.get(kind)
    means = [
        accumulate(row[c::bpp], lambda a, x: step(a, x) & 255) if step else row[c::bpp]
        for c in range(3)
    ]
    return (width, height), sum(map(sum, means)) / (width * 3)


def check_pictures(root: Path, tracked: set[str]) -> list[str]:
    """Twin, size and look of every tracked picture."""
    found, sizes = [], {}
    for rel in sorted(tracked):
        ident = rel.removesuffix(".png").removesuffix("-bright")
        bright = rel.endswith("-bright.png")
        twin = f"{ident}.png" if bright else f"{ident}-bright.png"
        size, mean = read_png(root / rel)
        if twin not in tracked:
            found.append(f"{rel}: no {twin}")
        if (mean > LIMIT) != bright:
            found.append(f"{rel}: brightness {mean:.0f} does not fit the name")
        if sizes.setdefault(ident, size) != size:
            found.append(f"{ident}: the two differ in size")
    return found


def check_staged(staged: set[str]) -> list[str]:
    """Pairs of which the commit changes one picture only."""
    found = []
    for rel in sorted(staged):
        ident = rel.removesuffix(".png").removesuffix("-bright")
        if not {f"{ident}.png", f"{ident}-bright.png"} <= staged:
            found.append(f"{rel}: changed without its twin")
    return found


def check_readme(root: Path) -> list[str]:
    """<picture> blocks that do not offer <id>.png, then <id>-bright.png."""
    found = []
    text = (root / "README.md").read_text(encoding="utf-8")
    for block in re.findall(r"<picture>.*?</picture>", text, re.S):
        names = re.findall(rf"{SHOT_DIR}/([\w-]+)\.png", block)
        if names and names != [names[0], f"{names[0]}-bright"]:
            found.append(f"README.md: <picture> offers {', '.join(names)}, not <id>, <id>-bright")
    return found


def pictures(root: Path, *command: str) -> set[str]:
    """The pictures a git command lists."""
    # from the root: a commit in a linked worktree sets GIT_DIR (see lint.sh)
    argv = ["git", *command, "--", f"{SHOT_DIR}/*.png"]
    return set(subprocess.check_output(argv, cwd=root, text=True).splitlines())


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent
    found = (
        check_pictures(root, pictures(root, "ls-files"))
        # no renames, so that both names of a moved picture are listed
        + check_staged(pictures(root, "diff", "--cached", "--name-only", "--no-renames"))
        + check_readme(root)
    )
    if not found:
        return 0
    print("\n".join(found))
    print(
        "lint_shots: take both looks with kalaMaps_webservice/tests/ui/doc_shots.cjs, stage both.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
