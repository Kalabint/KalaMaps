#!/usr/bin/env python3
"""
Loader status API — read-only health/progress over HTTP. Docker-network-only
(never host-published); the webservice is the only door. Complements the
km_workers heartbeat the System page already reads.

  GET /health  -> {status, db}
  GET /status  -> worker liveness + per-device cursors + km_positions row count
"""
import os

import psycopg2
from flask import Flask, jsonify

app = Flask(__name__)

DB = dict(
    host=os.environ.get("POSTGRES_HOST", "kalaMaps_postgis"),
    port=int(os.environ.get("POSTGRES_PORT", "5432")),
    user=os.environ.get("POSTGRES_USER", "kalamaps_user"),
    password=os.environ.get("POSTGRES_PASSWORD", "change_me_db_password"),
    dbname=os.environ.get("KM_DB", "kalamaps_db"),
)


def _conn():
    return psycopg2.connect(**DB)


@app.get("/health")
def health():
    try:
        c = _conn()
        c.cursor().execute("SELECT 1")
        c.close()
        return jsonify(status="ok", db=True)
    except Exception as e:  # noqa: BLE001
        return jsonify(status="degraded", db=False, error=repr(e)), 503


@app.get("/status")
def status():
    c = _conn()
    cur = c.cursor()
    cur.execute(
        """SELECT EXTRACT(EPOCH FROM (now() - last_seen)), version, detail
           FROM km_workers WHERE name = 'loader'"""
    )
    w = cur.fetchone()
    worker = None
    if w:
        worker = {"age_s": round(float(w[0])), "version": w[1], "detail": w[2]}

    cur.execute(
        """SELECT deviceid, last_id, despiked_id, last_fixtime, history_from, updated_at
           FROM km_loader_state ORDER BY deviceid"""
    )
    devices = [
        {
            "deviceid": r[0],
            "last_id": r[1],
            "despiked_id": r[2],
            "last_fixtime": r[3].isoformat() if r[3] else None,
            "history_from": r[4].isoformat() if r[4] else None,
            "updated_at": r[5].isoformat() if r[5] else None,
        }
        for r in cur.fetchall()
    ]

    cur.execute("SELECT reltuples::bigint FROM pg_class WHERE relname = 'km_positions'")
    row = cur.fetchone()
    positions_rows = int(row[0]) if row else None
    c.close()

    return jsonify(worker=worker, devices=devices, positions_rows_est=positions_rows)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("LOADER_API_PORT", "5003")))
