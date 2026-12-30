-- kalamaps_pruner owned tables (kalamaps_db). Idempotent: bootstrapped on every
-- start. km_positions belongs to the loader, not here. This file is the current shape
-- only; what converts an older database is migrations.sql, applied just before it.

CREATE EXTENSION IF NOT EXISTS postgis;
-- btree_gist lets the composite tile indexes below carry deviceid/fixtime
-- alongside geom in one GiST.
CREATE EXTENSION IF NOT EXISTS btree_gist;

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
    skipped_idsum  bigint,                               -- sum of those fixes' ids; NULL = written before it existed
    -- Value notes (pruner/value_notes.py): the min/max extremes of the numeric attributes of the
    -- dropped fixes this row's skipped_points counts, plus their event/alarm values. Declared
    -- here ONLY: no ALTER TABLE, no migration. A km_pruned made without it keeps working, the
    -- pruner then writes no notes and no gap-close keep; it gets the column when it is dropped
    -- and remade. Format: docs/design/contracts.md, "Value notes".
    att_compressed jsonb,
    PRIMARY KEY (server_id, deviceid, id)
    -- A tile is index-only (below) on pages a vacuum has marked all-visible. The table is all
    -- but insert-only, and at the default of a fifth the newest rows would be read from it for
    -- months. A vacuum costs little more than reading the GiST indexes.
) WITH (autovacuum_vacuum_insert_scale_factor = 0.02);
-- The drive timeline, the review track and the farthest point read one device's beads of
-- a level and coarser (literals, 7 and up). Partial: the finer beads are five rows in
-- six and none of those reads wants them, and a read below 7 goes by km_pruned_fix_idx.
-- geom is in it so that a track or a farthest point is read from the index alone. The
-- track names its tiers (d_log2 = ANY): with d_log2 >= N the planner takes a GiST index.
CREATE INDEX IF NOT EXISTS km_pruned_d7_i     ON km_pruned (server_id, deviceid, d_log2, fixtime) INCLUDE (geom) WHERE d_log2 >= 7;
-- coverage gap-scan: lead(fixtime) over the per-device pruned timeline without a sort
-- (an index that leads with the LOD level gives no pure fixtime order, which falls back to
-- an external sort: see the data-driven completeness detector in pruner.py).
CREATE INDEX IF NOT EXISTS km_pruned_fix_idx  ON km_pruned (server_id, deviceid, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_geom_idx ON km_pruned USING GIST (geom);

-- Partial GiST indexes, the single-table analogue of the 9 legacy physical LOD tables.
-- Each holds only the rows at or coarser than its tier, so a low-zoom MVT tile scans a
-- small slice instead of the full table. The pruned MVT query inlines `d_log2 >= N` as a
-- LITERAL so the planner matches these, and a tier without an index of its own is served
-- by the next finer one. Tier 3 (8 m) is the whole table: km_pruned_geom_idx. Naming is
-- the threshold's exponent, so adding a tier adds an index instead of renumbering.
-- Not every tier has one of each kind: each index costs disk and a write per bead it
-- holds, so add one only for a read that a measurement shows to need it.
--
-- Geometry alone: the box of a zoomed-in track patch (d4, d5).
CREATE INDEX IF NOT EXISTS km_pruned_geom_d5  ON km_pruned USING GIST (geom) WHERE d_log2 >= 5;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d4  ON km_pruned USING GIST (geom) WHERE d_log2 >= 4;

-- Place, device and time (btree_gist), and in INCLUDE every other column a tile reads, so
-- that a tile is an index-only scan. A coarse tier's rows are strewn over the whole table,
-- about one a page: fetched from the table, a tile over all time costs as many page reads
-- as it has points, and ran into the statement timeout on an archive larger than memory.
-- geom is there twice because the key holds only its box. The pruner's UPDATEs touch no
-- column of these, so they stay HOT. A column the MVT query selects from km_pruned has to
-- be added to all five.
CREATE INDEX IF NOT EXISTS km_pruned_geom_d12_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 12;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d10_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 10;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d8_i  ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 8;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d7_i  ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 7;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d6_i  ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 6;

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
