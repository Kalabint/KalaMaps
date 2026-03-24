-- Setup pg_cron job for H3 index generation (BACKFILL ONLY)
-- NOTE: New positions automatically get H3 indexes via trigger on tc_positions INSERT
-- This cron job is ONLY for backfilling historical data that existed before the trigger was created
-- You can disable this job once all historical data has been processed

-- Delete existing job if it exists
DELETE FROM cron.job WHERE jobname = 'generate_h3_indexes';

-- OPTIONAL: Create the cron job to run daily for backfilling historical data
-- Uncomment the lines below if you need to backfill historical positions
-- SELECT cron.schedule(
--     'generate_h3_indexes',           -- job name
--     '0 2 * * *',                     -- schedule: daily at 2 AM (reduced frequency since trigger handles new data)
--     'SELECT generate_h3_indexes()'   -- command to execute
-- );

-- Verify the job was created (if enabled)
-- SELECT jobid, schedule, command, nodename, nodeport, database, username, active, jobname
-- FROM cron.job
-- WHERE jobname = 'generate_h3_indexes';
