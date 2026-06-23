from datetime import datetime

import h3
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from stats import (
    _COLS_A,
    H3_RES,
    MAX_STEPS,
    TIER_LABELS,
    TIME_STEP_S,
    _params_mode_a,
    derive_stats,
    get_mode,
    sql_mode_a,
)

bp_predict_path = Blueprint("bp_predict_path", __name__)


@bp_predict_path.route("/predict-path", methods=["GET"])
def predict_path():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    course = request.args.get("course", type=float, default=0.0)
    steps = min(request.args.get("steps", type=int, default=12), MAX_STEPS)

    if lat is None or lon is None:
        return jsonify({"error": "lat and lon are required"}), 400

    now = datetime.now()
    time_bin = now.weekday() * 24 + now.hour
    current_hour = now.hour

    segments = []
    with get_conn() as conn:
        mode = get_mode(conn)
        sql = sql_mode_a(mode)
        cur = conn.cursor()
        try:
            for _ in range(steps):
                cell_str = h3.latlng_to_cell(lat, lon, H3_RES)
                h3_int = int(cell_str, 16)
                nbr_ints = h3_utils.neighbor_ints(cell_str)

                centers = h3_utils.cell_bin_centers(cell_str)
                cur_a, cur_b = h3_utils.bin_pair(course, centers)
                bin_bearing = centers[cur_a]

                nxt_str = h3_utils.next_cell(cell_str, course)
                nxt_int = int(nxt_str, 16)
                nxt_nbrs = h3_utils.neighbor_ints(nxt_str)
                nxt_bins = h3_utils.cell_bin_centers(nxt_str)
                nxt_a, nxt_b = h3_utils.bin_pair(course, nxt_bins)

                params = _params_mode_a(
                    h3_int,
                    nbr_ints,
                    time_bin,
                    current_hour,
                    cur_a,
                    cur_b,
                    nxt_int,
                    nxt_nbrs,
                    nxt_a,
                    nxt_b,
                )
                cur.execute(sql, params)
                rows = {r[0]: dict(zip(_COLS_A, r)) for r in cur.fetchall()}

                cur_row = rows.get("cur")
                if cur_row is None:
                    break

                stats = derive_stats(cur_row, TIER_LABELS[cur_row["tier"]], bin_bearing)
                speed = stats["mean_speed"]
                heading = stats.get("mean_heading") or course

                if speed <= 0:
                    break

                step_dist_m = speed / 3.6 * TIME_STEP_S
                new_lat, new_lon = h3_utils.advance_position(lat, lon, heading, step_dist_m)

                segments.append(
                    {
                        "lon": round(lon, 7),
                        "lat": round(lat, 7),
                        "speed_kmh": round(speed, 1),
                        "heading": round(heading, 1),
                        "eta_s": TIME_STEP_S,
                        "tier": TIER_LABELS[cur_row["tier"]],
                    }
                )

                lat, lon, course = new_lat, new_lon, heading
        finally:
            cur.close()

    return jsonify(
        {
            "segments": segments,
            "horizon_s": len(segments) * TIME_STEP_S,
        }
    )
