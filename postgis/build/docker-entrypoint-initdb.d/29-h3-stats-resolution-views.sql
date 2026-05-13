DO $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'kalaMaps_h3_Stats'
  ) THEN
    RAISE NOTICE '29-h3-stats-resolution-views: "kalaMaps_h3_Stats" not yet present, skipping.';
    RETURN;
  END IF;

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
    CREATE INDEX ON kalamaps_h3_stats_by_dir_r10 (cell_r10);
    RAISE NOTICE 'Done: kalamaps_h3_stats_by_dir_r10';
  END IF;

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

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_all_r10') THEN
    RAISE NOTICE 'Creating kalamaps_h3_stats_all_r10 ...';
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_all_r10 AS
    SELECT
      cell_r10,
      SUM(n)::bigint                                          AS n,
      SUM(sum_speed)                                          AS sum_speed,
      SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n::float8, 0))
        - SUM(sum_speed)^2 / NULLIF(SUM(n)::float8, 0)       AS m2,
      tdigest(t_digest_state)                                 AS t_digest_state
    FROM kalamaps_h3_stats_all
    WHERE cell_r10 IS NOT NULL
    GROUP BY 1;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_all_r10 (cell_r10);
    RAISE NOTICE 'Done: kalamaps_h3_stats_all_r10';
  END IF;

END $$;
