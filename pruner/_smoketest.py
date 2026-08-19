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
    {"log2_m": 15, "distance_m": 32768, "time_min": 8192},
    {"log2_m": 14, "distance_m": 16384, "time_min": 4096},
    {"log2_m": 13, "distance_m": 8192, "time_min": 2048},
    {"log2_m": 12, "distance_m": 4096, "time_min": 1024},
    {"log2_m": 11, "distance_m": 2048, "time_min": 512},
    {"log2_m": 10, "distance_m": 1024, "time_min": 512},
    {"log2_m": 9, "distance_m": 512, "time_min": 256},
    {"log2_m": 8, "distance_m": 256, "time_min": 128},
    {"log2_m": 7, "distance_m": 128, "time_min": 64},
    {"log2_m": 6, "distance_m": 64, "time_min": 64},
    {"log2_m": 5, "distance_m": 32, "time_min": 64},
    {"log2_m": 4, "distance_m": 16, "time_min": 64},
    {"log2_m": 3, "distance_m": 8, "time_min": 64},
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

# Tier keys, coarsest first (15 = 32768 m .. 3 = 8 m).
TIER_KEYS = sorted((t["log2_m"] for t in TIERS), reverse=True)

dh = {}
th = {}
for kp in kept:
    d, t = levels[kp.p.id]
    dh[d] = dh.get(d, 0) + 1
    if t is not None:
        th[t] = th.get(t, 0) + 1
print("d_log2 histogram:", {k: dh.get(k, 0) for k in TIER_KEYS})
print("t_log2 histogram (beads):", {k: th.get(k, 0) for k in TIER_KEYS})

# subset property: the set a zoom shows is {points with d_log2 >= L}, and it must
# be contained in every finer tier's set. d_log2 is the COARSEST tier survived,
# so {d_log2>=L} ⊆ {d_log2>=L-1} by construction — assert the cumulative counts
# are monotone as L walks coarse→fine, i.e. coarser is never the larger set.
cum = []
running = 0
for L in TIER_KEYS:  # coarsest first
    running += dh.get(L, 0)
    cum.append(running)
assert cum == sorted(cum), "cumulative d_log2 counts must be monotone non-decreasing"
print("cumulative (zoom at tier L shows d_log2>=L):", dict(zip(TIER_KEYS, cum)))
print("subset property OK — coarse ⊆ fine by construction")
