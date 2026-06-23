-- kalamaps_loader owned table (kalamaps_db). Mirrors docs/design/loader-control-plane.md.
-- Idempotent: bootstrapped on every start. The loader owns km_positions and
-- km_loader_state; km_connections / km_devices / km_settings / km_jobs /
-- km_workers belong to the webservice, km_pruned / km_pruner_state to the pruner.

CREATE EXTENSION IF NOT EXISTS postgis;  -- kalamaps_db needs geometry for geom

-- The raw position copy from Traccar — the 1-year rolling buffer. VERBATIM:
-- speed in KNOTS, fixtime naive UTC, no conversion (geom from lon/lat is the only
-- thing computed at the door), so km_pruned (a 1:1 copy of is_spike=false rows)
-- keeps the legacy units. Keyed (server_id, deviceid, id): server_id is the
-- km_connections slug (multi-server key); id+deviceid are Traccar's per-instance
-- values, unique only within a server.
--   is_spike: despike verdict — NULL = pending, false = clean, true = spike.
--   Flagged rows STAY (classification evidence + audit), never deleted.
CREATE TABLE IF NOT EXISTS km_positions (
    server_id  text NOT NULL DEFAULT 'traccar',
    id         bigint NOT NULL,                       -- Traccar position id (per-server)
    deviceid   bigint NOT NULL,                       -- Traccar device id (per-server)
    fixtime    timestamp without time zone NOT NULL,  -- verbatim naive UTC
    geom       geometry(Point, 4326) NOT NULL,        -- built from lon/lat at the door
    speed      double precision,                      -- knots, verbatim
    course     double precision,                      -- verbatim
    altitude   double precision,                      -- verbatim (verbatim chain → km_pruned)
    accuracy   double precision,                      -- verbatim (despike P0; mobista may filter)
    attributes text,                                  -- verbatim JSON
    is_spike   boolean,                               -- NULL = pending, false = clean, true = spike
    ingested_at timestamp with time zone NOT NULL DEFAULT now(), -- retention clock (reap by ingestion-age, not fixtime)
    PRIMARY KEY (server_id, deviceid, id)
);

-- resume cursor max(fixtime) + despike fixtime-window scan
CREATE INDEX IF NOT EXISTS km_positions_fix_idx
    ON km_positions (server_id, deviceid, fixtime);
-- despike work-queue: keep the scan to PENDING rows, not the whole table
CREATE INDEX IF NOT EXISTS km_positions_pending_idx
    ON km_positions (server_id, deviceid, id) WHERE is_spike IS NULL;
-- despike frontier max(id) WHERE is_spike IS NOT NULL
CREATE INDEX IF NOT EXISTS km_positions_resolved_idx
    ON km_positions (server_id, deviceid, id) WHERE is_spike IS NOT NULL;
-- consumer clean-row reads (the h3 ingestor's server-scoped ascending scan rides this too)
CREATE INDEX IF NOT EXISTS km_positions_clean_idx
    ON km_positions (server_id, deviceid, id) WHERE is_spike = false;

-- Per-device loader cursor (naive UTC). Stored only where the value can't be derived from
-- km_positions; the backward edge is DERIVED from MIN(fixtime) (loader.py _resolve_cursor /
-- trim_windows), so the old swept_floor / history_from / last_(fixtime|id) stored cursors are
-- gone (the derive-rework).
--   earliest_fixtime               — cached reports/summary earliest (real_low; not derivable)
--   backfill_at                    — forward sweep front; advances effective_floor→target and
--                                    steps past empty gaps (a MAX edge can't)
--   (despiked_fixtime, despiked_id) — despike-resolved edge (consumers read at or below it)
CREATE TABLE IF NOT EXISTS km_loader_state (
    server_id        text NOT NULL DEFAULT 'traccar',
    deviceid         bigint NOT NULL,
    despiked_fixtime timestamp without time zone,
    despiked_id      bigint NOT NULL DEFAULT 0,
    earliest_fixtime timestamp without time zone,
    backfill_at      timestamp without time zone,
    updated_at       timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, deviceid)
);
