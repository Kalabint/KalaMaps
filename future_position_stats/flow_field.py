"""km_h3_agg read layer for the path integrator: res-12 directional flow, loaded in res-8 tiles.

WHY TILES AND NOT A QUERY PER STEP. The integrator takes a ~25 m step and probes up to 13
candidate cells per step, so a 120 s path costs several hundred cell lookups. One query per
lookup is hopeless; one query per res-8 tile is not. A res-8 cell is ~460 m across, so a single
grid_disk(1) load (7 tiles, ~1.4 km of margin) usually covers a whole 120 s path and a fast one
triggers a second load.

WHY A TILE IS A KEY RANGE. The res-12 children of a res-8 tile share the tile's high bits, so
they form one contiguous h3_index range, and km_h3_agg_pkey (h3_index, hour_of_day,
direction_bin) reads a tile as one index range in cell order. On 40 tiles with their ring on the
dev table this returned the same rows as the hour-index read (hour_of_day = ANY(all 24) on
idx_km_h3_agg_hour_r8) in 872 ms against 1,095 ms, with no extra index.

WHY IT IS CACHED IN-PROCESS. The client re-polls every 50 m of device movement along the same
road, so consecutive requests want the same tiles -- one device driving costs one load, not one
per poll. A load queries only the tiles of the disk that are not cached. TTL is generous on
purpose: a steering field minutes stale is indistinguishable from a fresh one. Every gunicorn
worker holds its own caches, so both are bounded by the rows they hold (_Cache).

WHY STEERING IS HOUR-BLIND BUT SPEED IS NOT. Road geometry does not change by hour; congestion
does. One query returns both an all-hours directional vector (dense, for steering) and an
hour-windowed speed (time-aware, for pace), so widening the steering field costs nothing in
time-awareness.

direction_bin is the statistics' bin (km_dir_bins, dir_bins.py): a sector of the bearing between
consecutive fixes, NOT the device-reported `course` column (about 22% of moving fixes report
course=0 as a default). The bins come from each cell's own geometry and an id names a direction
only within its cell, so sectors are chosen per cell by the bins' centres, which the tile rows
carry.
"""

import math
import threading
import time
from collections import OrderedDict

import dir_bins
import h3
from h3_utils import circ_diff
from path_integrator import QMIN_N

# The comment column is the point here: this block is read down, not across.
# fmt: off
TILE_RES = 8
CELL_RES = 12          # the ingestor's cell resolution (km_h3_agg.h3_index)
TTL_S = 900.0          # a steering field this stale is indistinguishable from fresh
# Rows held per process. A tile holds from none to thousands of rows, so a count of entries bounds
# nothing. One drive of 20 min needed at most 63k tile rows and 67k decile rows (29 drives).
TILE_ROWS = 150_000    # about 55 MB
CELL_ROWS = 100_000    # about 60 MB
N_HOUR_FLOOR = 20      # below this the hour-windowed speed is noise, fall back to all hours
MAX_S_PER_FIX = 2.0    # t/n above this means the cell's speed is standing time, not travel
# fmt: on

_SQL = """
WITH g AS (
SELECT h3_index,
       direction_bin,
       sum(n)::bigint                                        AS n_all,
       sum(t)                                                AS t_all,
       sum(sum_speed)                                        AS ss_all,
       sum(sum_cos)                                          AS sum_cos,
       sum(sum_sin)                                          AS sum_sin,
       sum(n) FILTER (WHERE hour_of_day = ANY(%(hw)s))::bigint AS n_h,
       sum(t) FILTER (WHERE hour_of_day = ANY(%(hw)s))         AS t_h,
       sum(sum_speed) FILTER (WHERE hour_of_day = ANY(%(hw)s)) AS ss_h
FROM km_h3_agg
WHERE {ranges}
GROUP BY h3_index, direction_bin
),
-- each cell's bin centres, worked out once per cell
b AS MATERIALIZED (SELECT c.h3_index, x.bin, x.centre
                     FROM (SELECT DISTINCT h3_index FROM g) c, LATERAL km_dir_bins(c.h3_index::h3index) x)
SELECT g.*, b.centre FROM g JOIN b ON b.h3_index = g.h3_index AND b.bin = g.direction_bin
"""

