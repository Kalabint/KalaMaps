-- LOD ladder: rank-keyed -> threshold-keyed, plus four new tiers.
-- Design: docs/design/lod-tier-ladder.md
--
-- SCOPE: km_tiers + km_pruned.
--
-- Run once. NOT idempotent past the column rename: the value remap is a
-- bijection on the OLD domain, so a second run maps 13 -> NULL and wrecks the
-- table. The rename failing is the guard — it errors if already applied.

BEGIN;

-- ── 1. km_tiers: key by log2(distance_m) ──────────────────────────────────────
ALTER TABLE km_tiers RENAME COLUMN lod_level TO log2_m;

-- Existing rows carry ranks 0..8; restate each as its own threshold's exponent.
-- Two steps: the PK is checked per row, and the target range overlaps the source
-- (old rank 3 -> 8, while old rank 8 still holds 8), so park them out of range first.
UPDATE km_tiers SET log2_m = log2_m + 100;
UPDATE km_tiers SET log2_m = (ln(distance_m) / ln(2))::int;

-- The four new tiers (32768/16384/4096/2048) are NOT inserted here — see step 4.
-- A tier row is a promise that the tier holds rows, and km_tiers is read two ways
-- that both break on an empty one:
--   resolvePrunedTier picks the finest tier whose min_zoom <= z, so an empty tier
--   owning a zoom returns nothing but the window's first and last fix;
--   getLayerConfig pairs each tier's min_zoom with the NEXT one's as the bracket
--   ceiling, so it requires min_zoom to ascend — parking an empty tier at a high
--   min_zoom to dodge the first problem scrambles the bracket table and makes
--   zoomBracket return 0 for every zoom, which silently disables viewport
--   refinement in LodTrackLoader.
-- Until the reprune, 8192 m covers z0-7: the measured fallback, 1,198 ms at z7
-- and 2,313 ms at z6.
UPDATE km_tiers SET min_zoom = v.z FROM (VALUES
    (13,0),(10,8),(9,9),(8,10),(7,11),(6,12),(5,14),(4,18),(3,19)
) AS v(lvl, z) WHERE km_tiers.log2_m = v.lvl;

-- ── 2. km_pruned: drop the rank-predicate indexes BEFORE the rewrite ──────────
-- The UPDATE below touches every row; maintaining eight GiST indexes through it
-- costs more than rebuilding them once.
DROP INDEX IF EXISTS km_pruned_geom_lod0;
DROP INDEX IF EXISTS km_pruned_geom_lod1;
DROP INDEX IF EXISTS km_pruned_geom_lod2;
DROP INDEX IF EXISTS km_pruned_geom_lod3;
DROP INDEX IF EXISTS km_pruned_geom_lod4;
DROP INDEX IF EXISTS km_pruned_geom_lod5;
DROP INDEX IF EXISTS km_pruned_geom_lod6;
DROP INDEX IF EXISTS km_pruned_geom_lod7;
DROP INDEX IF EXISTS km_pruned_d_idx;
DROP INDEX IF EXISTS km_pruned_t_idx;

ALTER TABLE km_pruned RENAME COLUMN d_level TO d_log2;
ALTER TABLE km_pruned RENAME COLUMN t_level TO t_log2;

-- Rank -> exponent. t_log2 carries the DISTANCE key of the tier whose cadence a
-- dwell bead satisfies (the time ladder repeats 64 min five times, so
-- log2(time_min) is not unique and cannot key a tier).
UPDATE km_pruned SET
    d_log2 = CASE d_log2
        WHEN 0 THEN 13 WHEN 1 THEN 10 WHEN 2 THEN 9 WHEN 3 THEN 8 WHEN 4 THEN 7
        WHEN 5 THEN 6  WHEN 6 THEN 5  WHEN 7 THEN 4 WHEN 8 THEN 3 END,
    t_log2 = CASE t_log2
        WHEN 0 THEN 13 WHEN 1 THEN 10 WHEN 2 THEN 9 WHEN 3 THEN 8 WHEN 4 THEN 7
        WHEN 5 THEN 6  WHEN 6 THEN 5  WHEN 7 THEN 4 WHEN 8 THEN 3 END;

COMMIT;

-- ── 3. Rebuild, outside the transaction ──────────────────────────────────────
-- Predicates flip with the key: `d_level <= N` becomes `d_log2 >= N`, and the
-- subset property inverts to {d_log2 >= L} subset-of {d_log2 >= L-1}.
-- Tier 3 (8 m) is the whole table, so km_pruned_geom_idx already serves it.
CREATE INDEX IF NOT EXISTS km_pruned_d_idx ON km_pruned (server_id, deviceid, d_log2, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_t_idx ON km_pruned (server_id, deviceid, t_log2, fixtime);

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

VACUUM ANALYZE km_pruned;

-- ── 4. Finishing the ladder — INSERT AND REPRUNE TOGETHER ────────────────────
-- The four coarse tiers go in only alongside the reprune that fills them, in one
-- step, so km_tiers never describes a tier that holds no rows:
--
--   INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES
--       (15, 32768, 8192, 0), (14, 16384, 4096, 4), (12, 4096, 1024, 6), (11, 2048, 512, 7);
--   UPDATE km_tiers SET min_zoom = 5 WHERE log2_m = 13;
--   -- then re-run assign_levels over the rows at d_log2 >= 10
--
-- Insert them without repruning and z0-4/z6/z7 render nothing; park them out of
-- the way instead and getLayerConfig's ascending-min_zoom assumption breaks,
-- which disables viewport refinement everywhere. Neither half stands alone.
