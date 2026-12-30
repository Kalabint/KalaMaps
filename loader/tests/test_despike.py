"""Regression test for the loader's despike pre-pass on recorded tracks.

Reads a frozen extract of the scenario corpus (S1..S6) from fixtures/, with
fixtime interpreted as UTC epoch.

Pinned facit:
  S1 — 1607 in, 1314 kept; >150 m from the stationary truth 263 -> 0;
       max excursion 34,368 m -> 75 m.
  S6 — 0 kept inside the fooled-spike window 10:35:21-10:39:43 UTC
       (194 acc + 2 snap rejected of 196 in-window fixes).
  S3 — the circuit is untouched.
"""

import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone

import pytest

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

from despike import DespikeConfig, DPoint, _m, despike  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "despike_corpus.json")

# The stationary truth and the circuit bbox are read from the fixture's _meta
# (see _geom). The spike window is a time range, so it stays. All three come
# from the original run verbatim.
S6_SPIKE = (
    datetime(2025, 9, 24, 10, 35, 21, tzinfo=timezone.utc).timestamp(),
    datetime(2025, 9, 24, 10, 39, 43, tzinfo=timezone.utc).timestamp(),
)


def _epoch(ts_str):
    """Naive wall-clock string -> UTC epoch, matching the harness (container TZ=UTC)."""
    return datetime.fromisoformat(ts_str.strip()).replace(tzinfo=timezone.utc).timestamp()


def _corpus():
    if not os.path.exists(FIXTURE):
        pytest.skip(f"corpus fixture missing ({FIXTURE})")
    with open(FIXTURE, encoding="utf-8") as fh:
        return json.load(fh)


def _geom(key):
    """Read a real-coordinate constant from the fixture's _meta."""
    val = _corpus().get("_meta", {}).get(key)
    if val is None:
        pytest.skip(f"{key} missing from corpus fixture _meta; regenerate the fixture")
    return val


def _load_scenario(name):
    scenarios = _corpus()["scenarios"]
    if name not in scenarios:
        pytest.skip(f"scenario {name} not in corpus fixture")
    return [
        DPoint(r["id"], _epoch(r["fixtime"]), r["lon"], r["lat"], r["speed_kmh"], r["acc"])
        for r in scenarios[name]
    ]


def _truth_stats(pts):
    truth = _geom("s1_truth")
    ds = [_m(p.lat, p.lon, truth[0], truth[1]) for p in pts]
    return (sum(1 for d in ds if d > 150), max(ds) if ds else 0.0)


def _circ_count(pts):
    lat0, lat1, lon0, lon1 = _geom("s3_bbox")
    return sum(1 for p in pts if lat0 <= p.lat <= lat1 and lon0 <= p.lon <= lon1)


def test_s1_spikes_rejected():
    """S1: the >150 m stationary-truth excursions are despiked away."""
    pts = _load_scenario("S1")
    assert len(pts) == 1607  # corpus integrity

    res = despike(pts, DespikeConfig())

    raw_150, raw_max = _truth_stats(pts)
    kept_150, kept_max = _truth_stats(res.kept)

    assert raw_150 == 263, "raw corpus drifted: S1 should have 263 fixes >150 m"
    assert kept_150 == 0, "S1 spikes leaked: kept fixes >150 m must be 0"
    assert round(raw_max) == 34368
    assert round(kept_max) == 75, "S1 max excursion after despike must collapse to ~75 m"
    assert len(res.kept) == 1314


def test_s6_fooled_spike_window_keeps_nothing():
    """S6: the fooled spike window keeps 0 fixes (acc ceiling + snap reject them)."""
    pts = _load_scenario("S6")
    assert len(pts) == 1165  # corpus integrity

    res = despike(pts, DespikeConfig())

    lo, hi = S6_SPIKE
    kept_in = [p for p in res.kept if lo <= p.t <= hi]
    rej_in = Counter(reason for p, reason in res.rejects if lo <= p.t <= hi)
    n_in = sum(1 for p in pts if lo <= p.t <= hi)

    assert n_in == 196, "raw corpus drifted: S6 spike window should hold 196 fixes"
    assert len(kept_in) == 0, "S6 fooled spike leaked into kept output"
    assert dict(rej_in) == {"acc": 194, "snap": 2}


def test_s3_circuit_untouched():
    """S3: the circuit is data the despike must leave alone."""
    pts = _load_scenario("S3")
    assert len(pts) == 6217  # corpus integrity

    res = despike(pts, DespikeConfig())

    circ_raw = _circ_count(pts)
    circ_kept = _circ_count(res.kept)

    assert circ_raw == 6217
    assert circ_kept == 6217
    assert res.rejects == []
