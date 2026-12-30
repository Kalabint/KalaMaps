-- Fuposta migrations: steps that turn a database made by an older fuposta into the shape the
-- other SQL files describe. Those files hold only the current shape; this file holds everything
-- that converts an older one. ingestor.py apply_schema() runs it first in _SQL_FILES (so also
-- `--schema-only` from start.sh), in the same transaction (and lock-timeout retry) as the rest,
-- on every start.
--
-- Removal rule: a step is deleted once every deployment has started on a build that contains
-- it and no backup older than that build is still to be restored; steps are deleted, never
-- edited.
--
-- Every step is a no-op when its table or function does not exist (a new database: the other
-- files create the table in its current shape right after) or the change is already made.
-- Columns a step adds are part of the CREATE TABLE of the schema files, in the order the steps
-- add them, so a new and a converted database have the same column order.
--
-- Not here: the rules-version remake (RULES_VERSION, prepare_rules, the rolling functions),
-- reconcile_prerolls, extension version updates (ingestor_schema.sql), and the DROP FUNCTION
-- lines that sit next to their CREATE OR REPLACE FUNCTION in ingestor.sql and
-- cell_discovery.sql: those drop the SAME signature, only so that a changed return type can be
-- replaced. A drop of a signature that is no longer created is a step below.

-- step 1 | since 2026-07-06 (1bdc0cfe) | km_h3_stats / km_h3_agg / km_h3_agg_all / km_h3_agg_by_dir without sum_dist (and sum_a_dt, sum_a2_dt, brake_t) -> with them
-- Forward-compat accumulators (line-hex occupancy + acceleration), additive, default 0: adding
-- them needs no schema rebuild. Idempotent ADD COLUMN IF NOT EXISTS = fast metadata-only add on
-- the existing tables (what they mean: ingestor_schema.sql).
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE tbl text; col text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['km_h3_stats','km_h3_agg','km_h3_agg_all','km_h3_agg_by_dir'] LOOP
        FOREACH col IN ARRAY CASE WHEN tbl = 'km_h3_agg_by_dir' THEN ARRAY['sum_dist']
                                  ELSE ARRAY['sum_dist','sum_a_dt','sum_a2_dt','brake_t'] END LOOP
            -- nested: the planner may evaluate tbl::regclass before the table test of an AND
            IF to_regclass(tbl) IS NOT NULL THEN
                IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = tbl::regclass
                                  AND attname = col AND NOT attisdropped) THEN
                    EXECUTE format('ALTER TABLE %I ADD COLUMN %I FLOAT8 NOT NULL DEFAULT 0', tbl, col);
                END IF;
            END IF;
        END LOOP;
    END LOOP;
END $$;

-- step 2 | since 2026-07-06 (1bdc0cfe) | km_h3_agg_all without a_digest_state -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_h3_agg_all', 'a_digest_state', 'tdigest']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;

-- step 3 | since 2026-07-06 (1bdc0cfe) | km_h3_agg / km_h3_stats without a_digest_state -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_h3_agg', 'a_digest_state', 'tdigest'],
    ['km_h3_stats', 'a_digest_state', 'tdigest']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;

-- step 4 | since 2026-12-04 (6133f7c0) | system_cursors without last_fixtime -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['system_cursors', 'last_fixtime', 'timestamp']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;

-- step 5 | since 2026-12-04 (cf2ada89) | km_h3_todo without hod -> dropped, ingestor.sql makes it anew
DO $$
BEGIN
  IF to_regclass('km_h3_todo') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns WHERE table_name = 'km_h3_todo' AND column_name = 'hod') THEN
    DROP TABLE km_h3_todo;  -- the shape before the hour of the day; derived, refilled from the data
  END IF;
END $$;

-- step 6 | since 2026-12-05 (45385fbc) | km_h3_todo without tries -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
BEGIN
  IF to_regclass('km_h3_todo') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'km_h3_todo'::regclass
                      AND attname = 'tries' AND NOT attisdropped) THEN
      ALTER TABLE km_h3_todo ADD COLUMN tries smallint NOT NULL DEFAULT 0;
    END IF;
  END IF;
END $$;

