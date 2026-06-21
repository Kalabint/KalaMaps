-- kalamaps_pruner owned tables (kalamaps_db). Idempotent: bootstrapped on every
-- start. km_positions belongs to the loader, not here.

CREATE EXTENSION IF NOT EXISTS postgis;

-- Migration: an old-shape km_pruned / km_pruner_state (no server_id, integer
-- deviceid, keyed (deviceid,id)) is DROPPED and recreated below in the composite
-- (server_id, deviceid, id) shape. km_pruned regenerates from km_positions on the
-- next pruner run and the cursor re-derives, so no data-preserving migration is
-- needed. Runs once (skips when server_id already present).
DO $$
BEGIN
    IF to_regclass('km_pruned') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'km_pruned' AND column_name = 'server_id'
    ) THEN
        DROP TABLE km_pruned;
    END IF;
    IF to_regclass('km_pruner_state') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'km_pruner_state' AND column_name = 'server_id'
    ) THEN
        DROP TABLE km_pruner_state;
    END IF;
END $$;

-- The pruned visual archive — replaces the 9 legacy kalaMaps_<D>m_<T>min tables.
-- A 1:1 copy of the KEPT km_positions rows (every value verbatim — the pruner only
-- DECIDES which rows survive, never transforms them), plus server_id + the two LOD
-- tags. Keyed (server_id, deviceid, id) to match km_positions (the multi-server
-- key); deviceid is bigint there.
--   d_level = coarsest DISTANCE tier survived (0 = coarsest .. 8 = finest)
--   t_level = coarsest TIME cadence a dwell bead satisfies (NULL otherwise)
CREATE TABLE IF NOT EXISTS km_pruned (
    server_id   text NOT NULL DEFAULT 'traccar',
    id          bigint NOT NULL,
    deviceid    bigint NOT NULL,
    fixtime     timestamp without time zone NOT NULL,  -- source type, no tz conversion
    geom        geometry NOT NULL,                     -- copied verbatim from source
    speed       double precision,                      -- knots, verbatim
    course      double precision,                      -- verbatim
    altitude    double precision,                      -- verbatim
    accuracy    double precision,                      -- verbatim
    attributes  text,                                  -- verbatim (incl. motion flag)
    d_level     smallint NOT NULL,
    t_level     smallint,
    skipped_points integer,                              -- input fixes this keep represents
                                                         -- (legacy plpgsql `skipped_points`): density + completeness
    PRIMARY KEY (server_id, deviceid, id)
);
-- backfill the column on km_pruned tables created before it existed
ALTER TABLE km_pruned ADD COLUMN IF NOT EXISTS skipped_points integer;
CREATE INDEX IF NOT EXISTS km_pruned_d_idx    ON km_pruned (server_id, deviceid, d_level, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_t_idx    ON km_pruned (server_id, deviceid, t_level, fixtime);
-- coverage gap-scan: lead(fixtime) over the per-device pruned timeline without a sort
-- (km_pruned_d/t_idx lead with the LOD level, so a pure fixtime order falls back to an
-- external sort — see the data-driven completeness detector in pruner.py).
CREATE INDEX IF NOT EXISTS km_pruned_fix_idx  ON km_pruned (server_id, deviceid, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_geom_idx ON km_pruned USING GIST (geom);

-- Per-LOD partial GiST indexes — the single-table analogue of the 9 legacy
-- physical LOD tables. Each holds only the rows at or coarser than its level, so a
-- low-zoom MVT tile scans a small slice instead of the full table. The pruned MVT
-- query inlines `d_level <= N` as a LITERAL so the planner matches these. lod8 is
-- the whole table, so km_pruned_geom_idx already serves the finest level.
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod0 ON km_pruned USING GIST (geom) WHERE d_level <= 0;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod1 ON km_pruned USING GIST (geom) WHERE d_level <= 1;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod2 ON km_pruned USING GIST (geom) WHERE d_level <= 2;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod3 ON km_pruned USING GIST (geom) WHERE d_level <= 3;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod4 ON km_pruned USING GIST (geom) WHERE d_level <= 4;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod5 ON km_pruned USING GIST (geom) WHERE d_level <= 5;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod6 ON km_pruned USING GIST (geom) WHERE d_level <= 6;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod7 ON km_pruned USING GIST (geom) WHERE d_level <= 7;

-- Per-(server, device) resume cursor + carried state.
CREATE TABLE IF NOT EXISTS km_pruner_state (
    server_id          text NOT NULL DEFAULT 'traccar',
    deviceid           bigint NOT NULL,
    last_processed_id  bigint NOT NULL DEFAULT 0,
    state              jsonb  NOT NULL DEFAULT '{}'::jsonb,  -- {last_fixtime, last_run, kept, ...}
    -- legacy historical backfill front. NO LONGER MAINTAINED: prune_gaps (the windowed->full
    -- detector) replaced the back→front chain that wrote this, and the loader's reap gates on
    -- km_pruned reconstruction directly (loader.py reap_below), not this cursor. Kept for
    -- compatibility; treat as historical, not a live watermark.
    backfill_at        timestamp without time zone,
    updated_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (server_id, deviceid)
);
ALTER TABLE km_pruner_state ADD COLUMN IF NOT EXISTS backfill_at timestamp without time zone;

-- The LOD pyramid. Seeded here only if the webservice has not already — both
-- bootstraps are idempotent and seed the identical 9-tier set.
CREATE TABLE IF NOT EXISTS km_tiers (
    lod_level   int PRIMARY KEY,
    distance_m  numeric NOT NULL,
    time_min    numeric NOT NULL,
    min_zoom    int NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
