-- pg_cron jobs to refresh H3 stats materialized views hourly.
-- Staggered start times to avoid simultaneous heavy I/O.
-- CONCURRENTLY allows reads to continue during refresh (requires unique index on each view).

-- Remove stale jobs if they exist (idempotent re-run)
DELETE FROM cron.job WHERE jobname IN (
  'refresh_h3_stats_all',
  'refresh_h3_stats_by_dir',
  'refresh_h3_stats_24h',
  'refresh_h3_stats_24h_by_dir'
);

-- All-time view: lightest — refresh at :05
SELECT cron.schedule(
  'refresh_h3_stats_all',
  '5 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_all"'
);

-- Per-direction view: refresh at :10
SELECT cron.schedule(
  'refresh_h3_stats_by_dir',
  '10 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_by_dir"'
);

-- 24h view: refresh at :20
SELECT cron.schedule(
  'refresh_h3_stats_24h',
  '20 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_24h"'
);

-- 24h+direction view: heaviest — refresh at :30
SELECT cron.schedule(
  'refresh_h3_stats_24h_by_dir',
  '30 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_24h_by_dir"'
);
