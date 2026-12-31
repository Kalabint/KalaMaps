#!/bin/bash
# Two long-lived processes in one container: gunicorn serves the HTTP app
# (fuposta:app — the webservice proxies /api/reachability, /api/route-eta,
# /api/predict-path to it) as PID 1, and the ingestor loop runs alongside.
#
# The ingestor logs to stdout/stderr (inherited from this shell) so
# `docker compose logs kalamaps_fuposta` shows it next to gunicorn's; -u keeps
# it unbuffered.
#
# Fail-fast supervision: if the ingestor exits — a crash on a non-DB exception,
# or a clean stop — kill PID 1 so the whole container exits and
# restart: unless-stopped brings BOTH back. Without this the loop could sit dead
# while gunicorn keeps answering and the container still looks "healthy" (the
# failure mode of a dead pruner).
# Schema BEFORE the API: on a fresh volume the HTTP endpoints (route-eta etc.)
# must not answer against a DB whose km_h3_* tables don't exist yet. The apply
# is idempotent; the ingestor runs it again on its own start — harmless.
python3 -u ingestor.py --schema-only || exit 1

( python3 -u ingestor.py; rc=$?; echo "[start] ingestor exited (rc=$rc) — stopping container"; kill 1 ) &
# gunicorn keeps its control socket under HOME, which some users cannot write to.
[ -w "${HOME:-/}" ] || export HOME=/tmp
exec gunicorn --bind 0.0.0.0:5000 --workers 4 fuposta:app
