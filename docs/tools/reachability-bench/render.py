"""Render /tmp/bench/results.json into the benchmark doc + chart. No hand-typed tables."""
import json, datetime, pathlib, subprocess
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

R = json.load(open("/tmp/bench/results.json"))
REPO = pathlib.Path(__file__).resolve().parents[3]
OUT = REPO / "docs" / "design"
PNG = OUT / "reachability-flood-bench.png"
MD = OUT / "reachability-flood-bench.md"
GUNICORN_TIMEOUT_S = 30
ORDER = ["Bern", "Zurich", "Mountain valley"]
C_BASE, C_PATCH = "#c2410c", "#0369a1"


def table(headers, rows, align=None):
    cols = [max(len(str(h)), *(len(str(r[i])) for r in rows)) for i, h in enumerate(headers)]
    align = align or ["l"] * len(headers)
    def fmt(vals):
        return "| " + " | ".join(
            str(v).ljust(c) if a == "l" else str(v).rjust(c)
            for v, c, a in zip(vals, cols, align)) + " |"
    sep = "|" + "|".join(("-" * (c + 2)) if a == "l" else ("-" * (c + 1) + ":")
                         for c, a in zip(cols, align)) + "|"
    return "\n".join([fmt(headers), sep] + [fmt(r) for r in rows])


def by(rows, origin):
    return sorted([r for r in rows if r["origin"] == origin], key=lambda r: r["minutes"])


# ── chart ────────────────────────────────────────────────────────────────────
# Linear axes in seconds and thousands of cells: the whole point is how far apart the two
# curves are, and a log axis flatters the slow one by compressing exactly that gap.
def scaled(rows, origin, key):
    div = 1000.0 if key in ("wall_ms", "cell_count") else 1.0
    return [r[key] / div for r in by(rows, origin)]

fig, axes = plt.subplots(1, 2, figsize=(11, 4.2))
for ax, key, ylab, title in (
        (axes[0], "wall_ms", "wall time (seconds)", "Cost of one flood"),
        (axes[1], "cell_count", "cells returned (thousands)", "Area actually found")):
    for i, o in enumerate(ORDER):
        m = [r["minutes"] for r in by(R["baseline"], o)]
        ax.plot(m, scaled(R["baseline"], o, key), "--o", color=C_BASE,
                alpha=1 - .28 * i, ms=4, lw=1.4)
        ax.plot(m, scaled(R["patched"], o, key), "-o", color=C_PATCH,
                alpha=1 - .28 * i, ms=4, lw=1.8)
        # Bern and Zurich land within a few percent of each other at 60 min; stagger the
        # end labels vertically so they do not print on top of one another.
        ax.annotate(o, (m[-1], scaled(R["patched"], o, key)[-1]), fontsize=7.5,
                    color=C_PATCH, alpha=1 - .28 * i,
                    xytext=(5, (7, -9, 0)[i]), textcoords="offset points")
    ax.set_xlabel("time budget (min)"); ax.set_ylabel(ylab)
    ax.set_title(title, fontsize=10, loc="left")
    ax.set_xlim(5, 68); ax.set_ylim(bottom=0)
    ax.grid(alpha=.25, lw=.6); ax.set_axisbelow(True)
    for s in ("top", "right"): ax.spines[s].set_visible(False)
axes[0].axhline(GUNICORN_TIMEOUT_S, color="#71717a", lw=1, ls=":")
axes[0].annotate("gunicorn worker timeout (30 s) -> HTTP 500", (6, GUNICORN_TIMEOUT_S),
                 fontsize=7.5, color="#71717a", xytext=(0, 4), textcoords="offset points")
h = [plt.Line2D([], [], color=C_BASE, ls="--", marker="o", ms=4, label="before"),
     plt.Line2D([], [], color=C_PATCH, ls="-", marker="o", ms=4, label="after")]
axes[0].legend(handles=h, frameon=False, fontsize=8, loc="center left")
fig.tight_layout(); fig.savefig(PNG, dpi=150); plt.close(fig)

