-- Cell-discovery log: per-(server,device,day,hour) H3 cells visited.
--
-- Schema and sizing are NOT new work — a hand-built research artefact
-- (`km_hour_log_all`) already compared six candidate shapes (first-visit,
-- daily-visit, daily+facts, hourly, array-per-day, counts-only) and measured
-- this one: 79 MB in total (26 MB heap + 3 MB index + ~50 MB TOAST), against an
-- unmeasured size estimate for the heavy-mode fine table's equivalent.
-- Hourly costs the SAME disk as daily — cell-id arrays TOAST-compress by data
-- volume, not row count — and keeps detail (speed-by-hour) a daily bucket would
-- throw away. That artefact cannot be read (stale, no server_id,
-- unmaintained); this is the same shape, built as a pipeline table.
--
-- "New cells" is deliberately NOT a stored column, for the same reason the
-- measured design dropped it: it is a set-diff against the union of prior
-- days' arrays, computed at READ time (pulse.ts queryPulseCellDiscovery). That
-- is what made "many distinct cells over a long range in 137 ms" cheap in the
-- original measurement — unioning one array per day, not scanning millions of rows.
--
-- Resolution 12 (~9 m cells, matching km_h3_agg) is too fine for "explored new
-- area": a parked device's GPS jitter reads as new cells day after day. This
-- table uses resolution 9 (~0.1 km^2) instead — coarse enough that a single
-- stop is one cell, fine enough that a same-city trip still crosses several.
--
-- Deliberately a SIBLING to future_position_stats/ingestor.sql, not folded
-- into it: that pipeline's km_h3_agg is device-blind BY DESIGN (tdigests
-- don't subtract — see docs/design/h3-light-heavy-mode.md), so a table whose
-- entire point is per-device identity cannot share its invariants. Same
-- source (km_pruned), same cursor pattern (system_cursors, own worker name),
-- own advisory lock namespace.

CREATE EXTENSION IF NOT EXISTS h3;

CREATE TABLE IF NOT EXISTS km_device_hour_cells (
    server_id TEXT     NOT NULL,
    deviceid  BIGINT   NOT NULL,
    day       DATE     NOT NULL,   -- local calendar day (UTC; day boundary is a display concern)
    hod       SMALLINT NOT NULL,   -- hour of day, 0-23, UTC
    n_cells   INT      NOT NULL,
    cells     BIGINT[] NOT NULL,   -- distinct res-9 H3 indices touched that hour
    PRIMARY KEY (server_id, deviceid, day, hod)
);
-- Per-device day-range scan: the read query's WHERE server_id=$1 AND deviceid=$2
-- AND day < / >= $3 is exactly the PK prefix, so no extra index is needed.

-- Per-(server,device) ingestion cursor. A SEPARATE worker_name from the h3
-- ingestor's 'h3': the two pipelines advance independently (this one can lag
-- or be rebuilt without touching km_h3_agg's cursor), even though both walk
-- the same km_pruned id order.
CREATE TABLE IF NOT EXISTS system_cursors (
    worker_name     VARCHAR(50) NOT NULL,
    server_id       TEXT        NOT NULL DEFAULT 'traccar',
    device_id       BIGINT      NOT NULL DEFAULT 0,
    last_pos_id     BIGINT      NOT NULL DEFAULT 0,
    PRIMARY KEY (worker_name, server_id, device_id)
);

DROP FUNCTION IF EXISTS km_cell_discovery_chunk(text, bigint, int);
CREATE OR REPLACE FUNCTION km_cell_discovery_chunk(p_server text, p_device bigint, p_chunk int DEFAULT 50000)
RETURNS TABLE(groups_upserted bigint, new_cursor bigint) LANGUAGE plpgsql AS $disc$
DECLARE v_lo bigint; v_hi bigint; v_cnt bigint;
BEGIN
  -- Own advisory-lock namespace ('cd:' not 'h3:'): this function and
  -- km_h3_ingest_chunk must be free to run concurrently on the same device,
  -- since they maintain unrelated tables under unrelated cursors.
  PERFORM pg_advisory_xact_lock(hashtextextended('cd:'||p_server||':'||p_device::text, 0));
  SELECT COALESCE(last_pos_id,0) INTO v_lo FROM system_cursors
    WHERE worker_name='cell_discovery' AND server_id=p_server AND device_id=p_device;
  v_lo := COALESCE(v_lo,0);
  SELECT max(id) INTO v_hi FROM (SELECT id FROM km_pruned
    WHERE server_id=p_server AND deviceid=p_device AND id > v_lo ORDER BY id LIMIT p_chunk) q;
  IF v_hi IS NULL THEN RETURN QUERY SELECT 0::bigint, v_lo; RETURN; END IF;

  INSERT INTO km_device_hour_cells (server_id, deviceid, day, hod, n_cells, cells)
  SELECT p_server, p_device, fixtime::date, EXTRACT(HOUR FROM fixtime)::smallint,
         count(DISTINCT h3_lat_lng_to_cell(point(ST_X(geom), ST_Y(geom)), 9))::int,
         array_agg(DISTINCT h3_lat_lng_to_cell(point(ST_X(geom), ST_Y(geom)), 9)::bigint)
  FROM km_pruned
  WHERE server_id = p_server AND deviceid = p_device
    AND id > v_lo AND id <= v_hi
    -- (0,0) is a null-island placeholder, never a real fix (matches pulse.ts).
    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
  GROUP BY fixtime::date, EXTRACT(HOUR FROM fixtime)::smallint
  ON CONFLICT (server_id, deviceid, day, hod) DO UPDATE SET
    cells = (SELECT array_agg(DISTINCT c) FROM unnest(km_device_hour_cells.cells || EXCLUDED.cells) c),
    n_cells = (SELECT count(DISTINCT c) FROM unnest(km_device_hour_cells.cells || EXCLUDED.cells) c);
  GET DIAGNOSTICS v_cnt = ROW_COUNT;

  INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id)
  VALUES ('cell_discovery', p_server, p_device, v_hi)
  ON CONFLICT (worker_name, server_id, device_id) DO UPDATE SET last_pos_id = v_hi;

  RETURN QUERY SELECT v_cnt, v_hi;
END;
$disc$;
