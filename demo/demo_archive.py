"""The demo data as a ready archive: archive.xz, what make_archive.py writes and the loader's
"demo data" (loader/demo_import.py) lays on the calendar.

It holds the km_pruned rows of the four people for WEEKS calendar weeks. Times are
milliseconds of the local clock since the first week's Monday, as demo_people reads the
people files, so that the weeks can be laid to end with any week.

The taxis' loop is one block (demo_people.TAXI_LOOP), its times since the start of a round,
laid round after round over the last ring (TAXI_RING_MS), for each taxi by its shift.

The file is xz of text, in blocks of one week of one person, the newest week first, so that a
load has the newest tracks at once and holds one block at a time. A block is a line
"key<TAB>week<TAB>rows", then one line per column of COLUMNS, its values tab separated, empty
for NULL. t, lon and lat are differences to the row before, the first of a block to zero
(lon and lat in 1e-5 degrees). claimed is a bead's skipped_points. idsum stands for its
skipped_idsum (the sum of the ids of those fixes; an id is the epoch millisecond, minus it
for a fix of a file): the sum of how much later than the bead each of them is, so that it
moves with it.
"""

import lzma
from datetime import datetime, timedelta, timezone
from itertools import accumulate
from pathlib import Path

from demo_people import LOOP_MS, TAXI_RING_MS, TZ

FILE = Path(__file__).with_name("archive.xz")
WEEKS = 11  # ten weeks up to now need the running one besides
WEEK_MS = 7 * 86_400_000
DAYS_KEPT = 70
HOUR_MS = 3_600_000
COLUMNS = (
    "t",
    "lon",
    "lat",
    "speed",
    "course",
    "altitude",
    "accuracy",
    "attributes",
    "d_log2",
    "t_log2",
    "claimed",
    "idsum",
    "notes",
)


def write(path, blocks):
    """blocks: (key, week, {column: [text]}) in the order to be read, the columns as the
    file holds them."""
    with lzma.open(path, "wt", preset=9 | lzma.PRESET_EXTREME, newline="\n") as f:
        for key, week, columns in blocks:
            f.write(f"{key}\t{week}\t{len(columns['t'])}\n")
            for name in COLUMNS:
                f.write("\t".join(columns[name]) + "\n")


def read(path=FILE):
    """(key, week, {column: [text]}) of each block; t, lon and lat summed to whole numbers.
    week counts from the oldest, 0."""
    with lzma.open(path, "rt", newline="\n") as f:
        for head in f:
            key, week, _rows = head.rstrip("\n").split("\t")
            columns = {name: f.readline()[:-1].split("\t") for name in COLUMNS}
            for name in ("t", "lon", "lat"):
                columns[name] = list(accumulate(map(int, columns[name])))
            yield key, int(week), columns


def monday_of(now_ms):
    """The first Monday (naive local midnight) of weeks that end with the week of `now_ms`."""
    today = datetime.fromtimestamp(now_ms / 1000, TZ).date()
    monday = today - timedelta(days=today.weekday() + 7 * (WEEKS - 1))
    return datetime(monday.year, monday.month, monday.day)


def clock(monday):
    """Milliseconds since `monday` on the local clock -> epoch ms; None for a time the
    spring change skips. A time the autumn change has twice is the first of the two."""
    hours = {}  # hour since monday -> epoch ms of its start, None where the clock skips it

    def epoch(ms):
        hour, rest = divmod(ms, HOUR_MS)
        if hour not in hours:
            wall = monday + timedelta(hours=hour)
            at = wall.replace(tzinfo=TZ).astimezone(timezone.utc)
            kept = at.astimezone(TZ).replace(tzinfo=None) == wall
            hours[hour] = int(at.timestamp()) * 1000 if kept else None
        start = hours[hour]
        return None if start is None else start + rest

    return epoch


def sizes(path=FILE):
    """(key, week, rows) of each block, without reading its columns."""
    with lzma.open(path, "rt", newline="\n") as f:
        for head in f:
            key, week, rows = head.rstrip("\n").split("\t")
            for _ in COLUMNS:
                f.readline()
            yield key, int(week), int(rows)


def laid(columns, epoch, now_ms, days=DAYS_KEPT):
    """(row number, epoch ms) of a block's rows, those of the `days` days up to `now_ms`."""
    since = now_ms - days * 86_400_000
    for i, t in enumerate(columns["t"]):
        ms = epoch(t)
        if ms is not None and since <= ms <= now_ms:
            yield i, ms


def laid_loops(columns, now_ms, shift_s=0):
    """The taxis' block laid on every round of its loop in the last TAXI_RING_MS, for the
    taxi `shift_s` later: for each round, the newest first, the (row number, epoch ms) of
    its rows. A round with none of them in the window is an empty list. A row a whole ring
    old is left out: it is the one of now."""
    shift = shift_s * 1000
    since = now_ms - TAXI_RING_MS
    for turn in range((now_ms - shift) // LOOP_MS, (since - shift) // LOOP_MS - 1, -1):
        start = turn * LOOP_MS + shift
        yield [(i, start + t) for i, t in enumerate(columns["t"]) if since < start + t <= now_ms]
