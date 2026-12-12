-- kalamaps_loader owned table (kalamaps_db). Mirrors docs/design/loader-control-plane.md.
-- Idempotent: bootstrapped on every start. The loader owns km_positions and
-- km_loader_state; km_connections / km_devices / km_settings / km_jobs /
-- km_workers belong to the webservice, km_pruned / km_pruner_state to the pruner.

CREATE EXTENSION IF NOT EXISTS postgis;  -- kalamaps_db needs geometry for geom
-- A rebuilt postgis image brings new PostGIS files, but the database keeps the version it
-- was created with until updated: a no-op when current. Without the rights: a warning.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension x JOIN pg_available_extensions a ON a.name = x.extname
              WHERE x.extname = 'postgis' AND x.extversion IS DISTINCT FROM a.default_version) THEN
    PERFORM postgis_extensions_upgrade();
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'postgis is not at the image''s version and this user may not update it';
END $$;

-- The raw position copy from Traccar — the 1-year rolling buffer. VERBATIM:
-- speed in KNOTS, fixtime naive UTC, no conversion (nothing computed at the door),
-- so km_pruned (a 1:1 copy of is_spike=false rows)
-- keeps the legacy units. Keyed (server_id, deviceid, id): server_id is the
-- km_connections slug (multi-server key); id+deviceid are Traccar's per-instance
-- values, unique only within a server.
--   is_spike: despike verdict — NULL = pending, false = clean, true = spike.
--   Flagged rows STAY (classification evidence + audit), never deleted.
CREATE TABLE IF NOT EXISTS km_positions (
    -- fixed-width 8-byte columns first (packs without alignment padding)
    id          bigint NOT NULL,                       -- Traccar position id (per-server)
    deviceid    bigint NOT NULL,                       -- Traccar device id (per-server)
    fixtime     timestamp without time zone NOT NULL,  -- verbatim naive UTC
    lon         double precision NOT NULL,             -- verbatim WGS84 (CRS by convention,
    lat         double precision NOT NULL,             --   like fixtime's naive UTC; no geom
                                                       --   here — built at the pruner copy)
    altitude    double precision,                      -- verbatim (3D viz reads it as an MVT property)
    speed       double precision,                      -- knots, verbatim
    course      double precision,                      -- verbatim
    accuracy    double precision,                      -- verbatim (despike P0)
    ingested_at timestamptz NOT NULL DEFAULT now(),    -- retention clock (reap by ingestion-age, not fixtime)
    server_id   text NOT NULL DEFAULT 'traccar',
    attributes  text,                                  -- verbatim JSON (kept: archive fidelity via km_pruned)
    is_spike    boolean,                               -- NULL = pending, false = clean, true = spike
    PRIMARY KEY (server_id, deviceid, id)
);

-- resume cursor max(fixtime) + despike fixtime-window scan
CREATE INDEX IF NOT EXISTS km_positions_fix_idx
    ON km_positions (server_id, deviceid, fixtime);
-- despike work-queue: keep the scan to PENDING rows, not the whole table
CREATE INDEX IF NOT EXISTS km_positions_pending_idx
    ON km_positions (server_id, deviceid, id) WHERE is_spike IS NULL;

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
    grow_floor       timestamp without time zone,
    updated_at       timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, deviceid)
);

-- grow_floor: the lowest coverage floor swept from whose rows are still held. A bottom
-- sweep stamps it down (LEAST); trim_windows raises it to the bound it reaped below
-- (GREATEST), so widening coverage after a trim fires one grow. retention() never raises it.
-- The grow reset (_resolve_cursor) fires only when coverage extends BELOW this
-- mark. Without it, a window floor inside a data gap re-fires the grow every
-- tick forever: the re-sweep inserts nothing, so MIN(fixtime) never drops to
-- the floor and the level-triggered check never settles.
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_loader_state', 'grow_floor', 'timestamp without time zone']] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                      AND attname = c[2] AND NOT attisdropped) THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
    END IF;
  END LOOP;
END $$;
