#!/bin/bash
# The worker loop runs in the
# background, the status API is PID 1 (exec). restart:unless-stopped supervises.
python3 pruner.py > pruner.log 2>&1 &
exec gunicorn --bind 0.0.0.0:5002 --workers 2 status_api:app
