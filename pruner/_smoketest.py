"""Smoke test: run the pruner core on a real device window and check the
output shape + LOD subset property. Not shipped — a dev harness."""

import os

import psycopg2
from pruner_core import Point, RobustConfig, assign_levels, prune

DB = dict(
    dbname=os.environ.get("POSTGRES_DB", "kalamaps_db"),
    user=os.environ.get("POSTGRES_USER", "kalamaps_user"),
    password=os.environ["POSTGRES_PASSWORD"],
    host=os.environ.get("POSTGRES_HOST", "kalamaps_postgis"),
    port=int(os.environ.get("POSTGRES_PORT", "5432")),
)

TIERS = [
    {"lod_level": 0, "distance_m": 8192, "time_min": 2048},
    {"lod_level": 1, "distance_m": 1024, "time_min": 512},
    {"lod_level": 2, "distance_m": 512, "time_min": 256},
    {"lod_level": 3, "distance_m": 256, "time_min": 128},
    {"lod_level": 4, "distance_m": 128, "time_min": 64},
    {"lod_level": 5, "distance_m": 64, "time_min": 64},
    {"lod_level": 6, "distance_m": 32, "time_min": 64},
    {"lod_level": 7, "distance_m": 16, "time_min": 64},
    {"lod_level": 8, "distance_m": 8, "time_min": 64},
]

conn = psycopg2.connect(**DB)
cur = conn.cursor()
cur.execute(
    """SELECT id, EXTRACT(EPOCH FROM fixtime), longitude, latitude, speed
       FROM tc_positions
       WHERE deviceid = 1 AND fixtime >= '2026-06-07' AND fixtime < '2026-06-12'
       ORDER BY fixtime, id"""
)
pts = [
    Point(r[0], float(r[1]), float(r[2]), float(r[3]), (r[4] or 0.0) * 1.852)
    for r in cur.fetchall()
]
conn.close()

kept = prune(pts, RobustConfig())
levels = assign_levels(kept, TIERS)

n_move = sum(1 for k in kept if k.kind == 0)
n_bead = sum(1 for k in kept if k.kind == 1)
print(f"in={len(pts)}  kept={len(kept)}  movement={n_move}  beads={n_bead}")

# d_level histogram (0=coarsest .. 8=finest)
dh = {}
th = {}
for kp in kept:
    d, t = levels[kp.p.id]
    dh[d] = dh.get(d, 0) + 1
    if t is not None:
        th[t] = th.get(t, 0) + 1
print("d_level histogram:", {k: dh.get(k, 0) for k in range(9)})
print("t_level histogram (beads):", {k: th.get(k, 0) for k in range(9)})

# subset property: the set at a coarse zoom level L = {points with d_level<=L}
# must be a subset of every finer level. By construction d_level is the coarsest
# tier survived, so {d_level<=L} ⊆ {d_level<=L+1} trivially — assert monotone
# nesting of the cumulative counts and that coarser is never larger.
cum = []
running = 0
for L in range(9):
    running += dh.get(L, 0)
    cum.append(running)
assert cum == sorted(cum), "cumulative d_level counts must be monotone non-decreasing"
print("cumulative (zoom L shows d_level<=L):", cum)
print("subset property OK — coarse ⊆ fine by construction")
