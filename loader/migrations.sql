-- Loader migrations: steps that turn a database made by an older loader into the shape
-- schema.sql describes. schema.sql holds only the current shape; this file holds everything
-- that converts an older one. loader.py bootstrap() runs it first, in the same transaction
-- (and lock-timeout retry) as schema.sql, on every start.
--
-- Removal rule: a step is deleted once every deployment has started on a build that contains
-- it and no backup older than that build is still to be restored; steps are deleted, never
-- edited.
--
-- Every step is a no-op when its table does not exist (a new database: schema.sql creates the
-- table in its current shape right after) or the change is already made.

-- step 2 | since 2026-12-31 | km_positions without analyze settings -> with them
-- Why: schema.sql, km_positions. Set once, so an owner's own value outlasts the next start and a
-- start asks for no lock. Readers and writers do not wait for the lock this takes.
DO $$
BEGIN
  IF to_regclass('km_positions') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('km_positions')
              AND reloptions::text LIKE '%autovacuum_analyze_scale_factor%') THEN RETURN; END IF;
  ALTER TABLE km_positions SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50000);
END $$;
