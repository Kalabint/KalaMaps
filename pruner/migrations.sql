-- Pruner migrations: steps that turn a database made by an older pruner into the shape
-- schema.sql describes. schema.sql holds only the current shape; this file holds everything
-- that converts an older one. pruner.py bootstrap() runs it first, in the same transaction
-- (and lock-timeout retry) as schema.sql, on every start.
--
-- Removal rule: a step is deleted once every deployment has started on a build that contains
-- it and no backup older than that build is still to be restored; steps are deleted, never
-- edited.
--
-- Every step is a no-op when its table or function does not exist (a new database: schema.sql
-- creates the table in its current shape right after) or the change is already made.
--
-- Left in schema.sql on purpose: km_pruner_state.backfill_at, a column no longer written
-- (prune_gaps replaced the chain that wrote it), kept so a database that has it and a backup
-- that has it both fit. It is a leftover, not a step: nothing converts to or from it.
--
-- Not run at startup (the last section below): the LOD-ladder conversion,
-- by hand and not idempotent. It is kept here as a comment for restoring a backup older than it.
--
-- Not here: pruner.py _has_notes (a km_pruned made without att_compressed keeps working),
-- run_reprune on jobs of an older shape, the verify_archive / _move_credit repairs, and the
-- NULL skipped_idsum of beads written before step 3 (checked by count): all run-time
-- handling of old data, not schema conversion.

-- step 1 | since 2026-06-19 (4933c95f) | km_pruned / km_pruner_state without server_id -> dropped, schema.sql makes them anew
-- Migration: an old-shape km_pruned / km_pruner_state (no server_id, integer
-- deviceid, keyed (deviceid,id)) is DROPPED and recreated by schema.sql in the composite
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

-- step 2 | since 2026-12-03 (584d7756) | database function km_archive_gaps present -> gone
-- km_archive_gaps, a database function some builds created for the archive check, is
-- gone: the pruner runs that query itself (archive_gaps in pruner.py).
DROP FUNCTION IF EXISTS km_archive_gaps(text, bigint, timestamp, timestamp);

-- step 3 | since 2026-12-04 (cb748330) | km_pruned without skipped_idsum -> with it
-- The ids' sum beside the count: the same number of different rows (rows deleted, as many
-- others arrived) changes it. Beads written before it existed keep NULL, checked by count.
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_pruned', 'skipped_idsum', 'bigint']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;

-- step 4 | since 2026-12-28 | km_pruned with d_idx, t_idx or geom_d7/d8/d10/d12/d13 -> d7_i
-- Indexes no read needs, each a write per bead and, together, much of the archive's disk.
-- The new one is built first, so no page is slow in between: the build takes a SHARE lock
-- (reads go on, writes to km_pruned wait until the start-up transaction commits). The drop
-- needs ACCESS EXCLUSIVE, held from then to the commit that follows. A long reader makes it
-- time out; retried here, because the whole transaction starting over would build again.
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF to_regclass('km_pruned_d7_i') IS NULL THEN
    CREATE INDEX km_pruned_d7_i ON km_pruned (server_id, deviceid, d_log2, fixtime) INCLUDE (geom) WHERE d_log2 >= 7;
  END IF;
  IF coalesce(to_regclass('km_pruned_d_idx'), to_regclass('km_pruned_t_idx'),
              to_regclass('km_pruned_geom_d7'), to_regclass('km_pruned_geom_d8'),
              to_regclass('km_pruned_geom_d10'), to_regclass('km_pruned_geom_d12'),
              to_regclass('km_pruned_geom_d13')) IS NULL THEN RETURN; END IF;
  LOOP
    BEGIN
      DROP INDEX IF EXISTS km_pruned_d_idx, km_pruned_t_idx, km_pruned_geom_d7,
        km_pruned_geom_d8, km_pruned_geom_d10, km_pruned_geom_d12, km_pruned_geom_d13;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE LOG 'km_pruned: a reader holds the table, dropping the old indexes again in 5 s';
      PERFORM pg_sleep(5);
    END;
  END LOOP;
END $$;

