-- km_h3_stats: streaming H3 traffic statistics, in kalamaps_db.
-- Consolidated home (was the earlier database's public."kalaMaps_h3_Stats"): the ingestor now
-- reads despiked km_positions from kalamaps_db and writes here; ALL consumers
-- (map h3-cells tiles, h3-stats page) read from kalamaps_db.
--   h3_index   BIGINT (h3index uint64); CAST(h3_index AS h3index) on demand.
--   direction_bin 0-11: H3-aligned bins from cell centroid-to-neighbor bearings.
--   time_bin 0-167: day-of-week * 24 + hour.
-- Requires the h3 + tdigest extensions in kalamaps_db.

CREATE EXTENSION IF NOT EXISTS h3;
CREATE EXTENSION IF NOT EXISTS tdigest;

CREATE TABLE IF NOT EXISTS km_h3_stats (
    h3_index        BIGINT      NOT NULL,
    time_bin        SMALLINT    NOT NULL,
    direction_bin   SMALLINT    NOT NULL,
    device_id       BIGINT      NOT NULL,
    lowest_fixtime  TIMESTAMP   NOT NULL,
    highest_fixtime TIMESTAMP   NOT NULL,
    highest_pos_id  BIGINT      NOT NULL,   -- audit; the cursor is system_cursors
    n               INT         NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,   -- km/h
    m2              FLOAT8      NOT NULL DEFAULT 0,   -- Welford sum-of-squared-deviations
    sum_cos         FLOAT8      NOT NULL DEFAULT 0,
    sum_sin         FLOAT8      NOT NULL DEFAULT 0,
    t_digest_state  tdigest,
    PRIMARY KEY (h3_index, time_bin, direction_bin, device_id)
);

-- Per-device high-water cursor. PER DEVICE (not a single global mark): Traccar ids
-- are a fleet-wide serial, so a device keeping up at high ids would otherwise strand
-- another device's freshly-backfilled low ids below one global cursor (the heatmap
-- hole). Each device backfills its history then keeps up — one contiguous ascending
-- id stream per device — so a per-device cursor needs no dual front.
CREATE TABLE IF NOT EXISTS system_cursors (
    worker_name     VARCHAR(50) NOT NULL,
    device_id       BIGINT      NOT NULL DEFAULT 0,
    last_pos_id     BIGINT      NOT NULL DEFAULT 0,
    PRIMARY KEY (worker_name, device_id)
);

-- One-time migration of an existing global cursor (PK worker_name only) to the
-- per-device shape. The global->per-device switch plus the ADDITIVE km_h3_stats
-- upsert make the prior accumulation impossible to reconcile, so rebuild from
-- scratch — the stats are fully derived from km_positions, and this also clears
-- any pre-existing backfill hole. Fires once (guarded on the column's absence).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'system_cursors' AND column_name = 'device_id'
    ) THEN
        ALTER TABLE system_cursors ADD COLUMN device_id BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE system_cursors DROP CONSTRAINT system_cursors_pkey;
        ALTER TABLE system_cursors ADD PRIMARY KEY (worker_name, device_id);
        DELETE FROM system_cursors;   -- drop the stale global mark; rebuild per device
        TRUNCATE km_h3_stats;
        RAISE NOTICE 'system_cursors migrated to per-device; km_h3_stats truncated for rebuild';
    END IF;
END $$;

-- Functional indexes — one per display resolution × (no-dir | by-dir); the
-- none-collapse tile path applies h3_cell_to_parent(h3_index, res) per row.
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_bin ON km_h3_stats (time_bin, h3_index);
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_r4  ON km_h3_stats (time_bin, h3_cell_to_parent(h3_index::h3index, 4));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_r6  ON km_h3_stats (time_bin, h3_cell_to_parent(h3_index::h3index, 6));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_r8  ON km_h3_stats (time_bin, h3_cell_to_parent(h3_index::h3index, 8));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_r10 ON km_h3_stats (time_bin, h3_cell_to_parent(h3_index::h3index, 10));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_r12 ON km_h3_stats (time_bin, h3_cell_to_parent(h3_index::h3index, 12));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_dir_r4  ON km_h3_stats (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 4));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_dir_r6  ON km_h3_stats (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 6));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_dir_r8  ON km_h3_stats (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 8));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_dir_r10 ON km_h3_stats (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 10));
CREATE INDEX IF NOT EXISTS idx_km_h3_stats_time_dir_r12 ON km_h3_stats (time_bin, direction_bin, h3_cell_to_parent(h3_index::h3index, 12));

