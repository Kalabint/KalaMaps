-- kalamaps_h3_stats: streaming H3 traffic statistics
-- h3_index stored as BIGINT (h3index uint64); cast to h3index type on demand.
-- direction_bin 0-11: H3-aligned 30° bins derived from cell centroid-to-neighbor bearings.
-- time_bin 0-167: day-of-week * 24 + hour (168-bin week resolution).
-- Rollup to coarser time/space via standard SQL SUM + parallel Welford identity.

CREATE TABLE IF NOT EXISTS public."kalaMaps_h3_Stats" (

    -- ── Composite Primary Key (Dimensional Space) ────────────────────────────
    h3_index        BIGINT      NOT NULL,   -- h3index uint64; CAST(h3_index AS h3index) on demand
    time_bin        SMALLINT    NOT NULL,   -- 0-167: dow*24+hour
    direction_bin   SMALLINT    NOT NULL,   -- 0-11: H3-aligned 12-bin directional standard
    device_id       BIGINT      NOT NULL,   -- maps to tc_devices.id

    -- ── Pipeline Metadata (Idempotency & Trust) ──────────────────────────────
    lowest_fixtime  TIMESTAMP   NOT NULL,   -- oldest ping in this accumulator
    highest_fixtime TIMESTAMP   NOT NULL,   -- newest ping (freshness / TTL)
    highest_pos_id  BIGINT      NOT NULL,   -- hard cursor; prevents double-counting on replay

    -- ── Welford Accumulators (Mergeable, Lossless) ───────────────────────────
    -- FLOAT8 is safe: GPS speeds bounded 0-200 km/h, no cancellation risk
    n               INT         NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,   -- km/h
    m2              FLOAT8      NOT NULL DEFAULT 0,   -- Welford sum-of-squared-deviations
    sum_cos         FLOAT8      NOT NULL DEFAULT 0,   -- heading X-vector (cos of course)
    sum_sin         FLOAT8      NOT NULL DEFAULT 0,   -- heading Y-vector (sin of course)

    -- ── Probabilistic State (tdigest, compression=100) ───────────────────────
    -- Merged in the streaming upsert alongside Welford accumulators.
    -- Query with: tdigest_percentile(tdigest(t_digest_state), ARRAY[0.25,0.5,0.75])
    t_digest_state  tdigest,

    PRIMARY KEY (h3_index, time_bin, direction_bin, device_id)
);

-- Cursor table: single row per named worker, stores the resume point.
CREATE TABLE IF NOT EXISTS public.system_cursors (
    worker_name     VARCHAR(50) PRIMARY KEY,
    last_pos_id     BIGINT      NOT NULL DEFAULT 0
);

-- ── Derived queries (no materialisation needed) ───────────────────────────────
--
-- Read-time stats from any accumulator row:
--   mean_speed   = sum_speed / n
--   variance     = m2 / n
--   stddev       = sqrt(m2 / n)
--   mean_heading = degrees(atan2(sum_sin, sum_cos))
--   R_bar        = sqrt(sum_cos^2 + sum_sin^2) / n   (von Mises concentration)
--
-- Rollup r12 → r10 (same H3 class, 0° rotation):
--   SELECT h3_cell_to_parent(h3_index::h3index, 10) AS h3_index_r10,
--          time_bin, direction_bin,
--          SUM(n), SUM(sum_speed),
--          SUM(m2) + SUM(sum_speed*sum_speed/NULLIF(n,0))
--            - SUM(sum_speed)^2 / NULLIF(SUM(n),0)  AS m2,
--          SUM(sum_cos), SUM(sum_sin)
--   FROM public.kalamaps_h3_stats
--   GROUP BY 1, 2, 3;
--
-- ALL_DEVICES aggregate:
--   GROUP BY h3_index, time_bin, direction_bin   (drop device_id)
