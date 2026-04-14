-- Performance indexes for kalamaps_h3_stats heatmap tile queries.
--
-- The primary key (h3_index, time_bin, direction_bin, device_id) exists but
-- has h3_index as the leading column. For viewport queries filtered by time_bin
-- first (168× data reduction), a separate index on (time_bin, h3_index) is needed.
--
-- If the table does not yet exist (ingestor not started), this is a no-op that
-- will be retried on the next initdb run.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'kalamaps_h3_stats'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_h3_stats_time_bin
            ON public.kalamaps_h3_stats (time_bin, h3_index);
    END IF;
END $$;
