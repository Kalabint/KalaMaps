-- Performance indexes for "kalaMaps_h3_Stats" heatmap tile queries.
--
-- PRIMARY LOOKUP (time_bin, h3_index)
--   The PK has h3_index as leading column; for viewport queries filtered by
--   time_bin first (168× data reduction) a separate index on (time_bin, h3_index)
--   is needed.
--
-- FUNCTIONAL PARENT INDEXES
--   The none-collapse path applies h3_cell_to_parent(h3_index, res) to resolve
--   viewport cells.  Without functional indexes PostgreSQL must call the function
--   on every row that passes the time_bin filter; on dense tiles this blows the
--   5 s statement_timeout.
--
--   One index per display resolution (4,6,8,10,12) × no-dir / by-dir = 10 indexes.
--   node-postgres uses unnamed prepared statements (custom plan every call), so the
--   planner substitutes the bound resolution parameter and picks the matching index.
--
-- NOTE: table_name in information_schema stores the bare identifier without quotes.

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'kalaMaps_h3_Stats'
    ) THEN
        RAISE NOTICE '27-h3-stats-indexes: table "kalaMaps_h3_Stats" not yet present, skipping.';
        RETURN;
    END IF;

    -- Basic time_bin + h3_index index (supports PK-order scans and row lookups)
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_bin
        ON public."kalaMaps_h3_Stats" (time_bin, h3_index);

    -- Functional indexes: (time_bin, parent_at_resN) — no direction filter
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_r4
        ON public."kalaMaps_h3_Stats" (time_bin, h3_cell_to_parent(h3_index::h3index, 4));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_r6
        ON public."kalaMaps_h3_Stats" (time_bin, h3_cell_to_parent(h3_index::h3index, 6));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_r8
        ON public."kalaMaps_h3_Stats" (time_bin, h3_cell_to_parent(h3_index::h3index, 8));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_r10
        ON public."kalaMaps_h3_Stats" (time_bin, h3_cell_to_parent(h3_index::h3index, 10));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_r12
        ON public."kalaMaps_h3_Stats" (time_bin, h3_cell_to_parent(h3_index::h3index, 12));

    -- Functional indexes: (time_bin, direction_bin, parent_at_resN) — direction filter
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_dir_r4
        ON public."kalaMaps_h3_Stats" (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 4));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_dir_r6
        ON public."kalaMaps_h3_Stats" (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 6));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_dir_r8
        ON public."kalaMaps_h3_Stats" (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 8));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_dir_r10
        ON public."kalaMaps_h3_Stats" (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 10));
    CREATE INDEX IF NOT EXISTS idx_h3_stats_time_dir_r12
        ON public."kalaMaps_h3_Stats" (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 12));

END $$;
