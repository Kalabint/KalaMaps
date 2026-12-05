import heapq
import time

import dir_bins
import h3
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from speed_lookup import _dir_speeds_for_cells, _speeds_for_cells

bp_reachability = Blueprint("bp_reachability", __name__)

FLOOD_FILL_RES = 10
MAX_FILL_CELLS = 100_000
# How far down the heap a frontier miss warms the speed caches, in heap entries.
_PREFETCH_HORIZON = 200


@bp_reachability.route("/reachability", methods=["GET"])
def reachability():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    minutes = request.args.get("minutes", type=float, default=20.0)

    if lat is None or lon is None:
        return jsonify({"error": "lat and lon are required"}), 400

    minutes = min(max(minutes, 1.0), 60.0)
    t_start = time.time()
    start_cell = h3.latlng_to_cell(lat, lon, FLOOD_FILL_RES)

    heap = [(0.0, start_cell)]
    visited = {}
    speed_cache = {}  # cell_str -> (speed_kmh, cv2) | None
    dir_cache = {}  # cell_str -> {dir_bin: (n, sum_speed, t)}; mean km/h = ss/t
    bins_cache = {}  # cell_str -> its direction bins (dir_bins.fetch), for cells with dir_cache

    with get_conn() as conn:
        while heap and len(visited) < MAX_FILL_CELLS:
            cost, cell = heapq.heappop(heap)
            if cell in visited:
                continue
            if cost > minutes:
                break  # min-heap: every entry left is dearer still

            neighbours = set(h3.grid_disk(cell, 1)) - {cell}
            if not neighbours <= speed_cache.keys():
                # Frontier miss: also warm the caches for the cheapest pending entries.
                # Peeking never pops, so no cell is finalised before the cells ahead of it
                # have relaxed it.
                wanted = set(neighbours)
                for _, pending in heap[:_PREFETCH_HORIZON]:
                    wanted |= set(h3.grid_disk(pending, 1))
                wanted -= speed_cache.keys()
                wanted_list = list(wanted)
                fetched = _speeds_for_cells(wanted_list, conn)
                # Only query directional speeds for cells that have all-dir data
                passable = [c for c in wanted_list if c in fetched]
                fetched_dir = _dir_speeds_for_cells(passable, conn) if passable else {}
                if fetched_dir:
                    with conn.cursor() as cur:
                        bins_cache.update(dir_bins.fetch(cur, list(fetched_dir)))
                for nb in wanted_list:
                    speed_cache[nb] = fetched.get(nb)  # None = wall
                    dir_cache[nb] = fetched_dir.get(nb, {})

            visited[cell] = cost
            clat, clon = h3.cell_to_latlng(cell)
            for nb in neighbours:
                if nb in visited:
                    continue
                if speed_cache.get(nb) is None:
                    continue  # wall
                nlat, nlon = h3.cell_to_latlng(nb)
                alldir_spd, cv2 = speed_cache[nb]
                nb_dir = dir_cache[nb]
                if nb_dir:
                    # the travel direction in nb's own bins
                    bearing = h3_utils.bearing(clat, clon, nlat, nlon)
                    pair = dir_bins.pair(bearing, bins_cache[nb])
                    bins = [nb_dir[b] for b in pair if b in nb_dir]
                    if bins:
                        # Time-weighted mean across the two bearing bins: Σss / Σt.
                        total_ss = sum(b[1] for b in bins)
                        total_t = sum(b[2] for b in bins)
                        base_spd = total_ss / total_t if total_t else alldir_spd
                    else:
                        base_spd = alldir_spd
                else:
                    base_spd = alldir_spd
                if not base_spd or base_spd <= 0:
                    continue  # zero-mean cell: no traversal evidence = wall
                # Jensen correction: E[t] ≥ dist/E[v]; penalty ∝ CV²
                speed_kmh = base_spd / (1.0 + min(cv2 or 0.0, 2.0))
                dist_m = h3_utils.haversine_m(clon, clat, nlon, nlat)
                new_cost = cost + (dist_m / 1000.0) / speed_kmh * 60.0
                if new_cost <= minutes:
                    heapq.heappush(heap, (new_cost, nb))

    elapsed_ms = (time.time() - t_start) * 1000
    return jsonify(
        {
            "origin_cell": start_cell,
            "max_minutes": minutes,
            "cell_count": len(visited),
            "elapsed_ms": round(elapsed_ms, 1),
            "cells": [{"h3_index": c, "minutes": round(v, 2)} for c, v in visited.items()],
        }
    )
