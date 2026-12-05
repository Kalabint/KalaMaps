-- Per-(server,device,day,hour) log of the H3 res-9 cells a device was in, and a
-- fingerprint of the archive beads the statistics took in for that hour.
--
-- Schema and sizing are NOT new work — a hand-built research artefact
-- (`km_hour_log_all`) already compared six candidate shapes (first-visit,
-- daily-visit, daily+facts, hourly, array-per-day, counts-only) and measured
-- this one: 79 MB in total (26 MB heap + 3 MB index + ~50 MB TOAST), against an
-- unmeasured size estimate for the heavy-mode fine table's equivalent.
-- Hourly costs the SAME disk as daily — cell-id arrays TOAST-compress by data
-- volume, not row count — and keeps detail (speed-by-hour) a daily bucket would
-- throw away.
--
-- "New cells" is deliberately NOT a stored column: it is a set-diff against the
-- union of prior days' arrays, computed at READ time (pulse.ts
-- queryPulseCellDiscovery), unioning arrays instead of scanning millions of rows.
--
-- Resolution 12 (~9 m cells, matching km_h3_agg) is too fine for "explored new
-- area": a parked device's GPS jitter reads as new cells day after day. This
-- table uses resolution 9 (~0.1 km^2) instead — coarse enough that a single
-- stop is one cell, fine enough that a same-city trip still crosses several.
--
-- Cells: the cells of the hour's beads, and the cells its moving segments cross
-- (km_h3_segments, the statistics' own rule): a bead every 500 m alone misses 44 %
-- of the cells driven through, one every 1 km 72 %. A gap (the tracker sent
-- nothing) adds no cells: its path is unknown.
--
-- Written by the statistics ingest (km_h3_ingest_chunk) in the same transaction and
-- from the same chunk, under the same cursor: one read of the archive, and what this
-- table says was taken in is what the statistics took in. The rows stay per device;
-- the statistics (km_h3_agg) are device-blind.
--
-- Fingerprint: n_points and sum_ids are the count and the ids' sum of the hour's
-- beads that were taken in. An hour whose beads at or behind the cursor no longer
-- match (a repair of the archive, a late upload, beads deleted) was changed after
-- the statistics took it in.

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
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_device_hour_cells', 'n_points', 'INT NOT NULL DEFAULT 0'],
    ['km_device_hour_cells', 'sum_ids', 'BIGINT NOT NULL DEFAULT 0']] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                      AND attname = c[2] AND NOT attisdropped) THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
    END IF;
  END LOOP;
END $$;
-- Per-device day-range scan: the read query's WHERE server_id=$1 AND deviceid=$2
-- AND day < / >= $3 is exactly the PK prefix, so no extra index is needed.

-- The separate cell-discovery pass and its cursor are gone (folded into the ingest).
DROP FUNCTION IF EXISTS km_cell_discovery_chunk(text, bigint, int);
DELETE FROM system_cursors WHERE worker_name = 'cell_discovery';

-- km_h3_cells9(server, device, lo, hi): the res-9 cells of the beads in the key range
-- (lo, hi] and of the moving segments ending there, each at the time it is booked at.
DROP FUNCTION IF EXISTS km_h3_cells9(text, bigint, timestamp, bigint, timestamp, bigint);
CREATE OR REPLACE FUNCTION km_h3_cells9(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint)
RETURNS TABLE(at timestamp, c bigint) LANGUAGE sql STABLE AS $fn$
  -- (0,0) is a null-island placeholder, never a real fix (matches pulse.ts).
  SELECT fixtime, h3_latlng_to_cell(point(ST_X(geom), ST_Y(geom)), 9)::bigint FROM km_pruned
   WHERE server_id = p_server AND deviceid = p_device
     AND (p_lo_t IS NULL OR (fixtime, id) > (p_lo_t, p_lo_i))
     AND (fixtime, id) <= (p_hi_t, p_hi_i)
     AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
  UNION
  SELECT oft, h3_latlng_to_cell(point(ST_X((dp).geom), ST_Y((dp).geom)), 9)::bigint
    FROM (SELECT oft, ST_DumpPoints(ST_Segmentize(line::geography, 20)::geometry) AS dp
            FROM km_h3_segments(p_server, p_device, p_lo_t, p_lo_i, p_hi_t, p_hi_i)
           WHERE klass = 'move') s
$fn$;

