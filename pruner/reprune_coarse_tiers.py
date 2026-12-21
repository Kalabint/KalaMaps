#!/usr/bin/env python3
"""Populate the four coarse tiers added by the LOD-ladder conversion kept (not run) at the end of pruner/migrations.sql.

The dither chain runs finest -> coarsest, each tier decimating the previous
survivor set, so inserting tiers ABOVE 1024 m leaves every set at 1024 m and
finer untouched. Only the rows already at d_log2 >= 10 need re-deciding: they
ARE the 1024 m survivor set, and the new thresholds continue the chain upward
from exactly there.

Run once, after that conversion:
    docker compose -f <compose> exec -T kalamaps_pruner python3 /app/reprune_coarse_tiers.py
or against a local DB with POSTGRES_* set.

Idempotent: it always rebuilds the whole d_log2 >= 10 band from the 1024 m set.
"""

import os
import sys

import psycopg2
import psycopg2.extras

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pruner_core import Point, _dither_decimate  # noqa: E402

# Coarse continuation of the ladder, fine -> coarse. 10 (1024 m) is the base:
# every row in the band starts there and each step promotes its survivors.
CHAIN = [(11, 2048.0), (12, 4096.0), (13, 8192.0), (14, 16384.0), (15, 32768.0)]

TIER_ROWS = [
    (15, 32768, 8192, 0),
    (14, 16384, 4096, 4),
    (13, 8192, 2048, 5),
    (12, 4096, 1024, 6),
    (11, 2048, 512, 7),
]


def connect():
    """Same env + defaults as pruner.connect — one owner for the credentials."""
    from pruner import KM_DB, PGHOST, PGPASS, PGPORT, PGUSER

    return psycopg2.connect(host=PGHOST, port=PGPORT, user=PGUSER, password=PGPASS, dbname=KM_DB)


def main():
    km = connect()
    km.autocommit = False
    with km.cursor() as cur:
        cur.execute(
            "SELECT server_id, deviceid, count(*) FROM km_pruned "
            "WHERE d_log2 >= 10 GROUP BY 1,2 ORDER BY 1,2"
        )
        devices = cur.fetchall()
    print(f"{len(devices)} device(s), {sum(d[2] for d in devices)} rows in the band")

    total = 0
    for server_id, deviceid, n in devices:
        with km.cursor() as cur:
            cur.execute(
                "SELECT id, EXTRACT(EPOCH FROM fixtime), ST_X(geom), ST_Y(geom) "
                "FROM km_pruned WHERE server_id=%s AND deviceid=%s AND d_log2 >= 10 "
                "ORDER BY fixtime",
                (server_id, deviceid),
            )
            pts = [
                Point(id=r[0], t=float(r[1]), lon=float(r[2]), lat=float(r[3]), speed=0.0)
                for r in cur.fetchall()
            ]

        level = {p.id: 10 for p in pts}
        cur_set = pts
        for log2_m, dist in CHAIN:
            cur_set = _dither_decimate(cur_set, dist)
            for p in cur_set:
                level[p.id] = log2_m

        rows = [(pid, lv) for pid, lv in level.items() if lv > 10]
        with km.cursor() as c2:
            # execute_values takes no trailing params after the VALUES list, so the
            # device predicate rides along in each tuple rather than as a bind.
            psycopg2.extras.execute_values(
                c2,
                "UPDATE km_pruned p SET d_log2 = v.lv "
                "FROM (VALUES %s) AS v(sid, did, id, lv) "
                "WHERE p.server_id = v.sid AND p.deviceid = v.did AND p.id = v.id",
                [(server_id, deviceid, pid, lv) for pid, lv in rows],
                template="(%s,%s::bigint,%s::bigint,%s::smallint)",
                page_size=5000,
            )
        km.commit()
        total += len(rows)
        print(f"  {server_id}/{deviceid}: {n} in band -> {len(rows)} promoted")

    with km.cursor() as cur:
        psycopg2.extras.execute_values(
            cur,
            "INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES %s "
            "ON CONFLICT (log2_m) DO UPDATE SET distance_m = EXCLUDED.distance_m, "
            "time_min = EXCLUDED.time_min, min_zoom = EXCLUDED.min_zoom",
            TIER_ROWS,
        )
        # 8192 m hands z0-4 back to the two new coarsest tiers.
        cur.execute("UPDATE km_tiers SET min_zoom = 5 WHERE log2_m = 13")
    km.commit()
    print(f"promoted {total} rows; km_tiers now carries the full 13-tier ladder")
    km.close()


if __name__ == "__main__":
    main()
