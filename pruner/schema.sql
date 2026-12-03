-- kalamaps_pruner owned tables (kalamaps_db). Idempotent: bootstrapped on every
-- start. km_positions belongs to the loader, not here.

CREATE EXTENSION IF NOT EXISTS postgis;
-- btree_gist lets the composite tile indexes below carry deviceid/fixtime
-- alongside geom in one GiST.
CREATE EXTENSION IF NOT EXISTS btree_gist;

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

-- Composite tile indexes for the zooms the map serves hottest (z6-z13 resolve to
-- tiers 12/10/8/7/6). The MVT query filters device + time + bbox together; a
-- geom-only partial answers just the bbox, so the planner BitmapAnds it against a
-- btree and pays for the btree's full device+time slice - measured at z8, all
-- devices: km_pruned_t_idx scanned many entries in 1.6 s of a 2.0 s tile.
-- With deviceid+fixtime inside the GiST (btree_gist) all three predicates resolve
-- in one scan: same tiles measured 1,998 -> 376 ms (z8), 586 -> 79 ms (z11),
-- 291 -> 135 ms (z6), 311 -> 177 ms (z10), 66 -> 30 ms (z12). +1,033 MB across
-- the five, on rows at d_log2 >= 6 only, so the pruner's fine-end writes touch
-- none of them. Plain CREATE INDEX blocks writes while building; on a running instance
-- build them CONCURRENTLY by hand first and these lines no-op.
CREATE INDEX IF NOT EXISTS km_pruned_geom_d12_c ON km_pruned USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= 12;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d10_c ON km_pruned USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= 10;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d8_c  ON km_pruned USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= 8;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d7_c  ON km_pruned USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= 7;
CREATE INDEX IF NOT EXISTS km_pruned_geom_d6_c  ON km_pruned USING GIST (geom, deviceid, fixtime) WHERE d_log2 >= 6;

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

-- The archive's gaps, derived from the data alone: for each bead whose fixtime is in
-- [p_from, p_to), the gap since the previous bead (rows sharing a fixtime ordered by
-- id), the clean rows the input cache holds in it, and what the bead claims
-- (skipped_points: the clean rows since the previous bead, credited forward by the
-- pruner). rows = claim: archived. rows > claim: rows the archive does not hold (a
-- hole, a late upload) -- the pruner repairs it. rows < claim: rows already deleted
-- from the input cache. The first bead's gap has no start (start_* NULL). One
-- definition for the pruner's repair and the loader's deletion. plpgsql: its body is
-- not checked at creation, so the pruner can create it before the loader's table exists.
CREATE OR REPLACE FUNCTION km_archive_gaps(
    p_server text, p_device bigint, p_from timestamp, p_to timestamp)
RETURNS TABLE (start_fixtime timestamp, start_id bigint, end_fixtime timestamp,
               end_id bigint, claim bigint, rows_in_gap bigint)
LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
BEGIN
    RETURN QUERY
    WITH prev AS (
        SELECT fixtime, id FROM km_pruned
        WHERE server_id = p_server AND deviceid = p_device AND fixtime < p_from
        ORDER BY fixtime DESC, id DESC LIMIT 1
    ),
    beads AS (
        SELECT fixtime, id, coalesce(skipped_points, 0)::bigint AS claim, true AS inside
        FROM km_pruned
        WHERE server_id = p_server AND deviceid = p_device
          AND fixtime >= p_from AND fixtime < p_to
        UNION ALL
        SELECT fixtime, id, 0, false FROM prev
    ),
    g AS (
        SELECT lag(fixtime) OVER w AS sf, lag(id) OVER w AS si,
               fixtime AS ef, id AS ei, claim, inside
        FROM beads WINDOW w AS (ORDER BY fixtime, id)
    )
    SELECT g.sf, g.si, g.ef, g.ei, g.claim,
           (SELECT count(*) FROM km_positions p
             WHERE p.server_id = p_server AND p.deviceid = p_device AND p.is_spike = false
               AND p.fixtime <= g.ef AND (p.fixtime, p.id) < (g.ef, g.ei)
               AND (g.sf IS NULL OR (p.fixtime >= g.sf AND (p.fixtime, p.id) > (g.sf, g.si))))
    FROM g WHERE g.inside
    ORDER BY g.ef, g.ei;
END
$$;
