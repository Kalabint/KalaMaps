import logging
import time

import psycopg2.errors
from bp_predict_path import bp_predict_path
from bp_query import bp_query
from bp_reachability import bp_reachability
from bp_route_eta import bp_route_eta
from bp_route_stats import bp_route_stats
from flask import Flask, g, jsonify
from flask_cors import CORS
from werkzeug.exceptions import HTTPException

VERSION = "2.0.0"

app = Flask(__name__)
CORS(app)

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
    log.exception("unhandled error")
    return jsonify({"error": "internal_error", "detail": str(err).split("\n")[0]}), 500


@app.before_request
def before_request():
    g.start_time = time.time()


@app.after_request
def after_request(response):
    elapsed = time.time() - g.start_time
    response.headers["X-Total-Response-Time"] = f"{elapsed:.6f}s"
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type,Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET,PUT,POST,DELETE,OPTIONS"
    return response


@app.route("/api/test")
def test():
    return "test success"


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
