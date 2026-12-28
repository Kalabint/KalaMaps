-- H3 stats schema (kalamaps_db). See docs/design/h3-light-heavy-mode.md.
--
-- Weighting (both modes): n = fix count (sufficiency gate), t = Σ Δt dwell seconds.
--   sum_speed / m2 / sum_cos / sum_sin are Δt-WEIGHTED, so mean speed = sum_speed / t.
--   Consumer thresholds gate on n (count); means divide by t.
-- Modes (fuposta.h3_mode):
--   heavy → ingestor fills km_h3_stats (fine, per server/device, time_bin[168]) and derives
--           km_h3_agg + rollups from it. Per-device drill-down + time-of-week available.
--   light → ingestor fills km_h3_agg directly (no fine head). Cheaper; no 168 / no per-device.
-- The consumer-facing tables (km_h3_agg + km_h3_agg_all + km_h3_agg_by_dir) are read identically
-- in both modes; only the map none-path (168) and dashboard tier-1 are heavy-only.
-- time_bin 0-167 = dow*24 + hour; hour_of_day 0-23 = time_bin % 24; direction_bin 0-11.

CREATE EXTENSION IF NOT EXISTS h3;
CREATE EXTENSION IF NOT EXISTS tdigest;
-- An existing database keeps the extension version it was created with; a rebuilt postgis
-- image only brings the new files. Update to them here (a no-op when current), then insist
-- on the h3 the SQL below calls (h3_latlng_to_cell(point, int), 4.2.3), with a plain message
-- instead of a missing-function error. Without the rights to update: a warning, then the check.
DO $$
DECLARE e record; v text;
BEGIN
  FOR e IN SELECT x.extname FROM pg_extension x JOIN pg_available_extensions a ON a.name = x.extname
            WHERE x.extname IN ('h3', 'tdigest') AND x.extversion IS DISTINCT FROM a.default_version LOOP
    BEGIN
      EXECUTE format('ALTER EXTENSION %I UPDATE', e.extname);
      RAISE NOTICE 'extension % updated', e.extname;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'extension % is not at the image''s version and this user may not update it', e.extname;
    END;
  END LOOP;
  SELECT extversion INTO v FROM pg_extension WHERE extname = 'h3';
  IF string_to_array(split_part(v, '-', 1), '.')::int[] < ARRAY[4, 2, 3] THEN
    RAISE EXCEPTION 'h3 % in the database, 4.2.3 needed: rebuild the postgis image (docker compose up -d --build kalamaps_postgis)', v;
  END IF;
END $$;

-- ── Heavy head (heavy mode only) ────────────────────────────────────────────
-- Fine per-(server,device) grain: time_bin[168] + direction. server_id keeps overlapping
-- Traccar device ids across instances separate. Read only by the heavy-only consumers
-- (map 168 scrubber, dashboard tier-1, per-device drill-down) and as the source the agg
-- derives from in heavy mode.
CREATE TABLE IF NOT EXISTS km_h3_stats (
    server_id       TEXT        NOT NULL DEFAULT 'traccar',
    h3_index        BIGINT      NOT NULL,
    time_bin        SMALLINT    NOT NULL,        -- 0-167
    direction_bin   SMALLINT    NOT NULL,        -- 0-11
    device_id       BIGINT      NOT NULL,
    n               INT         NOT NULL DEFAULT 0,   -- fix count (gate)
    t               FLOAT8      NOT NULL DEFAULT 0,   -- Σ Δt dwell seconds (weight)
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,   -- Σ speed_kmh·Δt
    m2              FLOAT8      NOT NULL DEFAULT 0,   -- Δt-weighted M2
    sum_cos         FLOAT8      NOT NULL DEFAULT 0,   -- Σ cos·Δt
    sum_sin         FLOAT8      NOT NULL DEFAULT 0,   -- Σ sin·Δt
    lowest_fixtime  TIMESTAMP   NOT NULL,
    highest_fixtime TIMESTAMP   NOT NULL,
    highest_pos_id  BIGINT      NOT NULL,             -- audit; cursor is system_cursors
    t_digest_state  tdigest,
    sum_dist        FLOAT8      NOT NULL DEFAULT 0,   -- line-hex occupancy + acceleration, see below
    sum_a_dt        FLOAT8      NOT NULL DEFAULT 0,
    sum_a2_dt       FLOAT8      NOT NULL DEFAULT 0,
    brake_t         FLOAT8      NOT NULL DEFAULT 0,
    a_digest_state  tdigest,                          -- signed accel, see ingestor.sql
    PRIMARY KEY (server_id, h3_index, time_bin, direction_bin, device_id)
);

