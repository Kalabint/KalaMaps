#!/bin/bash
# Ingestor logs to the container's stdout/stderr (inherited from this shell) so
# `docker compose logs kalamaps_fuposta` shows them next to gunicorn's. -u keeps
# Python unbuffered so the lines stream in real time instead of in blocks.
python3 -u ingestor.py &
exec gunicorn --bind 0.0.0.0:5000 --workers 4 fuposta:app