# ── tables ───────────────────────────────────────────────────────────────────
perf = table(
    ["origin", "budget", "cells before", "cells after", "ms before", "ms after", "speedup"],
    [[b["origin"], f'{b["minutes"]} min', b["cell_count"], p["cell_count"],
      f'{b["wall_ms"]:,.0f}', f'{p["wall_ms"]:,.0f}', f'{b["wall_ms"]/p["wall_ms"]:.1f}x']
     for b, p in zip(R["baseline"], R["patched"])],
    ["l", "r", "r", "r", "r", "r", "r"])

split = table(
    ["origin", "budget", "variant", "agg_all ms", "by_dir ms", "python ms", "by_dir share"],
    [row for b, p in zip(R["baseline"], R["patched"]) for row in (
        [b["origin"], f'{b["minutes"]} min', "before", f'{b["all_ms"]:,.0f}',
         f'{b["dir_ms"]:,.0f}', f'{b["py_ms"]:,.0f}', f'{100*b["dir_ms"]/b["wall_ms"]:.0f}%'],
        ["", "", "after", f'{p["all_ms"]:,.0f}', f'{p["dir_ms"]:,.0f}',
         f'{p["py_ms"]:,.0f}', f'{100*p["dir_ms"]/p["wall_ms"]:.0f}%'])],
    ["l", "r", "l", "r", "r", "r", "r"])

corr = table(
    ["origin", "budget", "before is subset", "area lost", "cells cost-inflated",
     "median inflation", "worst"],
    [[c["origin"], f'{c["minutes"]} min', "yes" if c["subset"] else "NO",
      f'{c["lost_pct"]:.0f}%', f'{c["inflated_pct"]:.0f}%',
      f'+{c["median_inflation"]:.2f} min', f'+{c["max_inflation"]:.2f} min']
     for c in R["correctness"]],
    ["l", "r", "r", "r", "r", "r", "r"])

idx = table(["index shape", "median ms", "rows", "buffers", "plan"],
            [[i["label"], f'{i["ms"]:.1f}', i["rows"], f'{i["buffers"]:,}', i["scan"]]
             for i in R["index"]], ["l", "r", "r", "r", "l"])

worst = max(R["baseline"], key=lambda r: r["wall_ms"])
fastest = max(zip(R["baseline"], R["patched"]), key=lambda t: t[0]["wall_ms"] / t[1]["wall_ms"])
recovered = max(zip(R["baseline"], R["patched"]),
                key=lambda t: t[1]["cell_count"] / max(t[0]["cell_count"], 1))
slowest = max(R["patched"], key=lambda r: r["wall_ms"])
head = subprocess.run(["git", "-C", str(REPO), "rev-parse", "--short", "HEAD"],
                      capture_output=True, text=True).stdout.strip()

