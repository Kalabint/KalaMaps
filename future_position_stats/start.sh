#!/bin/bash
python3 ingestor.py > ingestor.log 2>&1 &
exec gunicorn --bind 0.0.0.0:5000 --workers 4 fuposta:app
