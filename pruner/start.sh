#!/bin/bash
# Single process: the work loop is PID 1, so a crash exits the container and
# Docker (restart: unless-stopped) brings it back. /health is served by an
# in-process daemon thread inside pruner.py — no separate gunicorn.
exec python3 -u pruner.py