-- step 7 | since 2026-12-15 (2dba6ca0) | km_h3_todo without w -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
BEGIN
  IF to_regclass('km_h3_todo') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'km_h3_todo'::regclass
                      AND attname = 'w' AND NOT attisdropped) THEN
      ALTER TABLE km_h3_todo ADD COLUMN w bigint NOT NULL DEFAULT 1;
    END IF;
  END IF;
END $$;

-- step 8 | since 2026-12-15 (2dba6ca0) | km_h3_todo without ord -> with it
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
BEGIN
  IF to_regclass('km_h3_todo') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'km_h3_todo'::regclass
                      AND attname = 'ord' AND NOT attisdropped) THEN
      ALTER TABLE km_h3_todo ADD COLUMN ord double precision NULL;
    END IF;
  END IF;
END $$;

-- step 9 | since 2026-12-04 (6133f7c0) | km_device_hour_cells without n_points, sum_ids -> with them
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_device_hour_cells', 'n_points', 'INT NOT NULL DEFAULT 0'],
    ['km_device_hour_cells', 'sum_ids', 'BIGINT NOT NULL DEFAULT 0']] LOOP
    -- nested: the planner may evaluate c[1]::regclass before the table test of an AND
    IF to_regclass(c[1]) IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                        AND attname = c[2] AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
      END IF;
    END IF;
  END LOOP;
END $$;

-- step 10 | since 2026-12-04 (6133f7c0) | separate cell-discovery pass (function km_cell_discovery_chunk, cursor row 'cell_discovery') -> gone
-- The separate cell-discovery pass and its cursor are gone (folded into the ingest).
DROP FUNCTION IF EXISTS km_cell_discovery_chunk(text, bigint, int);
DO $$
BEGIN
  IF to_regclass('system_cursors') IS NOT NULL THEN
    DELETE FROM system_cursors WHERE worker_name = 'cell_discovery';
  END IF;
END $$;

-- step 11 | since 2026-07-06 (fbe64d39) | km_h3_agg_chunk(text,bigint,bigint,bigint) -> gone
DROP FUNCTION IF EXISTS km_h3_agg_chunk(text,bigint,bigint,bigint);

-- step 12 | since 2026-12-04 (6133f7c0) | km_h3_agg_chunk with timestamp bounds only -> the one with area, hour and cells
DROP FUNCTION IF EXISTS km_h3_agg_chunk(text,bigint,timestamp,bigint,timestamp,bigint);

-- step 13 | since 2026-12-04 (6133f7c0) | km_h3_segments with timestamp bounds only -> the one with area and hour
DROP FUNCTION IF EXISTS km_h3_segments(text,bigint,timestamp,bigint,timestamp,bigint);

-- step 14 | since 2026-12-04 (cf2ada89) | km_h3_lock_all() -> km_h3_lock_regions
DROP FUNCTION IF EXISTS km_h3_lock_all();

-- step 15 | since 2026-07-06 (fbe64d39) | km_h3_ingest_chunk(server, device, chunk) -> the one with mode and try
DROP FUNCTION IF EXISTS km_h3_ingest_chunk(text,bigint,int);

-- step 16 | since 2026-12-04 (6133f7c0) | km_h3_ingest_chunk(server, device, chunk, mode) -> the one with try
DROP FUNCTION IF EXISTS km_h3_ingest_chunk(text,bigint,int,text);

-- step 17 | since 2026-12-15 (2dba6ca0) | km_h3_cell_weight(bigint, smallint) -> (bigint, integer)
-- p_hod is an integer (see km_h3_cell_weight in ingestor.sql): a smallint overload left behind
-- would make every call with an integer literal ambiguous.
DROP FUNCTION IF EXISTS km_h3_cell_weight(bigint, smallint);

-- step 18 | since 2026-12-04 (08684fcd) | km_h3_recompute(server, device, hours, mode) -> km_h3_queue_changed
DROP FUNCTION IF EXISTS km_h3_recompute(text, bigint, timestamp[], text);

-- step 19 | since 2026-12-04 (cf2ada89) | km_h3_recompute(server, device, hours, mode, boolean) -> km_h3_queue_changed
DROP FUNCTION IF EXISTS km_h3_recompute(text, bigint, timestamp[], text, boolean);
