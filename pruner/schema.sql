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
--   d_log2 = log2(distance_m) of the coarsest DISTANCE tier survived
--            (15 = 32768 m coarsest .. 3 = 8 m finest — HIGH is coarse)
--   t_log2 = the same tier key for the coarsest TIME cadence a dwell bead
--            satisfies (NULL otherwise). It carries the DISTANCE exponent, not
--            a time one: the time ladder repeats 64 min across five tiers, so
--            log2(time_min) is not unique and cannot key a tier.
-- Keyed by threshold rather than rank so inserting a tier does not renumber the
-- others — see docs/design/lod-tier-ladder.md.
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
    d_log2      smallint NOT NULL,
    t_log2      smallint,
    skipped_points integer,                              -- input fixes this keep represents
                                                         -- (legacy plpgsql `skipped_points`): density + completeness
    PRIMARY KEY (server_id, deviceid, id)
);
CREATE INDEX IF NOT EXISTS km_pruned_d_idx    ON km_pruned (server_id, deviceid, d_log2, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_t_idx    ON km_pruned (server_id, deviceid, t_log2, fixtime);
-- coverage gap-scan: lead(fixtime) over the per-device pruned timeline without a sort
-- (km_pruned_d/t_idx lead with the LOD level, so a pure fixtime order falls back to an
-- external sort — see the data-driven completeness detector in pruner.py).
CREATE INDEX IF NOT EXISTS km_pruned_fix_idx  ON km_pruned (server_id, deviceid, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_geom_idx ON km_pruned USING GIST (geom);

-- Per-tier partial GiST indexes — the single-table analogue of the 9 legacy
-- physical LOD tables. Each holds only the rows at or coarser than its tier, so a
-- low-zoom MVT tile scans a small slice instead of the full table. The pruned MVT
-- query inlines `d_log2 >= N` as a LITERAL so the planner matches these. Tier 3
-- (8 m) is the whole table, so km_pruned_geom_idx already serves the finest.
-- Naming is the threshold's exponent, so adding a tier adds an index instead of
-- renumbering the existing ones.
CREATE INDEX IF NOT EXISTS km_pruned_geom_d15 ON km_pruned USING GIST (geom) WHERE d_log2 >= 15;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d14 ON km_pruned USING GIST (geom) WHERE d_log2 >= 14;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d13 ON km_pruned USING GIST (geom) WHERE d_log2 >= 13;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d12 ON km_pruned USING GIST (geom) WHERE d_log2 >= 12;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d11 ON km_pruned USING GIST (geom) WHERE d_log2 >= 11;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d10 ON km_pruned USING GIST (geom) WHERE d_log2 >= 10;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d9  ON km_pruned USING GIST (geom) WHERE d_log2 >= 9;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d8  ON km_pruned USING GIST (geom) WHERE d_log2 >= 8;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d7  ON km_pruned USING GIST (geom) WHERE d_log2 >= 7;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d6  ON km_pruned USING GIST (geom) WHERE d_log2 >= 6;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d5  ON km_pruned USING GIST (geom) WHERE d_log2 >= 5;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d4  ON km_pruned USING GIST (geom) WHERE d_log2 >= 4;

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

-- The LOD pyramid, keyed by log2(distance_m) — 15 = 32768 m .. 3 = 8 m. Seeded
-- here only if the webservice has not already; both bootstraps are idempotent
-- and seed the identical 13-tier set.
CREATE TABLE IF NOT EXISTS km_tiers (
    log2_m      int PRIMARY KEY,
    distance_m  numeric NOT NULL,
    time_min    numeric NOT NULL,
    min_zoom    int NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
