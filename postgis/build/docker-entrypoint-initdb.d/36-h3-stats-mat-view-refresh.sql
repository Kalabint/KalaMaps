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

DO $$
BEGIN
  -- All-time view: lightest — refresh at :05
  IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_all') THEN
    PERFORM cron.schedule(
      'refresh_h3_stats_all',
      '5 * * * *',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_all"'
    );
  ELSE
    RAISE NOTICE '36-h3-stats-mat-view-refresh: "kalaMaps_h3_Stats_all" not found, skipping cron job';
  END IF;

  -- Per-direction view: refresh at :10
  IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_by_dir') THEN
    PERFORM cron.schedule(
      'refresh_h3_stats_by_dir',
      '10 * * * *',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_by_dir"'
    );
  ELSE
    RAISE NOTICE '36-h3-stats-mat-view-refresh: "kalaMaps_h3_Stats_by_dir" not found, skipping cron job';
  END IF;

  -- 24h view: refresh at :20
  IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_24h') THEN
    PERFORM cron.schedule(
      'refresh_h3_stats_24h',
      '20 * * * *',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_24h"'
    );
  ELSE
    RAISE NOTICE '36-h3-stats-mat-view-refresh: "kalaMaps_h3_Stats_24h" not found, skipping cron job';
  END IF;

  -- 24h+direction view: heaviest — refresh at :30
  IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'kalaMaps_h3_Stats_24h_by_dir') THEN
    PERFORM cron.schedule(
      'refresh_h3_stats_24h_by_dir',
      '30 * * * *',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY "kalaMaps_h3_Stats_24h_by_dir"'
    );
  ELSE
    RAISE NOTICE '36-h3-stats-mat-view-refresh: "kalaMaps_h3_Stats_24h_by_dir" not found, skipping cron job';
  END IF;
END $$;
