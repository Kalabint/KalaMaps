"""Regression test for the loader's vendored despike pre-pass.

Reads a frozen extract of the scenario corpus (S1..S6) from fixtures/, with
fixtime interpreted as UTC epoch.

Pinned facit:
  S1 — 1607 in, 1328 kept; >150 m from the stationary truth 263 -> 0;
       max excursion 34,368 m -> 129 m.
  S6 — 0 kept inside the fooled-spike window 10:35:21-10:39:43 UTC
       (194 acc + 2 snap rejected of 196 in-window fixes).
  S3 — the circuit is untouched (kept in the circuit bbox stays ~ raw).

A second test guards against the copy silently diverging from a reference
implementation, when one is given.
"""

import ast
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
    assert round(kept_max) == 129, "S1 max excursion after despike must collapse to ~129 m"
    assert len(res.kept) == 1328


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
    """S3: the circuit is data the despike must leave essentially intact."""
    pts = _load_scenario("S3")
    assert len(pts) == 6217  # corpus integrity

    res = despike(pts, DespikeConfig())

    circ_raw = _circ_count(pts)
    circ_kept = _circ_count(res.kept)

    assert circ_raw == 6217
    # The circuit must not be gutted: only a handful of jitter fixes drop.
    assert circ_kept == 6206
    assert dict(res.reject_counts()) == {"drift": 11}


# --------------------------------------------------------------------------- #
# Drift guard: the vendored copy must stay algorithmically identical to the    #
# reference source, save for the two documented, intended additions.           #
# --------------------------------------------------------------------------- #

# Drift guard against the reference source. Opt-in: runs only when REFERENCE_DESPIKE
# is set explicitly, e.g.
#   REFERENCE_DESPIKE=/path/to/despike.py pytest loader/tests/test_despike.py
# There is deliberately no default path: another checkout may hold any version of
# the file, which would make the result depend on an unrelated directory.
REFERENCE_DESPIKE = os.environ.get("REFERENCE_DESPIKE")
LOADER_DESPIKE = os.path.join(LOADER_DIR, "despike.py")

# The loader header documents exactly two intentional deltas vs the reference
# copy: a vendor-provenance paragraph in the module docstring, and the
# DespikeResult.unresolved_t0 property (the "Service addition here").
SANCTIONED_ADDITIONS = {"unresolved_t0"}


def _strip_docstrings(tree):
    """Drop module/class/function docstrings so prose can't trip the diff."""
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = node.body
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
                and isinstance(body[0].value.value, str)
            ):
                node.body = body[1:]
    return tree


def _algorithmic_defs(path):
    """Map name -> normalised AST dump for every top-level def/class and method,
    minus docstrings."""
    with open(path, encoding="utf-8") as fh:
        tree = ast.parse(fh.read())
    _strip_docstrings(tree)
    out = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out[node.name] = ast.dump(node)
        elif isinstance(node, ast.ClassDef):
            # Compare the class "shell" (decorators, bases, non-method body such
            # as field declarations) separately from each method, so a single
            # added method does not mask a change to a sibling method.
            shell = ast.ClassDef(
                name=node.name,
                bases=node.bases,
                keywords=node.keywords,
                body=[
                    s
                    for s in node.body
                    if not isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef))
                ]
                or [ast.Pass()],
                decorator_list=node.decorator_list,
                type_params=getattr(node, "type_params", []),
            )
            out[node.name] = ast.dump(shell)
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    out[f"{node.name}.{sub.name}"] = ast.dump(sub)
    return out


def test_vendored_copy_has_not_drifted():
    """Every reference algorithm node must appear verbatim in the loader copy;
    the loader may only add the sanctioned extras."""
    if not REFERENCE_DESPIKE:
        pytest.skip("drift check is opt-in: set REFERENCE_DESPIKE=/path/to/despike.py")
    if not os.path.exists(REFERENCE_DESPIKE):
        pytest.fail(f"REFERENCE_DESPIKE is set but {REFERENCE_DESPIKE} does not exist")

    fw = _algorithmic_defs(REFERENCE_DESPIKE)
    ld = _algorithmic_defs(LOADER_DESPIKE)

    # 1. Nothing the reference defines may be missing from or changed in loader.
    for name, dump in fw.items():
        assert name in ld, f"loader despike dropped reference node {name!r}"
        assert ld[name] == dump, (
            f"loader despike diverged from reference on {name!r} "
            "(algorithm drift — re-vendor or update the test)"
        )

    # 2. The loader must not have grown unexpected extra nodes. The class node
    #    itself differs because it gained the sanctioned method, so compare the
    #    set of names rather than the DespikeResult class dump.
    extra = set(ld) - set(fw)
    sanctioned = SANCTIONED_ADDITIONS | {f"DespikeResult.{n}" for n in SANCTIONED_ADDITIONS}
    unexpected = extra - sanctioned
    assert not unexpected, f"loader despike grew unexpected nodes: {sorted(unexpected)}"
