-- Materialized views for H3 heatmap tile queries.
--
-- Four views cover all 6 query routing paths with indexed lookups:
--   "kalaMaps_h3_Stats_all"        → collapse=all, no direction
--   "kalaMaps_h3_Stats_by_dir"     → collapse=all, direction set
--   "kalaMaps_h3_Stats_24h"        → collapse=day, no direction
--   "kalaMaps_h3_Stats_24h_by_dir" → collapse=day, direction set
--
-- Each view pre-computes h3_cell_to_parent at all display resolutions (r4..r12)
-- so the viewport filter becomes a pure index scan (no function call per row).
-- UNIQUE indexes are required for REFRESH MATERIALIZED VIEW CONCURRENTLY.
--
-- Create the base table if it doesn't exist yet (ingestor may not have started).
-- The ingestor's own CREATE TABLE IF NOT EXISTS is a no-op once this runs.
-- Mat-views are created empty here and populated once data arrives.
CREATE TABLE IF NOT EXISTS public."kalaMaps_h3_Stats" (
    h3_index        BIGINT      NOT NULL,
    time_bin        SMALLINT    NOT NULL,
    direction_bin   SMALLINT    NOT NULL,
    device_id       BIGINT      NOT NULL,
    lowest_fixtime  TIMESTAMP   NOT NULL,
    highest_fixtime TIMESTAMP   NOT NULL,
    highest_pos_id  BIGINT      NOT NULL,
    n               INT         NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,
    m2              FLOAT8      NOT NULL DEFAULT 0,
    sum_cos         FLOAT8      NOT NULL DEFAULT 0,
    sum_sin         FLOAT8      NOT NULL DEFAULT 0,
    t_digest_state  tdigest,
    PRIMARY KEY (h3_index, time_bin, direction_bin, device_id)
);

DO $$
BEGIN

  -- ── 1. All-time, no direction ────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_all') THEN
    CREATE MATERIALIZED VIEW "kalaMaps_h3_Stats_all" AS
    SELECT
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY h3_index;

    CREATE UNIQUE INDEX ON "kalaMaps_h3_Stats_all" (h3_index);
    CREATE INDEX ON "kalaMaps_h3_Stats_all" (cell_r4);
    CREATE INDEX ON "kalaMaps_h3_Stats_all" (cell_r6);
    CREATE INDEX ON "kalaMaps_h3_Stats_all" (cell_r8);
    CREATE INDEX ON "kalaMaps_h3_Stats_all" (cell_r10);
    CREATE INDEX ON "kalaMaps_h3_Stats_all" (cell_r12);
    RAISE NOTICE 'Created "kalaMaps_h3_Stats_all"';
  END IF;

  -- ── 2. All-time, per direction ───────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_by_dir') THEN
    CREATE MATERIALIZED VIEW "kalaMaps_h3_Stats_by_dir" AS
    SELECT
      direction_bin,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY direction_bin, h3_index;

    CREATE UNIQUE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, h3_index);
    CREATE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, cell_r4);
    CREATE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, cell_r6);
    CREATE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, cell_r8);
    CREATE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, cell_r10);
    CREATE INDEX ON "kalaMaps_h3_Stats_by_dir" (direction_bin, cell_r12);
    RAISE NOTICE 'Created "kalaMaps_h3_Stats_by_dir"';
  END IF;

  -- ── 3. Hour-of-day, no direction ────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_24h') THEN
    CREATE MATERIALIZED VIEW "kalaMaps_h3_Stats_24h" AS
    SELECT
      (time_bin % 24)::smallint                      AS hour_of_day,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY hour_of_day, h3_index;

    CREATE UNIQUE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, h3_index);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, cell_r4);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, cell_r6);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, cell_r8);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, cell_r10);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h" (hour_of_day, cell_r12);
    RAISE NOTICE 'Created "kalaMaps_h3_Stats_24h"';
  END IF;

  -- ── 4. Hour-of-day, per direction ───────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_24h_by_dir') THEN
    CREATE MATERIALIZED VIEW "kalaMaps_h3_Stats_24h_by_dir" AS
    SELECT
      (time_bin % 24)::smallint                      AS hour_of_day,
      direction_bin,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY hour_of_day, direction_bin, h3_index;

    CREATE UNIQUE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, h3_index);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, cell_r4);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, cell_r6);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, cell_r8);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, cell_r10);
    CREATE INDEX ON "kalaMaps_h3_Stats_24h_by_dir" (hour_of_day, direction_bin, cell_r12);
    RAISE NOTICE 'Created "kalaMaps_h3_Stats_24h_by_dir"';
  END IF;

END $$;
