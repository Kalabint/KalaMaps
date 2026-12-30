#!/usr/bin/env python3
"""The developer's end of the comments written in the app (table km_comments).

comments.py list                      open comments, one line each
comments.py show ID [FOLDER]          every field; writes the picture and the painted picture
comments.py answer ID "text" [--done] answer it, and mark it done
comments.py watch                     one line for every new comment, asked every 10 s

KM_PSQL is a psql command for kalamaps_db ending in -tAc, as the UI checks take it.
The painted picture is a PNG where ImageMagick (magick) is installed, else an SVG.
"""

from __future__ import annotations

import base64
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

FIELDS = """c.id, c.created_at AS at, u.username AS user, c.state, c.text, c.answer, c.page,
  c.app_version AS version, c.view_w, c.view_h, c.dpr, c.browser, c.theme,
  c.shot_w, c.shot_h, c.shot_type, c.strokes, c.log"""
SOURCE = "km_comments c JOIN km_users u ON u.id = c.user_id"
EXTENSIONS = {"image/webp": "webp", "image/jpeg": "jpg"}
WATCH_SECONDS = 10


def psql(query: str) -> str:
    command = os.environ.get("KM_PSQL")
    if not command:
        sys.exit("set KM_PSQL to a psql command for kalamaps_db ending in -tAc")
    run = subprocess.run([*shlex.split(command), query], capture_output=True, text=True)
    if run.returncode:
        sys.exit(run.stderr.strip() or f"psql ended with {run.returncode}")
    return run.stdout.strip()


def rows(where: str) -> list[dict]:
    return json.loads(
        psql(
            f"SELECT coalesce(json_agg(r ORDER BY r.id), '[]') FROM "
            f"(SELECT {FIELDS} FROM {SOURCE} WHERE {where}) r"
        )
    )


def sql_text(text: str) -> str:
    """A string literal that no content can break out of."""
    return f"convert_from(decode('{text.encode().hex()}', 'hex'), 'UTF8')"


def line(c: dict) -> str:
    said = " ".join(c["text"].split()) or "(paint only)"
    return f"#{c['id']} {c['at'][:16].replace('T', ' ')} {c['page']}  {said}"


def painted_svg(picture: bytes, kind: str, w: int, h: int, strokes: list) -> str:
    lines = "".join(
        f'<polyline points="{" ".join(f"{x * w:.1f},{y * h:.1f}" for x, y in s + s[-1:])}" '
        f'stroke="{colour}" stroke-width="{width}"/>'
        for s in strokes
        for colour, width in (("black", 9), ("white", 4.5))
    )
    data = base64.b64encode(picture).decode()
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}">'
        f'<image width="{w}" height="{h}" href="data:{kind};base64,{data}"/>'
        f'<g fill="none" stroke-linecap="round" stroke-linejoin="round">{lines}</g></svg>\n'
    )


def magick_draw(w: int, h: int, strokes: list) -> list[str]:
    args = ["-fill", "none"]
    for s in strokes:
        points = " ".join(f"{x * w:.1f},{y * h:.1f}" for x, y in s + s[-1:])
        for colour, width in (("black", "9"), ("white", "4.5")):
            args += ["-stroke", colour, "-strokewidth", width]
            args += ["-draw", f"stroke-linecap round stroke-linejoin round polyline {points}"]
    return args


def show(ident: int, folder: Path) -> None:
    found = rows(f"c.id = {ident}")
    if not found:
        sys.exit(f"no comment {ident}")
    c = found[0]
    for key, value in c.items():
        if key == "log":
            print("log:")
            for e in value:
                print(f"  {e['at']} {e['kind']}: {e['text']}")
        elif key == "strokes":
            print(f"strokes: {len(value)} lines")
        else:
            print(f"{key}: {value}")

    folder.mkdir(parents=True, exist_ok=True)
    w, h = c["shot_w"] or c["view_w"], c["shot_h"] or c["view_h"]
    kind = c["shot_type"] or "image/png"
    picture = b""
    if c["shot_type"]:
        picture = base64.b64decode(
            psql(f"SELECT encode(shot, 'base64') FROM km_comments WHERE id = {ident}")
        )
        shot = folder / f"comment-{ident}.{EXTENSIONS[kind]}"
        shot.write_bytes(picture)
        print(f"picture: {shot.resolve()}")
    else:
        print("picture: none, the screen could not be drawn")
    if not c["strokes"]:
        return
    magick = shutil.which("magick")
    if magick:
        out = folder / f"comment-{ident}-painted.png"
        base = [str(shot)] if picture else ["-size", f"{w}x{h}", "xc:gray50"]
        subprocess.run([magick, *base, *magick_draw(w, h, c["strokes"]), str(out)], check=True)
    else:
        out = folder / f"comment-{ident}-painted.svg"
        out.write_text(painted_svg(picture, kind, w, h, c["strokes"]))
    print(f"painted: {out.resolve()}")


def answer(ident: int, text: str, done: bool) -> None:
    if len(text) > 2000:
        sys.exit("an answer has at most 2000 characters")
    state = ", state = 'done'" if done else ""
    sql = f"UPDATE km_comments SET answer = {sql_text(text)}{state} WHERE id = {ident}"
    if not psql(f"WITH u AS ({sql} RETURNING id) SELECT id FROM u"):
        sys.exit(f"no comment {ident}")


def watch() -> None:
    last = int(psql("SELECT coalesce(max(id), 0) FROM km_comments"))
    while True:
        time.sleep(WATCH_SECONDS)
        for c in rows(f"c.id > {last}"):
            print(line(c), flush=True)
            last = c["id"]


def main(argv: list[str]) -> None:
    match argv:
        case ["list"]:
            for c in rows("c.state = 'open'"):
                print(line(c))
        case ["show", ident, *folder] if ident.isdigit() and len(folder) <= 1:
            show(int(ident), Path(folder[0] if folder else "."))
        case ["answer", ident, text, *done] if ident.isdigit() and done in ([], ["--done"]):
            answer(int(ident), text, bool(done))
        case ["watch"]:
            watch()
        case _:
            sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
