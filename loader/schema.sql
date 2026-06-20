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
-- consumer clean-row reads
CREATE INDEX IF NOT EXISTS km_positions_clean_idx
    ON km_positions (server_id, deviceid, id) WHERE is_spike = false;
-- h3 ingestor: per-device ascending clean-row scan. Leads with deviceid (not
-- server_id) because km_h3_stats aggregates by device across servers, so the
-- ingestor's cursor walks WHERE deviceid=? AND id>? without a server_id bound.
CREATE INDEX IF NOT EXISTS km_positions_h3_clean_idx
    ON km_positions (deviceid, id) WHERE is_spike = false;

-- retention clock for buffers created before this column existed
ALTER TABLE km_positions
    ADD COLUMN IF NOT EXISTS ingested_at timestamp with time zone NOT NULL DEFAULT now();

-- Per-device loader cursor — fixtime is master, id is the tiebreak (verified: the
-- Traccar API orders by fixtime; ~0.6% of rows are out of fixtime-order by id).
-- Replaces deriving the cursor from max(fixtime): once old rows are reaped only
-- history_from can't be re-derived. Three edges (docs/design/pipeline-coordination.md):
--   history_from                    — backward coverage edge (NULL = no historical fetch yet)
--   (last_fixtime, last_id)         — forward live edge
--   (despiked_fixtime, despiked_id) — despike-resolved edge (consumers read at or below it)
CREATE TABLE IF NOT EXISTS km_loader_state (
    server_id        text NOT NULL DEFAULT 'traccar',
    deviceid         bigint NOT NULL,
    history_from     timestamp without time zone,
    last_fixtime     timestamp without time zone,
    last_id          bigint NOT NULL DEFAULT 0,
    despiked_fixtime timestamp without time zone,
    despiked_id      bigint NOT NULL DEFAULT 0,
    -- deep backward backfill (now-all coverage), loaded back→front (oldest→newest)
    -- so the forward-temporal consumers (despike/pruner) can stream it:
    --   earliest_fixtime — cached reports/summary probe = the back/start anchor
    --   backfill_at      — forward backfill front; advances earliest→history_from,
    --                      NULL once it merges into the recent block (= complete)
    earliest_fixtime timestamp without time zone,
    backfill_at      timestamp without time zone,
    updated_at       timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, deviceid)
);
-- backfill columns for state rows created before they existed
ALTER TABLE km_loader_state ADD COLUMN IF NOT EXISTS earliest_fixtime timestamp without time zone;
ALTER TABLE km_loader_state ADD COLUMN IF NOT EXISTS backfill_at      timestamp without time zone;
-- swept_floor — bottom of the CURRENT contiguous catch-up block (where backfill_at was
-- last reset to). Distinct from history_from (furthest-back EVER delivered, the pruner's
-- edge): the two diverge exactly when the cursor was clamp-jumped over un-fetched data
-- (e.g. all→window→all), leaving a hole. The grow check keys off swept_floor so a later
-- grow re-sweeps that hole; history_from can't see it. Seed = history_from for existing
-- rows (a contiguous device has swept_floor == history_from anyway).
ALTER TABLE km_loader_state ADD COLUMN IF NOT EXISTS swept_floor timestamp without time zone;
UPDATE km_loader_state SET swept_floor = history_from WHERE swept_floor IS NULL;