-- step 5 | since 2026-12-28 | km_pruned with geom_d6/d9/d11/d14/d15 or geom_*_c -> geom_d*_i
-- The coarse tiers' indexes carry what a tile reads (schema.sql). Built before the old ones
-- go, as in step 4: writes to km_pruned wait meanwhile, and the disk holds both sets.
-- An index-only scan needs all-visible pages: the table gets the vacuum setting of schema.sql
-- here, once, and pruner.py vacuums it after the commit.
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF coalesce(to_regclass('km_pruned_geom_d6'), to_regclass('km_pruned_geom_d6_c'),
              to_regclass('km_pruned_geom_d7_c'), to_regclass('km_pruned_geom_d8_c'),
              to_regclass('km_pruned_geom_d9'), to_regclass('km_pruned_geom_d10_c'),
              to_regclass('km_pruned_geom_d11'), to_regclass('km_pruned_geom_d12_c'),
              to_regclass('km_pruned_geom_d14'), to_regclass('km_pruned_geom_d15')) IS NULL THEN RETURN; END IF;
  CREATE EXTENSION IF NOT EXISTS btree_gist;
  ALTER TABLE km_pruned SET (autovacuum_vacuum_insert_scale_factor = 0.02);
  CREATE INDEX IF NOT EXISTS km_pruned_geom_d12_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 12;
  CREATE INDEX IF NOT EXISTS km_pruned_geom_d10_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 10;
  CREATE INDEX IF NOT EXISTS km_pruned_geom_d8_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 8;
  CREATE INDEX IF NOT EXISTS km_pruned_geom_d7_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 7;
  CREATE INDEX IF NOT EXISTS km_pruned_geom_d6_i ON km_pruned USING GIST (geom, deviceid, fixtime)
    INCLUDE (geom, server_id, id, speed, course, altitude, d_log2) WHERE d_log2 >= 6;
  LOOP
    BEGIN
      DROP INDEX IF EXISTS km_pruned_geom_d6, km_pruned_geom_d6_c, km_pruned_geom_d7_c,
        km_pruned_geom_d8_c, km_pruned_geom_d9, km_pruned_geom_d10_c,
        km_pruned_geom_d11, km_pruned_geom_d12_c, km_pruned_geom_d14,
        km_pruned_geom_d15;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE LOG 'km_pruned: a reader holds the table, dropping the old indexes again in 5 s';
      PERFORM pg_sleep(5);
    END;
  END LOOP;
END $$;

-- step 6 | since 2026-12-28 | km_pruned with d7_idx -> d7_i
-- The same keys with geom in the leaf (schema.sql): one of the two is enough. Built before
-- the old one goes, and the drop retried, as in step 4.
DO $$
BEGIN
  IF to_regclass('km_pruned_d7_idx') IS NULL THEN RETURN; END IF;
  CREATE INDEX IF NOT EXISTS km_pruned_d7_i ON km_pruned (server_id, deviceid, d_log2, fixtime)
    INCLUDE (geom) WHERE d_log2 >= 7;
  LOOP
    BEGIN
      DROP INDEX IF EXISTS km_pruned_d7_idx;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE LOG 'km_pruned: a reader holds the table, dropping the old indexes again in 5 s';
      PERFORM pg_sleep(5);
    END;
  END LOOP;
END $$;

