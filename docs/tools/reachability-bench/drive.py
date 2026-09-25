"""Reachability flood benchmark: baseline (git HEAD) vs patched, plus the isolated
index-shape comparison. Emits docs/design/reachability-flood-bench.md and a PNG.

Run:  python3 /tmp/bench/drive.py
"""
import json, subprocess, datetime, pathlib, statistics

CONTAINER = "kalamaps-kalamaps_fuposta-1"
DB = ["docker", "exec", "-i", "kalamaps-kalamaps_postgis-1",
      "psql", "-U", "kalamaps_user", "-d", "kalamaps_db", "-At", "-F", "\t"]
ORIGINS = [("Bern", 46.9480, 7.4474), ("Zurich", 47.3769, 8.5417), ("Mountain valley", 0.0, 0.0)]
BUDGETS = [10, 20, 30, 45, 60]
CASES = [[n, la, lo, m] for (n, la, lo) in ORIGINS for m in BUDGETS]
OUT = pathlib.Path(__file__).resolve().parents[3] / "docs" / "design"


def run_variant(vdir):
    p = subprocess.run(
        ["docker", "exec", "-e", f"VARIANT_DIR={vdir}", CONTAINER,
         "python3", "/tmp/bench/runner.py", json.dumps(CASES)],
        capture_output=True, text=True, timeout=3600)
    if p.returncode:
        raise SystemExit(f"{vdir} failed:\n{p.stderr[-2000:]}")
    return [json.loads(l) for l in p.stdout.splitlines() if l.startswith("{")]


def sql_json(q):
    """psql emits a command tag per setup statement; the JSON payload starts at the first '['."""
    p = subprocess.run(DB, input=q, capture_output=True, text=True)
    lines = p.stdout.splitlines()
    start = next((i for i, l in enumerate(lines) if l.strip().startswith("[")), None)
    if start is None:
        raise SystemExit("no JSON in psql output:\n" + p.stdout[-2000:] + p.stderr[-2000:])
    return json.loads("\n".join(lines[start:]))


def index_variants():
    """Same rows, three index shapes, on the real table / an identical temp copy."""
    setup = """
    CREATE TEMP TABLE probe AS SELECT cell FROM km_h3_agg_all WHERE resolution=10
      ORDER BY random() LIMIT 1200;
    CREATE TEMP TABLE bd AS SELECT * FROM km_h3_agg_by_dir;
    CREATE UNIQUE INDEX bd_reordered ON bd (resolution, cell, direction_bin);
    VACUUM ANALYZE bd;
    """
    body = ("SELECT direction_bin, cell, n, sum_speed, t FROM {tbl} WHERE resolution=10 "
            "{extra} AND cell = ANY(ARRAY(SELECT cell FROM probe)) AND n>=3 AND sum_speed>0 "
            "AND sum_speed/NULLIF(t,0)<=400")
    plans = {
        "current: PK (resolution, direction_bin, cell)":
            body.format(tbl="km_h3_agg_by_dir", extra=""),
        "A: + direction_bin = ANY(ARRAY[0..11])  (shipped)":
            body.format(tbl="km_h3_agg_by_dir",
                        extra="AND direction_bin = ANY(ARRAY[0,1,2,3,4,5,6,7,8,9,10,11]::smallint[])"),
        "C: PK reordered to (resolution, cell, direction_bin)":
            body.format(tbl="bd", extra=""),
    }
    out = []
    for label, q in plans.items():
        # three runs, report the median, to take the first-touch page cache out of it
        times, rows, scan = [], None, ""
        for _ in range(3):
            plan = sql_json(setup + f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {q};")[0]
            times.append(plan["Execution Time"])
            node = plan["Plan"]
            rows = node.get("Actual Rows")
            scan = f'{node["Node Type"]} using {node.get("Index Name","?")}'
            buffers = sum(node.get(k, 0) for k in
                          ("Shared Hit Blocks", "Shared Read Blocks",
                           "Local Hit Blocks", "Local Read Blocks"))
        out.append((label, statistics.median(times), rows, buffers, scan))
    return out


cache = pathlib.Path("/tmp/bench/variants.json")
if cache.exists():
    base, patch = json.loads(cache.read_text())
else:
    base = run_variant("/tmp/bench/baseline")
    patch = run_variant("/tmp/bench/patched")
    cache.write_text(json.dumps([base, patch]))
idx = index_variants()

# ── correctness: is the baseline a truncated, cost-inflated subset? ──────────
corr = []
for b, p in zip(base, patch):
    bs, ps = set(b["cells"]), set(p["cells"])
    shared = bs & ps
    infl = [b["cells"][c] - p["cells"][c] for c in shared if b["cells"][c] > p["cells"][c] + 1e-9]
    corr.append({
        "origin": b["origin"], "minutes": b["minutes"],
        "base_cells": b["cell_count"], "patch_cells": p["cell_count"],
        "subset": bs <= ps, "lost_pct": 100 * (1 - len(bs) / max(len(ps), 1)),
        "inflated_pct": 100 * len(infl) / max(len(shared), 1),
        "median_inflation": statistics.median(infl) if infl else 0.0,
        "max_inflation": max(infl) if infl else 0.0,
    })

json.dump({"baseline": [{k: v for k, v in b.items() if k != "cells"} for b in base],
           "patched": [{k: v for k, v in p.items() if k != "cells"} for p in patch],
           "correctness": corr,
           "index": [{"label": l, "ms": m, "rows": r, "buffers": bu, "scan": s} for l, m, r, bu, s in idx]},
          open("/tmp/bench/results.json", "w"), indent=1)
print("cases:", len(base), "| results -> /tmp/bench/results.json")
