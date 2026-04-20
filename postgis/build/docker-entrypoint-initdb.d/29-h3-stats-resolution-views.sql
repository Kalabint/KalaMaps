-- Resolution-collapsed materialized views for route estimation and fast heatmap tile queries.
--
-- Problem solved:
--   The parent views (28-h3-stats-mat-views.sql) group by h3_index (fine resolution, r12)
--   and store parent resolutions as TEXT columns. For a viewport query at r8:
--     WHERE cell_r8 = ANY(viewport_cells) GROUP BY cell_r8
--   ... this aggregates all r12 children (~49 per r8 cell) at query time, every tile request.
--
--   These views pre-aggregate at the query resolution. Each row is one
--   (hour, direction, cell_rX) or (direction, cell_rX) — a direct unique-index lookup.
--
-- Size comparison (approximate, depends on data coverage):
--   kalamaps_h3_stats_24h_by_dir:     many rows (one per r12 × hour × direction)
--   kalamaps_h3_stats_24h_by_dir_r8:  many  rows (one per r8  × hour × direction, ~47x smaller)
--   kalamaps_h3_stats_24h_by_dir_r10: many  rows (one per r10 × hour × direction, ~7x smaller)
--   kalamaps_h3_stats_by_dir_r8:      many rows (one per r8  × direction, all-time)
--   kalamaps_h3_stats_by_dir_r10:     many  rows (one per r10 × direction, all-time)
--   kalamaps_h3_stats_all_r8:         many rows (one per r8  cell total)
--   kalamaps_h3_stats_all_r10:        many rows (one per r10 cell total)
--
-- Cell columns stored as BIGINT — H3 index native type, not TEXT.
-- UNIQUE indexes enable REFRESH MATERIALIZED VIEW CONCURRENTLY.
--
-- Route estimation tier fallback:
--   T1: exact hour + exact direction  (24h_by_dir_r{res})  → hits UNIQUE index (hour, dir, cell)
--   T2: all-time   + exact direction  (by_dir_r{res})      → hits UNIQUE index (dir, cell)
--   T3: all-time   + any  direction   (all_r{res})         → hits UNIQUE index (cell)
--   T4: 80 km/h fallback (cell not in any view)
--
-- T2 is critical for routes driven at variable hours (e.g. cycling routes spread across
-- daytime hours — each individual (hour, dir, cell) tuple falls below N_FLOOR even when
-- the cell has ample all-time directional coverage).

DO $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'kalaMaps_h3_Stats'
  ) THEN
    RAISE NOTICE '29-h3-stats-resolution-views: "kalaMaps_h3_Stats" not yet present, skipping.';
    RETURN;
  END IF;

  -- ── 1. 24h × direction × r8 ─────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_24h_by_dir_r8') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_24h_by_dir_r8 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_24h_by_dir_r8 AS
    SELECT
      (time_bin % 24)::smallint                              AS hour_of_day,
      direction_bin,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint        AS cell_r8,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1, 2, 3;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_24h_by_dir_r8 (hour_of_day, direction_bin, cell_r8);
    RAISE NOTICE 'Done: kalamaps_h3_stats_24h_by_dir_r8';
  END IF;

  -- ── 2. 24h × direction × r10 ────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_24h_by_dir_r10') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_24h_by_dir_r10 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_24h_by_dir_r10 AS
    SELECT
      (time_bin % 24)::smallint                              AS hour_of_day,
      direction_bin,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint       AS cell_r10,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1, 2, 3;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_24h_by_dir_r10 (hour_of_day, direction_bin, cell_r10);
    RAISE NOTICE 'Done: kalamaps_h3_stats_24h_by_dir_r10';
  END IF;

  -- ── 3. All-time × direction × r8 (T2 tier) ──────────────────────────────
  -- All-time directional: T2 fallback when exact-hour data is below N_FLOOR.
  -- Captures routes ridden at varying hours (e.g. cycling spread across daytime).
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_by_dir_r8') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_by_dir_r8 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_by_dir_r8 AS
    SELECT
      direction_bin,
      h3_cell_to_parent(h3_index::h3index, 8)::bigint        AS cell_r8,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1, 2;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_by_dir_r8 (direction_bin, cell_r8);
    RAISE NOTICE 'Done: kalamaps_h3_stats_by_dir_r8';
  END IF;

  -- ── 4. All-time × direction × r10 (T2 tier) ─────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_by_dir_r10') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_by_dir_r10 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_by_dir_r10 AS
    SELECT
      direction_bin,
      h3_cell_to_parent(h3_index::h3index, 10)::bigint       AS cell_r10,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1, 2;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_by_dir_r10 (direction_bin, cell_r10);
    RAISE NOTICE 'Done: kalamaps_h3_stats_by_dir_r10';
  END IF;

  -- ── 5. All-time × r8 (direction-collapsed, T3 tier) ─────────────────────
  -- Direction-collapsed: final speed fallback when even directional data is sparse.
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_all_r8') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_all_r8 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_all_r8 AS
    SELECT
      h3_cell_to_parent(h3_index::h3index, 8)::bigint        AS cell_r8,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_all_r8 (cell_r8);
    RAISE NOTICE 'Done: kalamaps_h3_stats_all_r8';
  END IF;

  -- ── 6. All-time × r10 (direction-collapsed, T3 tier) ────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_all_r10') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_all_r10 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_all_r10 AS
    SELECT
      h3_cell_to_parent(h3_index::h3index, 10)::bigint       AS cell_r10,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM "kalaMaps_h3_Stats"
    GROUP BY 1;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_all_r10 (cell_r10);
    RAISE NOTICE 'Done: kalamaps_h3_stats_all_r10';
  END IF;

END $$;
