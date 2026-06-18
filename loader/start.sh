#!/bin/bash
# Blueprint mirrors pruner/start.sh: the worker loop runs in the background, the
# status API is PID 1 (exec). restart:unless-stopped supervises.
python3 loader.py > loader.log 2>&1 &
exec gunicorn --bind 0.0.0.0:5003 --workers 2 status_api:app
