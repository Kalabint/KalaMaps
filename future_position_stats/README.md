# future_position_stats (Fuposta)

Python service with two roles:

- **H3 stats ingestor** (`ingestor.py`): streams `km_pruned` per (server, device) forward in (`fixtime`, `id`) order, clips move-segments through H3 cells (line-hex), and accumulates per-cell speed/direction/occupancy statistics into `km_h3_agg` and its rollups `km_h3_agg_all` / `km_h3_agg_by_dir` / `km_h3_agg_by_hour` (no DB trigger, no cron; cursor-based).
- **Flask API** (`fuposta.py`, gunicorn on `:5000`): the analytics endpoints the web service proxies to:
  - `GET /api/reachability`: H3 flood-fill travel-time isochrones
  - `GET /api/query`: future-position query
  - `POST /api/route-eta`: route travel-time estimate
  - `POST /api/route-stats`, `POST /api/route-cells`, `POST /api/cell-stats`: speed distributions along a route
  - `GET /api/predict-path`: next-position prediction

## Running

Normally started as the `kalamaps_fuposta` Docker Compose service, `start.sh` launches the ingestor in the background and gunicorn for the API. Standalone:

```bash
pip install -r requirements.txt
./start.sh   # ingestor + gunicorn on :5000
```

## Docs

Architecture, data flow, and the reachability algorithm live in the central docs; see [`docs/dataflow.md`](../docs/dataflow.md) (H3 statistics path + "Reachability / Route ETA / Predict Path / Route Stats"). This README intentionally stays thin; don't duplicate the data-flow docs here.