# Speed deciles per (cell, direction_bin, hour) from the table's own time-weighted speed t-digests.
# tdigest_percentile is an aggregate here, so the GROUP BY makes it one result per row.
_DECILE_SQL = """
SELECT h3_index, direction_bin, hour_of_day, n,
       tdigest_percentile(t_digest_state, ARRAY[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9]::float8[])
FROM km_h3_agg
WHERE h3_index = ANY(%(cells)s)
GROUP BY h3_index, direction_bin, hour_of_day, n
"""


def _child_range(tile):
    """First and last h3_index at CELL_RES under a tile. The child digits sit below the tile's
    digits, so all children lie in this range; indexes in it that are not children (digit 7) do not
    occur in km_h3_agg."""
    v = h3.str_to_int(tile)
    res = (v >> 52) & 0xF
    lo = hi = (v & ~(0xF << 52)) | (CELL_RES << 52)
    for r in range(res + 1, CELL_RES + 1):
        sh = (15 - r) * 3
        lo &= ~(7 << sh)
        hi = (hi & ~(7 << sh)) | (6 << sh)
    return lo, hi


def _tile_sql(tiles):
    """The tile query for some tiles and its parameters: one primary-key range per tile. The
    bounds are bound per range rather than passed as an array: with arrays joined through unnest
    the planner estimated millions of rows and spent ~140 ms in JIT compilation."""
    params, ranges = {}, []
    for i, t in enumerate(tiles):
        params[f"lo{i}"], params[f"hi{i}"] = _child_range(t)
        ranges.append(f"h3_index BETWEEN %(lo{i})s AND %(hi{i})s")
    return _SQL.replace("{ranges}", " OR ".join(ranges)), params


class _Cache:
    """Entries (expires_at, rows, ...) in the order they were put, which with one TTL is the order
    they expire. A put drops the expired ones, then the oldest until the rows held fit max_rows; the
    entry just put always stays. An entry weighs its rows plus one, so empty ones are bounded too.
    """

    def __init__(self, max_rows):
        self.max_rows = max_rows
        self.rows = 0
        self._entries = OrderedDict()

    def __len__(self):
        return len(self._entries)

    def __getitem__(self, key):
        return self._entries[key]

    def get(self, key, default=None):
        return self._entries.get(key, default)

    def __setitem__(self, key, entry):
        old = self._entries.pop(key, None)
        if old:
            self.rows -= 1 + len(old[1])
        self._entries[key] = entry
        self.rows += 1 + len(entry[1])
        now = time.monotonic()
        while len(self._entries) > 1:
            oldest = next(iter(self._entries.values()))
            if oldest[0] > now and self.rows <= self.max_rows:
                break
            self.rows -= 1 + len(self._entries.popitem(last=False)[1][1])

    def clear(self):
        self._entries.clear()
        self.rows = 0


_lock = threading.Lock()
# (tile_int, hour) -> (expires_at, {(cell,dir): row})
_cache = _Cache(TILE_ROWS)
# cell_int -> (expires_at, {(direction, hour): (n, deciles)}, bins); {} = cell has no rows
_dcache = _Cache(CELL_ROWS)


def _dwell_speed(n_all, t_all, ss_all, n_h, t_h, ss_h):
    """Dwell-weighted mean km/h, or None when the pace on offer is not travel.

    km_h3_agg weights speed by t = DWELL SECONDS, which includes standing time: a parking cell
    reaches t of order 1e6 s and its mean (and its t-digest percentiles, weighted the same way)
    collapse to ~0. Measured against true moving speed from km_positions, binned by t/n:

        t/n  <1s   1-2s   2-4s   4-8s   8-20s   >=20s
        agg/true  0.99   0.86   0.62   0.55   0.44    0.35     (n=3425 cells)

    So below MAX_S_PER_FIX the column is trustworthy and above it it is not. Returning None
    there makes the integrator hold its current speed rather than be told a road is a car park.

    A CONFIDENT HOUR WINDOW IS FINAL -- it never defers to all-hours. Falling through looked
    harmless, but the only way to reach it is high dwell NOW over low dwell historically: a
    genuinely stationary cell (car park) is stationary in every hour and fails the all-hours
    gate too. So the fall-through fired precisely on cells that are slower than they usually
    are -- congestion, a queue at a light -- and answered with the free-flowing historical
    mean. Holding the device's own speed is the safer read of a cell we can see has changed.

    Dwell-weighted mean rather than a t-digest p50: on held-out trips in two regions the two
    are within noise (and disagree in sign), and the mean is already a column.
    """
    n_h, t_h = n_h or 0, t_h or 0.0
    if n_h >= N_HOUR_FLOOR:
        return (ss_h or 0.0) / t_h if 0 < t_h <= n_h * MAX_S_PER_FIX else None
    n_all, t_all = n_all or 0, t_all or 0.0
    if 0 < t_all <= n_all * MAX_S_PER_FIX:
        return (ss_all or 0.0) / t_all
    return None


