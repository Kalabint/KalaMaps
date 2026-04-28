-- Materialized views for fuposta /api/route-eta endpoint.
--
-- Three views provide the three-tier fallback cascade:
--   kalamaps_h3_stats_24h_by_dir  → T1: hour-of-day + direction (mean speed)
--   kalamaps_h3_stats_by_dir      → T2: all-time   + direction (mean speed fallback)
--   kalamaps_h3_stats_all         → T3: all-time, all-direction (mean fallback + Welford variance)
--
-- kalamaps_h3_stats_all includes m2 (Welford sum of squared deviations) so that
-- route-eta can compute proper 95% confidence bounds via the delta method:
--   Var(d/v) ≈ (d/μ²)² × σ²   →   route_σ = sqrt(Σ Var(d_i/v_i))
--   eta_min = eta - 1.96σ,  eta_max = eta + 1.96σ
--
-- The parallel Welford m2 combination formula is used when aggregating rows:
--   m2_combined = Σm2 + Σ(ss²/n) - (Σss)²/Σn
-- which correctly combines per-device-per-timebin Welford accumulators.

DO $$
BEGIN

  -- ── T1: hour-of-day + direction ─────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_24h_by_dir') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_24h_by_dir AS
    SELECT
      (time_bin % 24)::smallint                        AS hour_of_day,
      direction_bin,
      h3_index,
      (h3_cell_to_parent(h3_index::h3index, 4))::bigint  AS cell_r4,
      (h3_cell_to_parent(h3_index::h3index, 6))::bigint  AS cell_r6,
      (h3_cell_to_parent(h3_index::h3index, 8))::bigint  AS cell_r8,
      (h3_cell_to_parent(h3_index::h3index, 10))::bigint AS cell_r10,
      (h3_cell_to_parent(h3_index::h3index, 12))::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM public."kalaMaps_h3_Stats"
    GROUP BY hour_of_day, direction_bin, h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, h3_index);
    CREATE INDEX ON kalamaps_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r10);
    RAISE NOTICE 'Created kalamaps_h3_stats_24h_by_dir';
  END IF;

  -- ── T2: all-time + direction ─────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_by_dir') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_by_dir AS
    SELECT
      direction_bin,
      h3_index,
      (h3_cell_to_parent(h3_index::h3index, 4))::bigint  AS cell_r4,
      (h3_cell_to_parent(h3_index::h3index, 6))::bigint  AS cell_r6,
      (h3_cell_to_parent(h3_index::h3index, 8))::bigint  AS cell_r8,
      (h3_cell_to_parent(h3_index::h3index, 10))::bigint AS cell_r10,
      (h3_cell_to_parent(h3_index::h3index, 12))::bigint AS cell_r12,
      SUM(n)::bigint          AS n,
      SUM(sum_speed)          AS sum_speed,
      tdigest(t_digest_state) AS t_digest_state
    FROM public."kalaMaps_h3_Stats"
    GROUP BY direction_bin, h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, h3_index);
    CREATE INDEX ON kalamaps_h3_stats_by_dir (direction_bin, cell_r10);
    RAISE NOTICE 'Created kalamaps_h3_stats_by_dir';
  END IF;

  -- ── T3: all-time, all-direction (with m2 for Welford variance) ───────────────
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalamaps_h3_stats_all') THEN
    CREATE MATERIALIZED VIEW kalamaps_h3_stats_all AS
    SELECT
      h3_index,
      (h3_cell_to_parent(h3_index::h3index, 4))::bigint  AS cell_r4,
      (h3_cell_to_parent(h3_index::h3index, 6))::bigint  AS cell_r6,
      (h3_cell_to_parent(h3_index::h3index, 8))::bigint  AS cell_r8,
      (h3_cell_to_parent(h3_index::h3index, 10))::bigint AS cell_r10,
      (h3_cell_to_parent(h3_index::h3index, 12))::bigint AS cell_r12,
      SUM(n)::bigint       AS n,
      SUM(sum_speed)       AS sum_speed,
      SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n, 0))
              - SUM(sum_speed)^2 / NULLIF(SUM(n), 0) AS m2,
      tdigest(t_digest_state) AS t_digest_state
    FROM public."kalaMaps_h3_Stats"
    GROUP BY h3_index;

    CREATE UNIQUE INDEX ON kalamaps_h3_stats_all (h3_index);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r4);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r6);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r8);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r10);
    CREATE INDEX ON kalamaps_h3_stats_all (cell_r12);
    RAISE NOTICE 'Created kalamaps_h3_stats_all';
  END IF;

END $$;
