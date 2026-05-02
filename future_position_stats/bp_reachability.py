import heapq
import time

import h3
from flask import Blueprint, jsonify, request

import h3_utils
from db import get_conn
from speed_lookup import _speeds_for_cells

bp_reachability = Blueprint('bp_reachability', __name__)

FLOOD_FILL_RES  = 10
MAX_FILL_CELLS  = 100_000
_DIJKSTRA_BATCH = 200


@bp_reachability.route('/reachability', methods=['GET'])
def reachability():
    lat     = request.args.get('lat',     type=float)
    lon     = request.args.get('lon',     type=float)
    minutes = request.args.get('minutes', type=float, default=20.0)

    if lat is None or lon is None:
        return jsonify({'error': 'lat and lon are required'}), 400

    minutes    = min(max(minutes, 1.0), 60.0)
    t_start    = time.time()
    start_cell = h3.latlng_to_cell(lat, lon, FLOOD_FILL_RES)

    heap        = [(0.0, start_cell)]
    visited     = {}
    speed_cache = {}

    with get_conn() as conn:
        while heap and len(visited) < MAX_FILL_CELLS:
            batch:    list[tuple[float, str]] = []
            uncached: set[str]               = set()

            while heap and len(batch) < _DIJKSTRA_BATCH:
                cost, cell = heapq.heappop(heap)
                if cell in visited:
                    continue
                if cost > minutes:
                    heap.clear()
                    break
                batch.append((cost, cell))
                for nb in set(h3.grid_disk(cell, 1)) - {cell}:
                    if nb not in speed_cache:
                        uncached.add(nb)

            if uncached:
                fetched = _speeds_for_cells(list(uncached), conn)
                for nb in uncached:
                    speed_cache[nb] = fetched.get(nb)

            for cost, cell in batch:
                if cell in visited:
                    continue
                visited[cell] = cost
                clat, clon = h3.cell_to_latlng(cell)
                for nb in set(h3.grid_disk(cell, 1)) - {cell}:
                    if nb in visited:
                        continue
                    speed_kmh = speed_cache.get(nb)
                    if speed_kmh is None:
                        continue
                    nlat, nlon = h3.cell_to_latlng(nb)
                    dist_m   = h3_utils.haversine_m(clon, clat, nlon, nlat)
                    new_cost = cost + (dist_m / 1000.0) / speed_kmh * 60.0
                    if new_cost <= minutes:
                        heapq.heappush(heap, (new_cost, nb))

    elapsed_ms = (time.time() - t_start) * 1000
    return jsonify({
        'origin_cell': start_cell,
        'max_minutes': minutes,
        'cell_count':  len(visited),
        'elapsed_ms':  round(elapsed_ms, 1),
        'cells': [
            {'h3_index': c, 'minutes': round(v, 2)}
            for c, v in visited.items()
        ],
    })