class H3FlowField:
    """Per-request field view. Tiles are shared process-wide; the cursor is not."""

    def __init__(self, cur, hour):
        self.cur = cur
        self.hour = hour
        self.hw_hours = [(hour - 1) % 24, hour, (hour + 1) % 24]
        self.loaded = set()
        self.rows = {}  # (cell, bin) -> (n_all, t_all, ss_all, sum_cos, sum_sin, n_h, t_h, ss_h, centre)
        self.centres = {}  # cell -> {bin: centre} of the bins it has rows in
        self.tiles_loaded = 0

    def _add(self, rows):
        self.rows.update(rows)
        for (cell, b), rec in rows.items():
            self.centres.setdefault(cell, {})[b] = rec[8]

    def _sectors(self, cell, heading, half_width):
        """The cell's bins (with rows) whose centre lies within half_width of heading."""
        return [
            b for b, c in self.centres.get(cell, {}).items() if circ_diff(heading, c) <= half_width
        ]

    def prefetch_deciles(self, cells):
        """Load the decile rows of res-12 cells (ints) not yet cached, in one query."""
        now = time.monotonic()
        with _lock:
            todo = sorted({c for c in cells if (_dcache.get(c) or (0,))[0] <= now})
        if not todo:
            return
        self.cur.execute(_DECILE_SQL, {"cells": todo})
        got = {c: {} for c in todo}
        for r in self.cur.fetchall():
            got[int(r[0])][(int(r[1]), int(r[2]))] = (int(r[3]), [float(x) for x in r[4]])
        bins = dir_bins.fetch(self.cur, [h3.int_to_str(c) for c in todo])
        exp = time.monotonic() + TTL_S
        with _lock:
            for c, rows in got.items():
                _dcache[c] = (exp, rows, bins.get(h3.int_to_str(c), []))

    def ladder(self, lat, lon, heading):
        """Nine speed deciles (q10..q90, km/h) for the cell, heading and this UTC hour, or None.

        Rows are pooled weighted by passes n, widening until QMIN_N passes: the hour alone, then
        hour-1..hour+1, then all hours; within each, the heading's sector alone, then with its two
        neighbours in the cell's own bins. The pool is the n-weighted average of the rows' deciles.
        """
        cell = int(h3.latlng_to_cell(lat, lon, CELL_RES), 16)
        self.prefetch_deciles([cell])
        # another request's thread may have evicted the entry since the prefetch
        _exp, rows, bins = _dcache.get(cell, (0.0, {}, []))
        if not bins:
            return None
        s = dir_bins.nearest(heading, bins)[0]
        for hrs in ((self.hour,), tuple(self.hw_hours), tuple(range(24))):
            for secs in ((s,), (s, *dir_bins.neighbours(s, bins))):
                pool = [rows[(x, h)] for x in secs for h in hrs if (x, h) in rows]
                tot = sum(r[0] for r in pool)
                if tot >= QMIN_N:
                    return [sum(r[0] * r[1][k] for r in pool) / tot for k in range(9)]
        return None

    def _ensure(self, cell_str):
        tile = h3.cell_to_parent(cell_str, TILE_RES)
        if tile in self.loaded:
            return
        key = (tile, self.hour)
        now = time.monotonic()
        with _lock:
            hit = _cache.get(key)
            if hit and hit[0] > now:
                self._add(hit[1])
                self.loaded.add(tile)
                return

        # Load the tile plus its ring so the walk does not re-query at every tile boundary; ring
        # tiles still in the cache come from it and are not queried again.
        disk = [t for t in h3.grid_disk(tile, 1)]
        missing = []
        with _lock:
            for t in disk:
                hit = _cache.get((t, self.hour))
                if hit and hit[0] > now:
                    self._add(hit[1])
                else:
                    missing.append(t)
        sql, params = _tile_sql(missing)
        params["hw"] = self.hw_hours
        self.cur.execute(sql, params)
        # Rows must be filed under the tile that OWNS them. Caching the whole disk's rows under
        # the centre tile and an empty dict under its neighbours made every neighbour a cached
        # miss, so a walk crossing a tile boundary lost the field and gave up.
        by_tile = {t: {} for t in missing}
        got = {}
        for r in self.cur.fetchall():
            cell = int(r[0])
            rec = r[2:]
            owner = h3.cell_to_parent(h3.int_to_str(cell), TILE_RES)
            by_tile.setdefault(owner, {})[(cell, int(r[1]))] = rec
            got[(cell, int(r[1]))] = rec
        self.tiles_loaded += len(missing)
        exp = time.monotonic() + TTL_S
        with _lock:
            for t, rows in by_tile.items():
                # empty tiles are cached too: that is what stops an off-network probe re-querying
                _cache[(t, self.hour)] = (exp, rows)
        self.loaded.update(disk)
        self._add(got)

    def _agg(self, lat, lon, heading, half_width):
        cs = h3.latlng_to_cell(lat, lon, 12)
        self._ensure(cs)
        cell = int(cs, 16)
        n_all = t_all = ss_all = sc = sn = 0.0
        n_h = t_h = ss_h = 0.0
        for s in self._sectors(cell, heading, half_width):
            r = self.rows[(cell, s)]
            n_all += r[0] or 0
            t_all += r[1] or 0.0
            ss_all += r[2] or 0.0
            sc += r[3] or 0.0
            sn += r[4] or 0.0
            n_h += r[5] or 0
            t_h += r[6] or 0.0
            ss_h += r[7] or 0.0
        return n_all, t_all, ss_all, sc, sn, n_h, t_h, ss_h

    def modes(self, lat, lon, bearing, half_width):
        """Per-direction-bin MODES of a cell, kept SEPARATE. One dict per populated bin.

        Summing every bin in the window merges distinct populations: measured in one region, 68
        res-12 cells hold two modes 60-150 deg apart whose mean speeds differ by >=35 km/h -- e.g. an
        83 km/h road and an 11 km/h side street 79 deg away, where the summed vector points at
        neither and carries a speed neither drives. That is what steered a fast path into a slow
        turn. Each mode carries its own heading and its own pace, so speed discriminates between
        them and momentum falls out of the data rather than needing a lateral-acceleration cap.

        `weight` is t (dwell seconds) so the caller normalises alignment the same way as flowvec.
        """
        cs = h3.latlng_to_cell(lat, lon, 12)
        self._ensure(cs)
        cell = int(cs, 16)
        out = []
        for s in self._sectors(cell, bearing, half_width):
            n_all, t_all, ss_all, sc, sn, n_h, t_h, ss_h, _centre = self.rows[(cell, s)]
            n_all = n_all or 0
            t_all = t_all or 0.0
            if n_all <= 0 or t_all <= 0:
                continue
            # per-bin pace under the same dwell gate speed() applies to the whole window
            spd = _dwell_speed(n_all, t_all, ss_all, n_h, t_h, ss_h)
            out.append(
                {
                    "sec": s,
                    "n": n_all,
                    "weight": t_all,
                    "sum_cos": sc or 0.0,
                    "sum_sin": sn or 0.0,
                    "mean_kmh": spd,
                }
            )
        return out

    def flowvec(self, lat, lon, bearing, half_width):
        """(sum_cos, sum_sin, n, weight). weight is t, the dwell seconds the sums are weighted by,
        so the caller can normalise the alignment instead of being dominated by standing time."""
        n_all, t_all, _, sc, sn, _, _, _ = self._agg(lat, lon, bearing, half_width)
        return sc, sn, n_all, t_all

    def speed(self, lat, lon, bearing, half_width):
        """Dwell-weighted mean km/h over the window, or None -- gate lives in _dwell_speed."""
        n_all, t_all, ss_all, _, _, n_h, t_h, ss_h = self._agg(lat, lon, bearing, half_width)
        return _dwell_speed(n_all, t_all, ss_all, n_h, t_h, ss_h)


def circ_mean_deg(sum_cos, sum_sin):
    if sum_cos == 0.0 and sum_sin == 0.0:
        return None
    return (math.degrees(math.atan2(sum_sin, sum_cos)) + 360) % 360
