"""Windowed despike must equal a single full-history pass.

`loader._despike_window` processes the pending queue in bounded row windows so a
cold full-history pass never materialises the whole table
in RAM. The claim that makes this safe: re-feeding a DESPIKE_LOOKBACK_S warm-up
before the frontier reconstructs the dwell machine's state, and an open excursion
at an (artificial) window boundary defers via unresolved_t0 — so the committed
verdict for every row equals what one despike(all) pass would commit.

This test mirrors the `_despike_window` loop in pure Python (no DB) and asserts,
on the real S1/S6/S3 corpus fixtures (which carry spikes that fall across the
window boundaries), that the windowed resolved set is identical to the single
pass — across several window sizes chosen to force >= 3 boundaries without
starving on the warm-up.
"""

import bisect
import json
import os
import sys
from datetime import datetime, timezone

import pytest

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

from despike import DPoint, despike  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "despike_corpus.json")

# Mirror the loader's constants (the live edge defer; irrelevant here because the
# corpus is old data under a far-future horizon, but kept identical for fidelity).
DEFER_MAX_S = 86400.0


def _epoch(ts_str):
    return datetime.fromisoformat(ts_str.strip()).replace(tzinfo=timezone.utc).timestamp()


def _load(name):
    if not os.path.exists(FIXTURE):
        pytest.skip(f"corpus fixture missing ({FIXTURE})")
    scenarios = json.load(open(FIXTURE, encoding="utf-8"))["scenarios"]
    if name not in scenarios:
        pytest.skip(f"scenario {name} not in corpus fixture")
    return [
        DPoint(r["id"], _epoch(r["fixtime"]), r["lon"], r["lat"], r["speed_kmh"], r["acc"])
        for r in scenarios[name]
    ]


def _windowed(pts, window_rows, lookback_s, horizon):
    """Pure-Python mirror of loader._despike_window's loop. Returns
    ({id: is_spike}, n_windows). Faithful to the SQL: frontier = max(id) among
    resolved; anchor = that row's t (or the min t when nothing is resolved);
    window = rows with t >= anchor - lookback, ordered (t, id), capped at
    window_rows; commit only id > frontier with t < cutoff; an open excursion at a
    truncated (full) window always defers."""
    by_id = {p.id: p for p in pts}
    ordered = sorted(pts, key=lambda p: (p.t, p.id))
    times = [p.t for p in ordered]
    resolved = {}
    n_windows = 0
    while True:
        if resolved:
            frontier = max(resolved)
            anchor = by_id[frontier].t
        else:
            frontier = 0
            anchor = ordered[0].t
        start = bisect.bisect_left(times, anchor - lookback_s)
        window = ordered[start : start + window_rows]
        if len(window) < 2:
            break
        res = despike(window)
        reason_by_id = {p.id: r for p, r in res.rejects}
        cutoff = horizon
        open_t0 = res.unresolved_t0
        truncated = len(window) >= window_rows
        if open_t0 is not None and (truncated or (horizon - open_t0) <= DEFER_MAX_S):
            cutoff = min(horizon, open_t0)
        newly = [p.id for p in window if p.id > frontier and p.t < cutoff]
        if not newly:
            break
        for pid in newly:
            resolved[pid] = pid in reason_by_id
        n_windows += 1
    return resolved, n_windows


@pytest.mark.parametrize("scenario", ["S1", "S6", "S3"])
def test_windowed_equals_single_pass(scenario):
    pts = _load(scenario)
    horizon = max(p.t for p in pts) + 10 * DEFER_MAX_S  # cold data: never the live edge

    # warm-up floor: the machine needs window_sec (900 s) of context, so use a
    # tight 1000 s lookback for the test and size windows above the densest
    # rows-per-lookback so every window makes interior progress (no starvation).
    lookback = 1000.0
    ts = sorted(p.t for p in pts)
    densest = max(bisect.bisect_right(ts, t + lookback) - i for i, t in enumerate(ts))

    ref, _ = _windowed(pts, len(pts) + 1, lookback, horizon)  # single pass
    assert ref, "single pass resolved nothing"

    sizes = [int(densest * 1.5), int(densest * 3), int(densest * 6)]
    sizes = sorted({s for s in sizes if s < len(pts)})
    assert sizes, "scenario too small to force multiple windows"

    exercised = 0
    for w in sizes:
        got, n_windows = _windowed(pts, w, lookback, horizon)
        assert got == ref, (
            f"{scenario}: windowed (rows={w}) diverged from single pass — "
            f"{len(set(got) ^ set(ref))} ids differ, "
            f"{sum(1 for k in got if k in ref and got[k] != ref[k])} verdicts flipped"
        )
        if n_windows >= 3:
            exercised += 1
    assert exercised >= 1, f"{scenario}: no window size produced >=3 windows (sizes={sizes})"
