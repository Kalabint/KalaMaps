-- Materialized views for H3 heatmap tile queries.
--
-- Four views cover all 6 query routing paths with indexed lookups:
--   kalamaps_h3_stats_all        → collapse=all, no direction
--   kalamaps_h3_stats_by_dir     → collapse=all, direction set
--   kalamaps_h3_stats_24h        → collapse=day, no direction
--   kalamaps_h3_stats_24h_by_dir → collapse=day, direction set
--
-- Each view pre-computes h3_cell_to_parent at all display resolutions (r4..r12)
-- so the viewport filter becomes a pure index scan (no function call per row).
-- UNIQUE indexes are required for REFRESH MATERIALIZED VIEW CONCURRENTLY.
--
-- Guard: if kalamaps_h3_stats does not yet exist (ingestor not started),
-- this is a no-op; the views will be created empty and populated by
-- the hourly pg_cron refresh job once data arrives.

DO $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'kalamaps_h3_stats'
  ) THEN
    RAISE NOTICE '28-h3-stats-mat-views: kalamaps_h3_stats not yet present, skipping.';
    RETURN;
  END IF;

  -- ── 1. All-time, no direction ────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_all') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_all AS
    SELECT
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::text  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::text  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::text  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::text AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::text AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM kalamaps_h3_stats
    GROUP BY h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_all (h3_index);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r4);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r6);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r8);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r10);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r12);
    RAISE NOTICE 'Created kalamaps_h3_stats_all';
  END IF;

  -- ── 2. All-time, per direction ───────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_by_dir') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_by_dir AS
    SELECT
      direction_bin,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::text  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::text  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::text  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::text AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::text AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM kalamaps_h3_stats
    GROUP BY direction_bin, h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, h3_index);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r4);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r6);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r8);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r10);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r12);
    RAISE NOTICE 'Created kalamaps_h3_stats_by_dir';
  END IF;

  -- ── 3. Hour-of-day, no direction ────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_24h') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_24h AS
    SELECT
      (time_bin % 24)::smallint                      AS hour_of_day,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::text  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::text  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::text  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::text AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::text AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM kalamaps_h3_stats
    GROUP BY hour_of_day, h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_24h (hour_of_day, h3_index);
    CREATE INDEX ON kalamaps_h3_stats_24h (hour_of_day, cell_r4);
    CREATE INDEX ON kalamaps_h3_stats_24h (hour_of_day, cell_r6);
    CREATE INDEX ON kalamaps_h3_stats_24h (hour_of_day, cell_r8);
    CREATE INDEX ON kalamaps_h3_stats_24h (hour_of_day, cell_r10);
    CREATE INDEX ON kalamaps_h3_stats_24h (hour_of_day, cell_r12);
    RAISE NOTICE 'Created kalamaps_h3_stats_24h';
  END IF;

  -- ── 4. Hour-of-day, per direction ───────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_24h_by_dir') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_24h_by_dir AS
    SELECT
      (time_bin % 24)::smallint                      AS hour_of_day,
      direction_bin,
      h3_index,
      h3_cell_to_parent(h3_index::h3index, 4)::text  AS cell_r4,
      h3_cell_to_parent(h3_index::h3index, 6)::text  AS cell_r6,
      h3_cell_to_parent(h3_index::h3index, 8)::text  AS cell_r8,
      h3_cell_to_parent(h3_index::h3index, 10)::text AS cell_r10,
      h3_cell_to_parent(h3_index::h3index, 12)::text AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM kalamaps_h3_stats
    GROUP BY hour_of_day, direction_bin, h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, h3_index);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r4);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r6);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r8);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r10);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r12);
    RAISE NOTICE 'Created kalamaps_h3_stats_24h_by_dir';
  END IF;

END $$;
