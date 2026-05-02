-- pg_cron jobs to refresh H3 stats materialized views hourly.
-- Staggered start times to avoid simultaneous heavy I/O.
-- CONCURRENTLY allows reads to continue during refresh (requires unique index on each view).
--
-- Refresh order and timing:
--   :05  kalamaps_h3_stats_all              (many rows,  lightest)
--   :10  kalamaps_h3_stats_by_dir           (many rows)
--   :20  kalamaps_h3_stats_24h              (many rows)
--   :30  kalamaps_h3_stats_24h_by_dir       (many rows,  heaviest — base views)
--   :35  by_dir_r8        (many rows, all-time directional T2 tier)
--   :38  by_dir_r10       (many  rows,  all-time directional T2 tier)
--   :40  all_r8           (many rows,  T3 tier)
--   :42  all_r10          (many rows, T3 tier)
--   :45  24h_by_dir_r8    (many  rows,  T1 tier)
--   :50  24h_by_dir_r10   (many  rows,  T1 tier)
--
-- Resolution-collapsed views (29-h3-stats-resolution-views.sql) refresh after the
-- base views since they read from the same "kalaMaps_h3_Stats" source table directly.

-- Remove stale jobs if they exist (idempotent re-run)
DELETE FROM cron.job WHERE jobname IN (
  'refresh_h3_stats_all',
  'refresh_h3_stats_by_dir',
  'refresh_h3_stats_24h',
  'refresh_h3_stats_24h_by_dir',
  'refresh_h3_stats_by_dir_r8',
  'refresh_h3_stats_by_dir_r10',
  'refresh_h3_stats_all_r8',
  'refresh_h3_stats_all_r10',
  'refresh_h3_stats_24h_by_dir_r8',
  'refresh_h3_stats_24h_by_dir_r10'
);

-- All-time view: lightest — refresh at :05
SELECT cron.schedule(
  'refresh_h3_stats_all',
  '5 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_all'
);

-- Per-direction view: refresh at :10
SELECT cron.schedule(
  'refresh_h3_stats_by_dir',
  '10 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_by_dir'
);

-- 24h view: refresh at :20
SELECT cron.schedule(
  'refresh_h3_stats_24h',
  '20 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_24h'
);

-- 24h+direction view: heaviest base view — refresh at :30
SELECT cron.schedule(
  'refresh_h3_stats_24h_by_dir',
  '30 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_24h_by_dir'
);

-- All-time directional views (T2 tier): refresh after base by_dir at :10
SELECT cron.schedule(
  'refresh_h3_stats_by_dir_r8',
  '35 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_by_dir_r8'
);

SELECT cron.schedule(
  'refresh_h3_stats_by_dir_r10',
  '38 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_by_dir_r10'
);

-- Resolution-collapsed views (T3 tier): fast (small row counts) — refresh after base views
SELECT cron.schedule(
  'refresh_h3_stats_all_r8',
  '40 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_all_r8'
);

SELECT cron.schedule(
  'refresh_h3_stats_all_r10',
  '42 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_all_r10'
);

SELECT cron.schedule(
  'refresh_h3_stats_24h_by_dir_r8',
  '45 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_24h_by_dir_r8'
);

SELECT cron.schedule(
  'refresh_h3_stats_24h_by_dir_r10',
  '50 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY kalamaps_h3_stats_24h_by_dir_r10'
);