-- km_device_hours_add(server, device, lo, hi): add the beads in the key range (lo, hi]
-- and the segments ending in it to the device's hour rows (cells unioned, fingerprint
-- summed). Returns the hour rows written.
DROP FUNCTION IF EXISTS km_device_hours_add(text, bigint, timestamp, bigint, timestamp, bigint);
CREATE OR REPLACE FUNCTION km_device_hours_add(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE v_cnt bigint;
BEGIN
  INSERT INTO km_device_hour_cells AS h (server_id, deviceid, day, hod, n_cells, cells, n_points, sum_ids)
  WITH cl AS (SELECT at::date AS day, EXTRACT(HOUR FROM at)::smallint AS hod, array_agg(DISTINCT c) AS cells
                FROM km_h3_cells9(p_server, p_device, p_lo_t, p_lo_i, p_hi_t, p_hi_i) GROUP BY 1, 2),
  fp AS (SELECT fixtime::date AS day, EXTRACT(HOUR FROM fixtime)::smallint AS hod,
                count(*)::int AS n, sum(id)::bigint AS s
           FROM km_pruned
          WHERE server_id = p_server AND deviceid = p_device
            AND (p_lo_t IS NULL OR (fixtime, id) > (p_lo_t, p_lo_i))
            AND (fixtime, id) <= (p_hi_t, p_hi_i)
          GROUP BY 1, 2)
  SELECT p_server, p_device, day, hod, coalesce(cardinality(cl.cells), 0),
         coalesce(cl.cells, '{}'), coalesce(fp.n, 0), coalesce(fp.s, 0)
    FROM fp FULL JOIN cl USING (day, hod)
  ON CONFLICT (server_id, deviceid, day, hod) DO UPDATE SET
    cells = (SELECT coalesce(array_agg(DISTINCT c), '{}') FROM unnest(h.cells || EXCLUDED.cells) c),
    n_cells = (SELECT count(DISTINCT c) FROM unnest(h.cells || EXCLUDED.cells) c),
    n_points = h.n_points + EXCLUDED.n_points,
    sum_ids = h.sum_ids + EXCLUDED.sum_ids;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END $fn$;

-- km_device_hours_set(server, device, from, to): the device's hour rows in [from, to) made
-- again from the archive as it is now, up to the cursor: what km_device_hours_add would
-- have written had the ingest met the archive in this state. For a recompute.
DROP FUNCTION IF EXISTS km_device_hours_set(text, bigint, timestamp, timestamp);
CREATE OR REPLACE FUNCTION km_device_hours_set(p_server text, p_device bigint,
    p_from timestamp, p_to timestamp)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE v_ct timestamp; v_ci bigint; v_lo_t timestamp; v_lo_i bigint; v_hi_t timestamp; v_hi_i bigint;
        v_cnt bigint;
BEGIN
  SELECT last_fixtime, last_pos_id INTO v_ct, v_ci FROM system_cursors
   WHERE worker_name = 'h3' AND server_id = p_server AND device_id = p_device;
  DELETE FROM km_device_hour_cells
   WHERE server_id = p_server AND deviceid = p_device
     AND day + make_interval(hours => hod) >= p_from AND day + make_interval(hours => hod) < p_to;
  IF v_ct IS NULL THEN RETURN 0; END IF;
  -- From the bead before the window (its segment into the window is booked before it) to
  -- the first bead after it (the segment out of the window is booked in it), at most the
  -- cursor; what is booked outside the window is dropped.
  SELECT fixtime, id INTO v_lo_t, v_lo_i FROM km_pruned
   WHERE server_id = p_server AND deviceid = p_device AND fixtime < p_from
   ORDER BY fixtime DESC, id DESC LIMIT 1;
  SELECT fixtime, id INTO v_hi_t, v_hi_i FROM km_pruned
   WHERE server_id = p_server AND deviceid = p_device AND fixtime >= p_to
   ORDER BY fixtime, id LIMIT 1;
  IF v_hi_t IS NULL OR (v_hi_t, v_hi_i) > (v_ct, v_ci) THEN
    v_hi_t := v_ct; v_hi_i := v_ci;
  END IF;
  INSERT INTO km_device_hour_cells (server_id, deviceid, day, hod, n_cells, cells, n_points, sum_ids)
  WITH cl AS (SELECT at::date AS day, EXTRACT(HOUR FROM at)::smallint AS hod, array_agg(DISTINCT c) AS cells
                FROM km_h3_cells9(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i)
               WHERE at >= p_from AND at < p_to GROUP BY 1, 2),
  fp AS (SELECT fixtime::date AS day, EXTRACT(HOUR FROM fixtime)::smallint AS hod,
                count(*)::int AS n, sum(id)::bigint AS s
           FROM km_pruned
          WHERE server_id = p_server AND deviceid = p_device
            AND fixtime >= p_from AND fixtime < p_to AND (fixtime, id) <= (v_ct, v_ci)
          GROUP BY 1, 2)
  SELECT p_server, p_device, day, hod, coalesce(cardinality(cl.cells), 0),
         coalesce(cl.cells, '{}'), coalesce(fp.n, 0), coalesce(fp.s, 0)
    FROM fp FULL JOIN cl USING (day, hod);
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END $fn$;

-- km_device_hours_changed(server, device, since): the hours (their start) whose beads at or
-- behind the cursor no longer match the fingerprint the ingest wrote: changed after the
-- statistics took them in. since NULL: the whole history.
DROP FUNCTION IF EXISTS km_device_hours_changed(text, bigint, timestamp);
CREATE OR REPLACE FUNCTION km_device_hours_changed(p_server text, p_device bigint, p_since timestamp)
RETURNS TABLE(hour timestamp) LANGUAGE sql STABLE AS $fn$
WITH cur AS (SELECT last_fixtime t, last_pos_id i FROM system_cursors
              WHERE worker_name = 'h3' AND server_id = p_server AND device_id = p_device
                AND last_fixtime IS NOT NULL),
now AS (SELECT date_trunc('hour', p.fixtime) AS hour, count(*) AS n, sum(p.id) AS s
          FROM km_pruned p, cur
         WHERE p.server_id = p_server AND p.deviceid = p_device AND (p.fixtime, p.id) <= (cur.t, cur.i)
           AND (p_since IS NULL OR p.fixtime >= date_trunc('hour', p_since))
         GROUP BY 1),
had AS (SELECT day + make_interval(hours => hod) AS hour, n_points AS n, sum_ids AS s
          FROM km_device_hour_cells
         WHERE server_id = p_server AND deviceid = p_device
           AND (p_since IS NULL OR day + make_interval(hours => hod) >= date_trunc('hour', p_since)))
SELECT hour FROM now FULL JOIN had USING (hour)
 WHERE EXISTS (SELECT 1 FROM cur)
   AND (coalesce(now.n, 0) <> coalesce(had.n, 0) OR coalesce(now.s, 0) <> coalesce(had.s, 0))
 ORDER BY hour
$fn$;
