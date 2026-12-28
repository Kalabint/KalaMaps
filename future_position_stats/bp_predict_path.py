"""GET /predict-path -- forward path prediction from a live position.

The integrator lives in path_integrator.py (pure) and the km_h3_agg read layer in flow_field.py
(tiled + cached); this module is only the HTTP shape. See path_integrator's header for what
changed from the previous dead-reckoning version and the held-out numbers that justify it.

Reads km_h3_agg and not km_h3_stats even in heavy mode, on purpose: steering wants the flow of
ALL traffic through a cell, which is what the device-blind aggregate holds. km_h3_stats is split
per (server, device), so steering off it would ask "where has THIS device been", and the
prediction would refuse to follow a road the device has not personally driven.
"""

from datetime import datetime

import path_integrator
from db import get_conn
from flask import Blueprint, jsonify, request
from flow_field import H3FlowField, circ_mean_deg

bp_predict_path = Blueprint("bp_predict_path", __name__)

DEFAULT_HORIZON_S = 120.0
MAX_HORIZON_S = 300.0
LEGACY_STEP_S = 10.0  # `steps` used to mean this many 10 s hops


@bp_predict_path.route("/predict-path", methods=["GET"])
def predict_path():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    course = request.args.get("course", type=float, default=0.0)
    speed = request.args.get("speed", type=float)
    horizon = request.args.get("horizon", type=float)
    steps = request.args.get("steps", type=int)

    if lat is None or lon is None:
        return jsonify({"error": "lat and lon are required"}), 400

    if horizon is None:
        horizon = steps * LEGACY_STEP_S if steps else DEFAULT_HORIZON_S
    horizon = max(LEGACY_STEP_S, min(MAX_HORIZON_S, horizon))

    now = datetime.now()
    segments = []
    tiles = 0
    with get_conn() as conn:
        cur = conn.cursor()
        try:
            field = H3FlowField(cur, now.hour)
            # No device speed supplied: seed from the cell's own historical pace rather than a
            # constant, so the first steps are not paced by a guess. The client sends it now.
            v0 = speed
            if v0 is None or v0 <= 0:
                v0 = field.speed(lat, lon, course, path_integrator.HW) or 0.0
            pts = path_integrator.integrate(field, lat, lon, course, v0, horizon)
            tiles = field.tiles_loaded

            for t_s, plat, plon, v, h in pts:
                sc, sn, n, _w = field.flowvec(plat, plon, h, path_integrator.HW)
                segments.append(
                    {
                        "lon": round(plon, 7),
                        "lat": round(plat, 7),
                        "speed_kmh": round(v, 1),
                        "heading": round(h, 1),
                        "t_s": round(t_s, 1),
                        "n": int(n),
                        "flow_heading": (lambda b: round(b, 1) if b is not None else None)(
                            circ_mean_deg(sc, sn)
                        ),
                    }
                )
        finally:
            cur.close()

    # eta_s is per-segment duration, kept for clients that summed it; t_s is the cumulative
    # offset and is what a time-indexed consumer should read.
    for i, s in enumerate(segments):
        nxt = segments[i + 1]["t_s"] if i + 1 < len(segments) else s["t_s"]
        s["eta_s"] = round(nxt - s["t_s"], 1)

    return jsonify(
        {
            "source": "statistics",
            "segments": segments,
            "horizon_s": segments[-1]["t_s"] if segments else 0.0,
            "requested_horizon_s": horizon,
            "complete": bool(segments) and segments[-1]["t_s"] >= horizon - 1e-6,
            "tiles_loaded": tiles,
        }
    )
