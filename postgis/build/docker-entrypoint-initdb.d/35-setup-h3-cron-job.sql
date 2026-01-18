-- Setup pg_cron job for H3 index generation
-- This job runs hourly to process any new positions that need H3 indexes

-- Delete existing job if it exists
DELETE FROM cron.job WHERE jobname = 'generate_h3_indexes';

-- Create the cron job to run hourly
SELECT cron.schedule(
    'generate_h3_indexes',           -- job name
    '0 * * * *',                     -- schedule: every hour at minute 0
    'SELECT generate_h3_indexes()'   -- command to execute
);

-- Verify the job was created
SELECT jobid, schedule, command, nodename, nodeport, database, username, active, jobname
FROM cron.job
WHERE jobname = 'generate_h3_indexes';
