import logging
import os
import time

import psycopg2
import psycopg2.errors
from bp_predict_path import bp_predict_path
from bp_query import bp_query
from bp_reachability import bp_reachability
from bp_route_eta import bp_route_eta
from bp_route_stats import bp_route_stats
from db import get_conn
from flask import Flask, g, jsonify, request
from werkzeug.exceptions import HTTPException

VERSION = "2.0.0"

# /api/health: the ingestor counts as stale when its km_workers row is older than this.
# The beat comes from the ingestor's main loop (every INGESTOR_SLEEP_S = 5 s). That loop
# blocks only while it waits for in-flight chunks (a mode switch, a dropped device, a
# rebuild's TRUNCATE) and during one maintenance pass; the ingestor itself calls a chunk
# stalled at INGESTOR_STALL_S = 900 s. Twice that clears the longest legitimate gap.
HEALTH_STALE_S = float(os.environ.get("FUPOSTA_HEALTH_STALE_S", 1800))
HEALTH_DB_TIMEOUT = "3s"
INGESTOR_WORKER = "fuposta-ingestor"  # ingestor.py KM_WORKER_NAME

app = Flask(__name__)

log = logging.getLogger("fuposta")


# App-wide JSON error seam: the webservice proxy JSON-parses every response, so
# an unhandled exception must never render Flask's HTML error page (it showed
# up client-side as "Unexpected token '<'"). UndefinedTable gets its own 503:
# on a fresh volume the km_* tables of OTHER services may not exist yet — a
# bootstrap state, not a bug.
@app.errorhandler(Exception)
def json_error(err):
    if isinstance(err, HTTPException):
        return err  # 404/405 etc. keep their meaning
    if isinstance(err, psycopg2.errors.UndefinedTable):
        log.warning("bootstrapping: %r", err)
        return jsonify({"error": "bootstrapping", "detail": str(err).split("\n")[0]}), 503
    if isinstance(err, psycopg2.errors.QueryCanceled):
        log.warning("query timed out: %s", request.path)
        return jsonify({"error": "timeout", "detail": "the statistics query took too long"}), 504
    log.exception("unhandled error")
    return jsonify({"error": "internal_error", "detail": str(err).split("\n")[0]}), 500


@app.before_request
def before_request():
    g.start_time = time.time()


@app.after_request
def after_request(response):
    elapsed = time.time() - g.start_time
    response.headers["X-Total-Response-Time"] = f"{elapsed:.6f}s"
    return response


@app.route("/api/test")
def test():
    return "test success"


@app.route("/api/health")
def health():
    """Docker healthcheck (same contract as the pruner's /health): 200 ok, 503 otherwise.
    Unauthenticated; the webservice proxies fixed paths only, so this stays in-network."""
    try:
        with get_conn() as conn:
            try:
                with conn.cursor() as cur:
                    cur.execute(f"SET LOCAL statement_timeout = '{HEALTH_DB_TIMEOUT}'")
                    cur.execute(
                        "SELECT EXTRACT(EPOCH FROM now() - last_seen) FROM km_workers WHERE name = %s",
                        (INGESTOR_WORKER,),
                    )
                    row = cur.fetchone()
            finally:
                conn.rollback()
    except psycopg2.Error as e:
        log.warning("health: db error: %r", e)
        return jsonify({"status": "db_error", "ingestor_age_s": None}), 503
    age = round(float(row[0]), 1) if row and row[0] is not None else None
    ok = age is not None and age < HEALTH_STALE_S
    return jsonify({"status": "ok" if ok else "stale", "ingestor_age_s": age}), 200 if ok else 503


@app.route("/api/version")
def version():
    return jsonify({"version": VERSION})


app.register_blueprint(bp_query, url_prefix="/api")
app.register_blueprint(bp_route_eta, url_prefix="/api")
app.register_blueprint(bp_route_stats, url_prefix="/api")
app.register_blueprint(bp_reachability, url_prefix="/api")
app.register_blueprint(bp_predict_path, url_prefix="/api")

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)
