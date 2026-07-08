import time
from datetime import datetime

import h3
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from stats import (
    _COLS_A,
    _COLS_B,
    _COLS_C,
    H3_RES,
    TIER_LABELS,
    _params_mode_a,
    _params_mode_bc,
    derive_stats,
    get_mode,
    sql_mode_a,
    sql_mode_b,
    sql_mode_c,
)

bp_query = Blueprint("bp_query", __name__)


@bp_query.route("/query", methods=["GET"])
def query():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    course = request.args.get("course", type=float, default=None)
    detail = request.args.get("detail", default="").lower()

    if lat is None or lon is None:
        return jsonify({"error": "lat and lon are required"}), 400

    cell_str = h3.latlng_to_cell(lat, lon, H3_RES)
    h3_int = int(cell_str, 16)
    nbr_ints = h3_utils.neighbor_ints(cell_str)

    now = datetime.now()
    time_bin = now.weekday() * 24 + now.hour
    current_hour = now.hour

    t_db = time.time()
    with get_conn() as conn:
        mode = get_mode(conn)
        sql_a, sql_b, sql_c = sql_mode_a(mode), sql_mode_b(mode), sql_mode_c(mode)
        cur = conn.cursor()
        try:
            if detail == "full":
                bin_bearings = h3_utils.cell_bin_centers(cell_str)
                nearest_bin = None
                if course is not None:
                    nearest_bin = min(
                        range(12), key=lambda i: h3_utils.circ_diff(course, bin_bearings[i])
                    )

                cur.execute(sql_c, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
                rows = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]
                db_ms = (time.time() - t_db) * 1000

                if not rows:
                    return jsonify({"error": "No data for this location", "cell": cell_str}), 404

                best_tier = min(r["tier"] for r in rows)
                data_by_bin = {r["direction_bin"]: r for r in rows}
                bins_out = []
                for i, brg in enumerate(bin_bearings):
                    if i not in data_by_bin:
                        continue
                    r = data_by_bin[i]
                    s = derive_stats(r, TIER_LABELS[r["tier"]], bin_bearing=brg)
                    s["direction_bin"] = i
                    s["nearest_to_course"] = i == nearest_bin
                    bins_out.append(s)

                return jsonify(
                    {
                        "cell": cell_str,
                        "h3_resolution": H3_RES,
                        "time_bin": time_bin,
                        "resolution_used": TIER_LABELS[best_tier],
                        "db_ms": round(db_ms, 2),
                        "course_provided": course,
                        "nearest_bin": nearest_bin,
                        "bins": bins_out,
                    }
                )

            if course is not None:
                bin_bearings = h3_utils.cell_bin_centers(cell_str)
                cur_a, cur_b = h3_utils.bin_pair(course, bin_bearings)
                bin_bearing = bin_bearings[cur_a]

                nxt_str = h3_utils.next_cell(cell_str, course)
                nxt_int = int(nxt_str, 16)
                nxt_nbrs = h3_utils.neighbor_ints(nxt_str)
                nxt_bins = h3_utils.cell_bin_centers(nxt_str)
                nxt_a, nxt_b = h3_utils.bin_pair(course, nxt_bins)
                nxt_bearing = nxt_bins[nxt_a]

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
                cur.execute(sql_a, params)
                rows = {r[0]: dict(zip(_COLS_A, r)) for r in cur.fetchall()}
                db_ms = (time.time() - t_db) * 1000

                cur_row = rows.get("cur")
                nxt_row = rows.get("nxt")

                if cur_row is None and nxt_row is None:
                    return jsonify({"error": "No data for this location", "cell": cell_str}), 404

                def _to_stats(row, brg):
                    return derive_stats(row, TIER_LABELS[row["tier"]], brg) if row else None

                return jsonify(
                    {
                        "cell": cell_str,
                        "next_cell": nxt_str,
                        "h3_resolution": H3_RES,
                        "time_bin": time_bin,
                        "course": course,
                        "bin_bearing": round(bin_bearing, 1),
                        "db_ms": round(db_ms, 2),
                        "current": _to_stats(cur_row, bin_bearing),
                        "next": _to_stats(nxt_row, nxt_bearing),
                    }
                )

            cur.execute(sql_b, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
            row = cur.fetchone()
            db_ms = (time.time() - t_db) * 1000

            if row is None:
                return jsonify({"error": "No data for this location", "cell": cell_str}), 404

            omni_row = dict(zip(_COLS_B, row))
            resolution = TIER_LABELS[omni_row["tier"]]

            return jsonify(
                {
                    "cell": cell_str,
                    "h3_resolution": H3_RES,
                    "time_bin": time_bin,
                    "resolution_used": resolution,
                    "db_ms": round(db_ms, 2),
                    "stats": derive_stats(omni_row, resolution),
                }
            )
        finally:
            cur.close()