-- ============================================================================================
-- NOT RUN: applied by hand (902c13cb), kept for restoring older backups.
-- Everything below is a comment. LOD ladder: rank-keyed -> threshold-keyed. A backup from
-- before it is converted by running this text by hand (uncommented, in psql), then
-- pruner/reprune_coarse_tiers.py for the four coarse tiers. Not idempotent (see its SCOPE
-- note), so it never runs at startup.
-- ============================================================================================
--
-- -- LOD ladder: rank-keyed -> threshold-keyed, plus four new tiers.
-- -- Design: docs/design/lod-tier-ladder.md
-- --
-- -- SCOPE: km_tiers + km_pruned.
-- --
-- -- Run once. NOT idempotent past the column rename: the value remap is a
-- -- bijection on the OLD domain, so a second run maps 13 -> NULL and wrecks the
-- -- table. The rename failing is the guard — it errors if already applied.
--
-- BEGIN;
--
-- -- ── 1. km_tiers: key by log2(distance_m) ──────────────────────────────────────
-- ALTER TABLE km_tiers RENAME COLUMN lod_level TO log2_m;
--
-- -- Existing rows carry ranks 0..8; restate each as its own threshold's exponent.
-- -- Two steps: the PK is checked per row, and the target range overlaps the source
-- -- (old rank 3 -> 8, while old rank 8 still holds 8), so park them out of range first.
-- UPDATE km_tiers SET log2_m = log2_m + 100;
-- UPDATE km_tiers SET log2_m = (ln(distance_m) / ln(2))::int;
--
-- -- The four new tiers (32768/16384/4096/2048) are NOT inserted here — see step 4.
-- -- A tier row is a promise that the tier holds rows, and km_tiers is read two ways
-- -- that both break on an empty one:
-- --   resolvePrunedTier picks the finest tier whose min_zoom <= z, so an empty tier
-- --   owning a zoom returns nothing but the window's first and last fix;
-- --   getLayerConfig pairs each tier's min_zoom with the NEXT one's as the bracket
-- --   ceiling, so it requires min_zoom to ascend — parking an empty tier at a high
-- --   min_zoom to dodge the first problem scrambles the bracket table and makes
-- --   zoomBracket return 0 for every zoom, which silently disables viewport
-- --   refinement in LodTrackLoader.
-- -- Until the reprune, 8192 m covers z0-7: the measured fallback, 1,198 ms at z7
-- -- and 2,313 ms at z6.
-- UPDATE km_tiers SET min_zoom = v.z FROM (VALUES
--     (13,0),(10,8),(9,9),(8,10),(7,11),(6,12),(5,14),(4,18),(3,19)
-- ) AS v(lvl, z) WHERE km_tiers.log2_m = v.lvl;
--
-- -- ── 2. km_pruned: drop the rank-predicate indexes BEFORE the rewrite ──────────
-- -- The UPDATE below touches every row; maintaining eight GiST indexes through it
-- -- costs more than rebuilding them once.
-- DROP INDEX IF EXISTS km_pruned_geom_lod0;
-- DROP INDEX IF EXISTS km_pruned_geom_lod1;
-- DROP INDEX IF EXISTS km_pruned_geom_lod2;
-- DROP INDEX IF EXISTS km_pruned_geom_lod3;
-- DROP INDEX IF EXISTS km_pruned_geom_lod4;
-- DROP INDEX IF EXISTS km_pruned_geom_lod5;
-- DROP INDEX IF EXISTS km_pruned_geom_lod6;
-- DROP INDEX IF EXISTS km_pruned_geom_lod7;
-- DROP INDEX IF EXISTS km_pruned_d_idx;
-- DROP INDEX IF EXISTS km_pruned_t_idx;
--
-- ALTER TABLE km_pruned RENAME COLUMN d_level TO d_log2;
-- ALTER TABLE km_pruned RENAME COLUMN t_level TO t_log2;
--
-- -- Rank -> exponent. t_log2 carries the DISTANCE key of the tier whose cadence a
-- -- dwell bead satisfies (the time ladder repeats 64 min five times, so
-- -- log2(time_min) is not unique and cannot key a tier).
-- UPDATE km_pruned SET
--     d_log2 = CASE d_log2
--         WHEN 0 THEN 13 WHEN 1 THEN 10 WHEN 2 THEN 9 WHEN 3 THEN 8 WHEN 4 THEN 7
--         WHEN 5 THEN 6  WHEN 6 THEN 5  WHEN 7 THEN 4 WHEN 8 THEN 3 END,
--     t_log2 = CASE t_log2
--         WHEN 0 THEN 13 WHEN 1 THEN 10 WHEN 2 THEN 9 WHEN 3 THEN 8 WHEN 4 THEN 7
--         WHEN 5 THEN 6  WHEN 6 THEN 5  WHEN 7 THEN 4 WHEN 8 THEN 3 END;
--
-- COMMIT;
--
-- -- ── 3. Rebuild, outside the transaction ──────────────────────────────────────
-- -- Predicates flip with the key: `d_level <= N` becomes `d_log2 >= N`, and the
-- -- subset property inverts to {d_log2 >= L} subset-of {d_log2 >= L-1}.
-- -- Tier 3 (8 m) is the whole table, so km_pruned_geom_idx already serves it.
-- CREATE INDEX IF NOT EXISTS km_pruned_d_idx ON km_pruned (server_id, deviceid, d_log2, fixtime);
-- CREATE INDEX IF NOT EXISTS km_pruned_t_idx ON km_pruned (server_id, deviceid, t_log2, fixtime);
--
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d15 ON km_pruned USING GIST (geom) WHERE d_log2 >= 15;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d14 ON km_pruned USING GIST (geom) WHERE d_log2 >= 14;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d13 ON km_pruned USING GIST (geom) WHERE d_log2 >= 13;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d12 ON km_pruned USING GIST (geom) WHERE d_log2 >= 12;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d11 ON km_pruned USING GIST (geom) WHERE d_log2 >= 11;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d10 ON km_pruned USING GIST (geom) WHERE d_log2 >= 10;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d9  ON km_pruned USING GIST (geom) WHERE d_log2 >= 9;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d8  ON km_pruned USING GIST (geom) WHERE d_log2 >= 8;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d7  ON km_pruned USING GIST (geom) WHERE d_log2 >= 7;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d6  ON km_pruned USING GIST (geom) WHERE d_log2 >= 6;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d5  ON km_pruned USING GIST (geom) WHERE d_log2 >= 5;
-- CREATE INDEX IF NOT EXISTS km_pruned_geom_d4  ON km_pruned USING GIST (geom) WHERE d_log2 >= 4;
--
-- VACUUM ANALYZE km_pruned;
--
-- -- ── 4. Finishing the ladder — INSERT AND REPRUNE TOGETHER ────────────────────
-- -- The four coarse tiers go in only alongside the reprune that fills them, in one
-- -- step, so km_tiers never describes a tier that holds no rows:
-- --
-- --   INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES
-- --       (15, 32768, 8192, 0), (14, 16384, 4096, 4), (12, 4096, 1024, 6), (11, 2048, 512, 7);
-- --   UPDATE km_tiers SET min_zoom = 5 WHERE log2_m = 13;
-- --   -- then re-run assign_levels over the rows at d_log2 >= 10
-- --
-- -- Insert them without repruning and z0-4/z6/z7 render nothing; park them out of
-- -- the way instead and getLayerConfig's ascending-min_zoom assumption breaks,
-- -- which disables viewport refinement everywhere. Neither half stands alone.
