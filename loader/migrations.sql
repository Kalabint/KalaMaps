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
--
-- Not here: loader.py heal_grow_floor() (HEAL_GROW_FLOOR_SQL), a one-off data repair at
-- startup. It takes a parameter (TRIM_TRAIL), reads km_pruned and km_devices (other services'
-- tables, only present once they have started), returns the healed rows for the log, and is
-- unit-tested as Python, so it stays in loader.py and runs right after this file and
-- schema.sql. It needs the grow_floor column of step 1.

-- step 1 | since 2026-07-08 (30e5e0db) | km_loader_state without grow_floor -> with it
-- grow_floor: the lowest coverage floor swept from whose rows are still held (what it means:
-- schema.sql, km_loader_state).
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_loader_state', 'grow_floor', 'timestamp without time zone']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;
