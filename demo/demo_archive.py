"""The demo data as a ready archive: archive.xz, what make_archive.py writes and the loader's
"demo data" (loader/demo_import.py) lays on the calendar.

It holds the km_pruned rows of the four people for WEEKS calendar weeks. Times are
milliseconds of the local clock since the first week's Monday, as demo_people reads the
people files, so that the weeks can be laid to end with any week.

The taxis' day is one block (demo_people.TAXI_DAY), its times since the midnight before it,
laid once on each of the last TAXI_DAYS days, for each taxi by its shift.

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

from demo_people import TAXI_DAYS, TZ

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


def laid_daily(columns, now_ms, shift_min=0):
    """The taxis' block laid on each day up to `now_ms`, every row `shift_min` later than the
    block says: for each day, today first, the (row number, epoch ms) of its rows. A day
    with none of them in the window is an empty list."""
    today = datetime.fromtimestamp(now_ms / 1000, TZ).date()
    columns = {"t": [t + shift_min * 60_000 for t in columns["t"]]}
    # one day more than asked: the block's day may run past midnight
    for back in range(TAXI_DAYS + 2):
        day = today - timedelta(days=back)
        epoch = clock(datetime(day.year, day.month, day.day))
        yield list(laid(columns, epoch, now_ms, TAXI_DAYS))