-- ── Consumer-facing aggregate (always present) ──────────────────────────────
-- device/server-blind, hour-of-day grain. In light the ingestor injects here directly;
-- in heavy it is derived from km_h3_stats per tick. All common consumers read this:
-- exact-cell (route-eta, dashboard) by h3_index; res12 all-view by h3_index; day-view by
-- (hour_of_day, parent cell). Lower-res / all-default reads hit the rollups below.
CREATE TABLE IF NOT EXISTS km_h3_agg (
    h3_index        BIGINT      NOT NULL,
    hour_of_day     SMALLINT    NOT NULL,        -- 0-23
    direction_bin   SMALLINT    NOT NULL,        -- 0-11
    n               INT         NOT NULL DEFAULT 0,
    t               FLOAT8      NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,
    m2              FLOAT8      NOT NULL DEFAULT 0,
    sum_cos         FLOAT8      NOT NULL DEFAULT 0,
    sum_sin         FLOAT8      NOT NULL DEFAULT 0,
    lowest_fixtime  TIMESTAMP   NOT NULL,
    highest_fixtime TIMESTAMP   NOT NULL,
    t_digest_state  tdigest,
    sum_dist        FLOAT8      NOT NULL DEFAULT 0,
    sum_a_dt        FLOAT8      NOT NULL DEFAULT 0,
    sum_a2_dt       FLOAT8      NOT NULL DEFAULT 0,
    brake_t         FLOAT8      NOT NULL DEFAULT 0,
    a_digest_state  tdigest,
    PRIMARY KEY (h3_index, hour_of_day, direction_bin)
);
-- day-view viewport reads at the fast zooms (z8/z10): hour filter + parent-cell match
CREATE INDEX IF NOT EXISTS idx_km_h3_agg_hour_r8
    ON km_h3_agg (hour_of_day, h3_cell_to_parent(h3_index::h3index, 8));
CREATE INDEX IF NOT EXISTS idx_km_h3_agg_hour_r10
    ON km_h3_agg (hour_of_day, h3_cell_to_parent(h3_index::h3index, 10));

