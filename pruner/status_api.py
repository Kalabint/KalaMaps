#!/usr/bin/env python3
"""
Pruner status API — read-only health/progress over HTTP. Docker-network-only
(never host-published); the webservice is the only door. Complements the
km_workers heartbeat the System page already reads.

  GET /health  -> {status, db}
  GET /status  -> worker liveness + per-device cursors + km_pruned row count
"""

import os

import psycopg2
from flask import Flask, jsonify

app = Flask(__name__)

DB = dict(
    host=os.environ.get("POSTGRES_HOST", "kalamaps_postgis"),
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
           FROM km_workers WHERE name = 'pruner'"""
    )
    w = cur.fetchone()
    worker = None
    if w:
        worker = {"age_s": round(float(w[0])), "version": w[1], "detail": w[2]}

    cur.execute(
        """SELECT deviceid, last_processed_id,
                  state->>'last_fixtime', state->>'last_kept', updated_at
           FROM km_pruner_state ORDER BY deviceid"""
    )
    devices = [
        {
            "deviceid": r[0],
            "last_processed_id": r[1],
            "last_fixtime": float(r[2]) if r[2] is not None else None,
            "last_kept": int(r[3]) if r[3] is not None else None,
            "updated_at": r[4].isoformat() if r[4] else None,
        }
        for r in cur.fetchall()
    ]

    cur.execute("SELECT reltuples::bigint FROM pg_class WHERE relname = 'km_pruned'")
    row = cur.fetchone()
    pruned_rows = int(row[0]) if row else None
    c.close()

    return jsonify(worker=worker, devices=devices, pruned_rows_est=pruned_rows)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PRUNER_API_PORT", "5002")))