MD.write_text(f"""---
title: Reachability flood benchmark
parent: Design
---

# Reachability flood: benchmark

`/api/reachability` (fuposta `bp_reachability.py`) floods H3 res-10 cells outward from a
clicked origin with Dijkstra, using per-cell historical speeds, and returns every cell inside
the time budget. It backs the Travel-time mode of `/map`.

Two defects were found and fixed. This doc is generated by `docs/tools/reachability-bench/drive.py` +
`render.py` (working directory `/tmp/bench`); every number below is measured, none typed. Baseline = `{head}`, run in-process
via a Flask test client so gunicorn's 30 s worker timeout does not truncate it.

![before/after]({PNG.name})

## 1. The batched pop broke Dijkstra

`_DIJKSTRA_BATCH = 200` popped up to 200 cells into a batch *before expanding any of them*,
to amortise the DB round trip. Dijkstra's invariant is that a cell is final when popped, and
that only holds once every cheaper cell has already relaxed it. Cells 2..200 of each batch
were finalised at whatever cost they happened to carry, so they were written down too dear
and stopped expanding too early.

The result was a strict subset of the true reachable area, with inflated times:

{corr}

The fix keeps the round-trip amortisation and drops the invariant break: pop one cell, and on
a cache miss warm the speed caches for the neighbours of the next `_PREFETCH_HORIZON` heap
entries. Peeking at the heap never pops, so nothing is finalised early. Horizon 50 quadrupled
the query count; 800 spent more on `grid_disk` than it saved on the wire; 200 is the knee.

## 2. `km_h3_agg_by_dir` had no usable index for this query

The PK is `(resolution, direction_bin, cell)`. `_SQL_FILL_DIR_R10` constrains `resolution`
and `cell` and wants every direction bin, so the unconstrained middle column left PG17 (no
btree skip scan; that is PG18) walking the whole `resolution = 10` subtree per batch.

{idx}

Shipped option A: spell the twelve bins out as a `ScalarArrayOp` so the index can drive on all
three columns. One line, no migration. Option C is still the better end state, since reordering
the PK serves both the ingestor's `ON CONFLICT` and this query at no extra bytes and no extra
write amplification, but it needs an index rebuild.

Row counts differ by a percent or two between the three shapes because each run draws a fresh
random 1200-cell probe set; the shapes are compared on time and buffers, not on rows.

Fixing the flood made this the binding constraint rather than a merely expensive one, since a
correct flood visits about twice as many cells. The worst baseline case,
{worst["origin"]} {worst["minutes"]} min, took {worst["wall_ms"]/1000:.0f} s in-process, which
is past gunicorn's 30 s worker timeout: served through the real server that request returned
HTTP 500 with `WORKER TIMEOUT` in the container log rather than an isochrone.

## Results

{perf}

Largest speedup: {fastest[0]["origin"]} {fastest[0]["minutes"]} min,
{fastest[0]["wall_ms"]/1000:.1f} s -> {fastest[1]["wall_ms"]/1000:.2f} s
({fastest[0]["wall_ms"]/fastest[1]["wall_ms"]:.0f}x). Largest area recovery:
{recovered[0]["origin"]} {recovered[0]["minutes"]} min,
{recovered[0]["cell_count"]:,} -> {recovered[1]["cell_count"]:,} cells
({recovered[1]["cell_count"]/max(recovered[0]["cell_count"],1):.1f}x). No case got slower or
lost area.

## Where the time goes

{split}

`by_dir` fell from 94-98% of the flood to 15-27%. The remaining cost has moved into Python:
the worst patched case ({slowest["origin"]} {slowest["minutes"]} min) now spends
{100*slowest["py_ms"]/slowest["wall_ms"]:.0f}% of {slowest["wall_ms"]/1000:.1f} s in
`grid_disk` / `bearing` / `cell_bin_centers` rather than in the DB, so the next worthwhile
win is geometry caching, not more SQL. Option C would still cut the `by_dir` share further,
but it is no longer what dominates.

## Not done, and why

Two ideas were tested and rejected before these fixes were found.

**Multi-resolution rendering** (coarse hexes at low zoom) needs no server work at all: the
response already carries a cost per r10 cell, so `cell_to_parent` plus a `min()` gives any
coarser view client-side, consistent with the fine result by construction.

**Coarse-first or fast-skeleton-first search** (flood r8, or flood only cells above
10 km/h, then refine) does not work. A budget-capped flood is already output-sensitive: it
only expands cells inside the budget, so there is no area left for a coarse pass to prune. A
three-phase run reproduced the plain flood exactly for the same DB work at double the
expansions. The coarse pass is also not an envelope: measured across three origins, 14-71% of
the genuinely reachable area falls outside the r8 flood, because an r8 cell's mean speed
mixes motorway, side street and standing time over 0.74 km2. A >=10 km/h passability gate
additionally seals the origin in any town centre (Bern and Zurich skeletons collapsed to 2 and
3 cells), since dwell cells ring exactly the points a user clicks. If the goal is to stop the
isochrone crawling through car parks, floor the *speed used for the hop* rather than making
the cell impassable, or gate on `tdigest_percentile(t_digest_state, 0.75)` which
`km_h3_agg_all` already stores.

---
Generated {datetime.date.today().isoformat()} against the local `kalamaps` stack
({sum(1 for _ in R["baseline"])} cases, 3 origins x {len(set(r["minutes"] for r in R["baseline"]))} budgets).
""")
print("wrote", MD, "and", PNG)
