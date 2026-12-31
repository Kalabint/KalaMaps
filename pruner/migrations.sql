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
-- No step drops an index of km_pruned: DROP INDEX in this transaction would hold every
-- reader up. A step builds the replacement, and pruner.py drops the names in
-- REPLACED_INDEXES after the commit, so old and new stand side by side for a while (or, a
-- drop failing, until a later start). A step's names leave that list with the step.
--
-- Not here: run_reprune on jobs of an older shape, the verify_archive / _move_credit repairs,
-- and the NULL skipped_idsum of older beads (checked by count): all run-time handling of old
-- data, not schema conversion.

-- step 4 | since 2026-12-28 | km_pruned with d_idx, t_idx, d7_idx or geom_d7/d8/d10/d12/d13 -> d7_i
-- Indexes no read needs, each a write per bead and, together, much of the archive's disk.
-- The new one is built first, so no page is slow in between: the build takes a SHARE lock
-- (reads go on, writes to km_pruned wait until the start-up transaction commits).
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF to_regclass('km_pruned_d7_i') IS NULL THEN
    CREATE INDEX km_pruned_d7_i ON km_pruned (server_id, deviceid, d_log2, fixtime) INCLUDE (geom) WHERE d_log2 >= 7;
  END IF;
END $$;

-- step 5 | since 2026-12-28 | km_pruned with geom_d6/d9/d11/d14/d15 or geom_*_c -> geom_d*_i
-- The coarse tiers' indexes carry what a tile reads (schema.sql). Built before the old ones
-- go, as in step 4: writes to km_pruned wait meanwhile, and the disk holds both sets. Done
-- once all five stand, whether or not the old ones are gone yet.
-- An index-only scan needs all-visible pages: the table gets the vacuum setting of schema.sql
-- here, once, and pruner.py vacuums it after the commit.
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF to_regclass('km_pruned_geom_d6_i') IS NOT NULL AND to_regclass('km_pruned_geom_d7_i') IS NOT NULL
     AND to_regclass('km_pruned_geom_d8_i') IS NOT NULL AND to_regclass('km_pruned_geom_d10_i') IS NOT NULL
     AND to_regclass('km_pruned_geom_d12_i') IS NOT NULL THEN RETURN; END IF;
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
END $$;

-- step 6 | since 2026-12-30 | km_pruned without att_compressed (value notes) -> with it
-- Nullable without a default: the catalogue only, no row is rewritten. It takes an exclusive
-- lock for that, even with IF NOT EXISTS and the column there, hence the test first. Last, so
-- that the lock is not held while the steps above build their indexes.
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('km_pruned')
              AND attname = 'att_compressed' AND NOT attisdropped) THEN RETURN; END IF;
  ALTER TABLE km_pruned ADD COLUMN att_compressed jsonb;
END $$;

-- step 7 | since 2026-12-31 | km_pruned without analyze settings -> with them
-- Why: schema.sql, km_pruned. Set once, so an owner's own value outlasts the next start and a
-- start asks for no lock. Readers and writers do not wait for the lock this takes.
DO $$
BEGIN
  IF to_regclass('km_pruned') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('km_pruned')
              AND reloptions::text LIKE '%autovacuum_analyze_scale_factor%') THEN RETURN; END IF;
  ALTER TABLE km_pruned SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50000);
END $$;
