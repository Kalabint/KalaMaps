"""Run one reachability variant over the case grid; emit one JSON line per case.

Invoked as a subprocess per variant so the two `speed_lookup` / `bp_reachability`
module sets never share a sys.modules namespace.
"""
import json, os, sys, time

VARIANT = os.environ["VARIANT_DIR"]
sys.path.insert(0, VARIANT)
sys.path.append("/app")

import speed_lookup, bp_reachability  # noqa: E402
from flask import Flask  # noqa: E402

# Time the two DB lookups without touching the variant source.
_split = {"all_s": 0.0, "dir_s": 0.0, "all_q": 0, "dir_q": 0}
_orig_all, _orig_dir = speed_lookup._speeds_for_cells, speed_lookup._dir_speeds_for_cells

def _timed_all(cells, conn):
    t = time.time()
    try:
        return _orig_all(cells, conn)
    finally:
        _split["all_s"] += time.time() - t; _split["all_q"] += 1

def _timed_dir(cells, conn):
    t = time.time()
    try:
        return _orig_dir(cells, conn)
    finally:
        _split["dir_s"] += time.time() - t; _split["dir_q"] += 1

speed_lookup._speeds_for_cells = _timed_all
speed_lookup._dir_speeds_for_cells = _timed_dir
bp_reachability._speeds_for_cells = _timed_all
bp_reachability._dir_speeds_for_cells = _timed_dir

app = Flask(__name__)
app.register_blueprint(bp_reachability.bp_reachability, url_prefix="/api")
client = app.test_client()

CASES = json.loads(sys.argv[1])
for name, lat, lon, minutes in CASES:
    for k in _split: _split[k] = 0.0 if k.endswith("_s") else 0
    t = time.time()
    r = client.get(f"/api/reachability?lat={lat}&lon={lon}&minutes={minutes}")
    wall = time.time() - t
    d = r.get_json()
    cells = {c["h3_index"]: c["minutes"] for c in d["cells"]}
    print(json.dumps({
        "origin": name, "minutes": minutes, "status": r.status_code,
        "cell_count": len(cells), "wall_ms": wall * 1000,
        "all_ms": _split["all_s"] * 1000, "dir_ms": _split["dir_s"] * 1000,
        "py_ms": (wall - _split["all_s"] - _split["dir_s"]) * 1000,
        "all_q": _split["all_q"], "dir_q": _split["dir_q"],
        "cells": cells,
    }), flush=True)