-- Materialized rollups the map tile + h3-stats page read. Refreshed by the
-- ingestor (refresh_views), CONCURRENTLY (each has a UNIQUE index).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_all') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_all AS
    SELECT h3_index,
           h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
           h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
           h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
           h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
           h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed,
           SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n, 0))
             - SUM(sum_speed)^2 / NULLIF(SUM(n), 0) AS m2,
           tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY h3_index;
    CREATE UNIQUE INDEX ON km_h3_stats_all (h3_index);
    CREATE INDEX ON km_h3_stats_all (cell_r4);  CREATE INDEX ON km_h3_stats_all (cell_r6);
    CREATE INDEX ON km_h3_stats_all (cell_r8);  CREATE INDEX ON km_h3_stats_all (cell_r10);
    CREATE INDEX ON km_h3_stats_all (cell_r12);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_by_dir') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_by_dir AS
    SELECT direction_bin, h3_index,
           h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
           h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
           h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
           h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
           h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed, tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY direction_bin, h3_index;
    CREATE UNIQUE INDEX ON km_h3_stats_by_dir (direction_bin, h3_index);
    CREATE INDEX ON km_h3_stats_by_dir (direction_bin, cell_r8);
    CREATE INDEX ON km_h3_stats_by_dir (direction_bin, cell_r10);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_24h') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_24h AS
    SELECT (time_bin % 24)::smallint AS hour_of_day, h3_index,
           h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
           h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
           h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
           h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
           h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed, tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY hour_of_day, h3_index;
    CREATE UNIQUE INDEX ON km_h3_stats_24h (hour_of_day, h3_index);
    CREATE INDEX ON km_h3_stats_24h (hour_of_day, cell_r8);
    CREATE INDEX ON km_h3_stats_24h (hour_of_day, cell_r10);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_24h_by_dir') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_24h_by_dir AS
    SELECT (time_bin % 24)::smallint AS hour_of_day, direction_bin, h3_index,
           h3_cell_to_parent(h3_index::h3index, 4)::bigint  AS cell_r4,
           h3_cell_to_parent(h3_index::h3index, 6)::bigint  AS cell_r6,
           h3_cell_to_parent(h3_index::h3index, 8)::bigint  AS cell_r8,
           h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
           h3_cell_to_parent(h3_index::h3index, 12)::bigint AS cell_r12,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed, tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY hour_of_day, direction_bin, h3_index;
    CREATE UNIQUE INDEX ON km_h3_stats_24h_by_dir (hour_of_day, direction_bin, h3_index);
    CREATE INDEX ON km_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r8);
    CREATE INDEX ON km_h3_stats_24h_by_dir (hour_of_day, direction_bin, cell_r10);
  END IF;
END $$;

-- Resolution-collapsed rollups (T3) the fuposta query API reads (speed_lookup, route-eta).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_all_r8') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_all_r8 AS
    SELECT h3_cell_to_parent(h3_index::h3index, 8)::bigint AS cell_r8,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed, tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY 1;
    CREATE UNIQUE INDEX ON km_h3_stats_all_r8 (cell_r8);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_all_r10') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_all_r10 AS
    SELECT cell_r10, SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed,
           SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n::float8, 0))
             - SUM(sum_speed)^2 / NULLIF(SUM(n)::float8, 0) AS m2,
           tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats_all WHERE cell_r10 IS NOT NULL GROUP BY 1;
    CREATE UNIQUE INDEX ON km_h3_stats_all_r10 (cell_r10);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'km_h3_stats_by_dir_r10') THEN
    CREATE MATERIALIZED VIEW km_h3_stats_by_dir_r10 AS
    SELECT direction_bin, h3_cell_to_parent(h3_index::h3index, 10)::bigint AS cell_r10,
           SUM(n)::bigint AS n, SUM(sum_speed) AS sum_speed, tdigest(t_digest_state) AS t_digest_state
    FROM km_h3_stats GROUP BY 1, 2;
    CREATE UNIQUE INDEX ON km_h3_stats_by_dir_r10 (direction_bin, cell_r10);
  END IF;
END $$;