-- ── Coarse rollups (always present) ─────────────────────────────────────────
-- One row per coarse cell, collapsed for low-zoom viewport tiles and speed-lookup's flood.
-- Consolidated by a `resolution` column instead of one table per _rN.
--   km_h3_agg_all     — Σ over hour+dir (the all/all default + speed-lookup all_r8/r10)
--   km_h3_agg_by_dir  — Σ over hour, keep direction (speed-lookup by_dir_r10)
-- Resolutions materialised: 2,4,6,8,10 (r12 = km_h3_agg by h3_index directly).
CREATE TABLE IF NOT EXISTS km_h3_agg_all (
    resolution      SMALLINT    NOT NULL,        -- 2,4,6,8,10
    cell            BIGINT      NOT NULL,         -- h3_cell_to_parent(h3_index, resolution)
    n               INT         NOT NULL DEFAULT 0,
    t               FLOAT8      NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,
    m2              FLOAT8      NOT NULL DEFAULT 0,   -- speed-lookup cv²
    t_digest_state  tdigest,
    sum_dist        FLOAT8      NOT NULL DEFAULT 0,
    sum_a_dt        FLOAT8      NOT NULL DEFAULT 0,
    sum_a2_dt       FLOAT8      NOT NULL DEFAULT 0,
    brake_t         FLOAT8      NOT NULL DEFAULT 0,
    a_digest_state  tdigest,                          -- signed accel, rolled up too
    PRIMARY KEY (resolution, cell)
);
--   km_h3_agg_by_hour — Σ over dir, keep the hour (res 2/4/6): the map's hour view zoomed far out,
--                       with only what that tile reads. Its comment says whether it may be read:
--                       'ready', or 'filling <res-6 cell>' while an existing database is filled.
CREATE TABLE IF NOT EXISTS km_h3_agg_by_hour (
    resolution      SMALLINT    NOT NULL,        -- 2,4,6
    hour_of_day     SMALLINT    NOT NULL,        -- 0-23
    cell            BIGINT      NOT NULL,
    n               INT         NOT NULL DEFAULT 0,
    t               FLOAT8      NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,
    t_digest_state  tdigest,
    a_digest_state  tdigest,
    PRIMARY KEY (resolution, hour_of_day, cell)
);
CREATE TABLE IF NOT EXISTS km_h3_agg_by_dir (
    resolution      SMALLINT    NOT NULL,        -- 10 for now
    direction_bin   SMALLINT    NOT NULL,
    cell            BIGINT      NOT NULL,
    n               INT         NOT NULL DEFAULT 0,
    t               FLOAT8      NOT NULL DEFAULT 0,
    sum_speed       FLOAT8      NOT NULL DEFAULT 0,
    sum_dist        FLOAT8      NOT NULL DEFAULT 0,
    PRIMARY KEY (resolution, direction_bin, cell)
);

-- ── Forward-compat accumulators (line-hex occupancy + acceleration) ──────────
-- Additive (merge by '+', like sum_speed), default 0 so they are INERT until the
-- line-integrated ingestor path populates them. Derivations: Edie space-mean = sum_dist / t;
-- mean accel = sum_a_dt / t; accel var = sum_a2_dt / t − (sum_a_dt / t)^2; brake_t = Σ Δt with
-- accel below the hard-brake threshold. sum_dist also lets by_dir report a space-mean.
-- (Columns sum_dist .. brake_t, a_digest_state: the tables above, after t_digest_state.)

-- ── Per-(server,device) ingestion cursor ────────────────────────────────────
-- Per device (Traccar ids are a fleet-wide serial → one global mark strands a device's
-- backfilled low ids) AND per server (two instances' id spaces overlap). One contiguous
-- ascending id stream per (server,device), so no dual front. The cursor's last_pos_id is a
-- presence marker for reconcile; last_pos_id IS the ingest progress (a km_pruned id).
CREATE TABLE IF NOT EXISTS system_cursors (
    worker_name     VARCHAR(50) NOT NULL,
    server_id       TEXT        NOT NULL DEFAULT 'traccar',
    device_id       BIGINT      NOT NULL DEFAULT 0,
    last_pos_id     BIGINT      NOT NULL DEFAULT 0,
    last_fixtime    TIMESTAMP,                        -- the cursor's time half, see ingestor.sql
    PRIMARY KEY (worker_name, server_id, device_id)
);

-- The stretches of a kilometre and more that a car drove on without positions (a tunnel): one
-- row per pass, entry and exit as res-12 cells, the time and the distance between them. The
-- cells book nothing for such a stretch; speed_lookup.py reads its time here. Written and
-- removed per device by km_h3_jumps_set (ingestor.sql).
CREATE TABLE IF NOT EXISTS km_h3_jumps (
    server_id text             NOT NULL,
    device_id bigint           NOT NULL,
    t         timestamp        NOT NULL,  -- the entry fix
    cell      bigint           NOT NULL,  -- the exit fix
    from_cell bigint           NOT NULL,
    seconds   double precision NOT NULL,
    metres    double precision NOT NULL,
    PRIMARY KEY (server_id, device_id, t)
);
CREATE INDEX IF NOT EXISTS km_h3_jumps_cell ON km_h3_jumps (cell);
