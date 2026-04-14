-- Setup pg_cron jobs for automated GPS data thinning
-- These jobs run daily at 2 AM to process new GPS data into thinned tables

-- Grant pg_cron permissions
GRANT USAGE ON SCHEMA cron TO postgres;

-- Remove any existing jobs with the same names (for idempotency)
SELECT cron.unschedule('kalamaps_8192m_2048min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_8192m_2048min_pruner');
SELECT cron.unschedule('kalamaps_1024m_512min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_1024m_512min_pruner');
SELECT cron.unschedule('kalamaps_512m_256min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_512m_256min_pruner');
SELECT cron.unschedule('kalamaps_256m_128min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_256m_128min_pruner');
SELECT cron.unschedule('kalamaps_128m_64min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_128m_64min_pruner');
SELECT cron.unschedule('kalamaps_64m_64min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_64m_64min_pruner');
SELECT cron.unschedule('kalamaps_32m_64min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_32m_64min_pruner');
SELECT cron.unschedule('kalamaps_16m_64min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_16m_64min_pruner');
SELECT cron.unschedule('kalamaps_8m_64min_pruner') WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname = 'kalamaps_8m_64min_pruner');

-- Schedule cron jobs for each zoom level
-- Format: cron.schedule(job_name, schedule, command)
-- Higher zoom levels (more detail) run more frequently to keep data fresh

-- Zoom 0: 8192m distance, 2048 minute time threshold
-- Runs every 2 hours at minute 17
SELECT cron.schedule(
    'kalamaps_8192m_2048min_pruner',
    '17 */2 * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_8192m_2048min', 8192, 2048)$$
);

-- Zoom 5: 1024m distance, 512 minute time threshold
-- Runs every hour at minute 43
SELECT cron.schedule(
    'kalamaps_1024m_512min_pruner',
    '43 */1 * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_1024m_512min', 1024, 512)$$
);

-- Zoom 8: 512m distance, 256 minute time threshold
-- Runs every 30 minutes
SELECT cron.schedule(
    'kalamaps_512m_256min_pruner',
    '*/30 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_512m_256min', 512, 256)$$
);

-- Zoom 10: 256m distance, 128 minute time threshold
-- Runs every 15 minutes
SELECT cron.schedule(
    'kalamaps_256m_128min_pruner',
    '*/15 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_256m_128min', 256, 128)$$
);

-- Zoom 12: 128m distance, 64 minute time threshold
-- Runs every 8 minutes
SELECT cron.schedule(
    'kalamaps_128m_64min_pruner',
    '*/8 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_128m_64min', 128, 64)$$
);

-- Zoom 13: 64m distance, 64 minute time threshold
-- Runs every 7 minutes
SELECT cron.schedule(
    'kalamaps_64m_64min_pruner',
    '*/7 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_64m_64min', 64, 64)$$
);

-- Zoom 14: 32m distance, 64 minute time threshold
-- Runs every 6 minutes
SELECT cron.schedule(
    'kalamaps_32m_64min_pruner',
    '*/6 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_32m_64min', 32, 64)$$
);

-- Zoom 15: 16m distance, 64 minute time threshold
-- Runs every 5 minutes
SELECT cron.schedule(
    'kalamaps_16m_64min_pruner',
    '*/5 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_16m_64min', 16, 64)$$
);

-- Zoom 16: 8m distance, 64 minute time threshold
-- Runs every 4 minutes
SELECT cron.schedule(
    'kalamaps_8m_64min_pruner',
    '*/4 * * * *',
    $$CALL h3_temporal_pruner_setup('tc_positions', 'kalaMaps_8m_64min', 8, 64)$$
);

-- Display scheduled jobs
SELECT jobid, jobname, schedule, command, active 
FROM cron.job 
WHERE jobname LIKE 'kalamaps_%_pruner'
ORDER BY jobname;
