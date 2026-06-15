-- kalamaps_pruner owned tables (kalamaps_db). Mirrors docs/design/contracts.md.
-- Idempotent: bootstrapped on every start, owns only these two tables.
-- km_positions / km_loader_state belong to the loader, not here.

CREATE EXTENSION IF NOT EXISTS postgis;

-- The pruned visual archive — replaces the 9 legacy kalaMaps_<D>m_<T>min tables.
-- A 1:1 copy of the KEPT tc_positions rows (every value verbatim — the pruner
-- only DECIDES which rows survive, it never transforms them), plus the two LOD
-- tags. Column set + types mirror the source so it is a true drop-in. (No
-- movement/kind flag — Traccar already carries motion state in `attributes`.)
--   d_level = coarsest DISTANCE tier survived (0 = coarsest .. 8 = finest)
--   t_level = coarsest TIME cadence a dwell bead satisfies (NULL otherwise)
CREATE TABLE IF NOT EXISTS km_pruned (
    id          bigint,
    deviceid    integer NOT NULL,
    fixtime     timestamp without time zone NOT NULL,  -- source type, no tz conversion
    geom        geometry NOT NULL,                     -- copied verbatim from source
    speed       double precision,                      -- knots, verbatim
    course      double precision,                      -- verbatim
    altitude    double precision,                      -- verbatim
    accuracy    double precision,                      -- verbatim
    attributes  text,                                  -- verbatim (incl. motion flag)
    d_level     smallint NOT NULL,
    t_level     smallint,
    PRIMARY KEY (deviceid, id)
);
CREATE INDEX IF NOT EXISTS km_pruned_d_idx    ON km_pruned (deviceid, d_level, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_t_idx    ON km_pruned (deviceid, t_level, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_geom_idx ON km_pruned USING GIST (geom);

-- Per-LOD partial GiST indexes — the single-table analogue of the 9 legacy
-- physical LOD tables. Each holds only the rows at or coarser than its level,
-- so a low-zoom MVT tile (whose envelope covers a huge area, making the plain
-- geom index non-selective) scans a small slice instead of the full
-- table. The pruned MVT query (buildPrunedMvtQuery) inlines `d_level <= N` as a
-- LITERAL precisely so the planner can match these. lod8 is the whole table, so
-- km_pruned_geom_idx already serves the finest level.
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod0 ON km_pruned USING GIST (geom) WHERE d_level <= 0;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod1 ON km_pruned USING GIST (geom) WHERE d_level <= 1;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod2 ON km_pruned USING GIST (geom) WHERE d_level <= 2;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod3 ON km_pruned USING GIST (geom) WHERE d_level <= 3;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod4 ON km_pruned USING GIST (geom) WHERE d_level <= 4;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod5 ON km_pruned USING GIST (geom) WHERE d_level <= 5;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod6 ON km_pruned USING GIST (geom) WHERE d_level <= 6;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod7 ON km_pruned USING GIST (geom) WHERE d_level <= 7;

-- Per-device resume cursor + carried state.
CREATE TABLE IF NOT EXISTS km_pruner_state (
    deviceid           integer PRIMARY KEY,
    last_processed_id  bigint NOT NULL DEFAULT 0,
    state              jsonb  NOT NULL DEFAULT '{}'::jsonb,  -- {last_fixtime, last_run, kept, ...}
    updated_at         timestamptz NOT NULL DEFAULT now()
);

-- The LOD pyramid. Seeded here only if the webservice has not already — both
-- bootstraps are idempotent and seed the identical 9-tier set.
CREATE TABLE IF NOT EXISTS km_tiers (
    lod_level   int PRIMARY KEY,
    distance_m  numeric NOT NULL,
    time_min    numeric NOT NULL,
    min_zoom    int NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
