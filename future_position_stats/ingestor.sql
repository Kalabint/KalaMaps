-- v2 line-hex H3 ingest. Boundary-correct (chunked == single-pass),
-- idempotent, transactional per chunk. Cursor: the last bead's (fixtime, id) under
-- worker_name='h3', walked forward in time.
--
-- Grain: the chunk aggregator computes at time_bin (0-167, Mon=0 week-hour, from naive-UTC
-- fixtime) — the finest time key any consumer needs. The light consumer table km_h3_agg
-- (hour_of_day) regroups exactly from it (additive sums; m2 via the pooled identity; tdigest
-- union). Heavy mode additionally upserts the per-device fine head km_h3_stats.
--
-- Accel: clamp ±15 m/s² (real braking tops ~10 = 1 g; dt≈0 artifacts are rejected by the
-- kinematic gate, and anything surviving lands 10..15, above the physical range instead of
-- polluting it). a_digest_state = 0-centered signed accel tdigest (time-weighted, compression
-- 100; its size follows the group's total weight, see the note at the digest lines).
--
-- km_h3_segments(server,device,lo,hi): the segment rules, lookback bead for the boundary segment.
-- km_h3_agg_chunk(server,device,lo,hi): pure aggregator over those segments.
-- km_h3_ingest_chunk(server,device,chunk,mode): compute -> upsert agg (+stats in heavy) ->
--   the device's hour rows in km_device_hour_cells (cell_discovery.sql) -> cursor.
-- km_h3_rebuild_all(mode,chunk): full rebuild driver, COMMIT per chunk.
-- Tests: future_position_stats/test_ingestor.sql
--
ALTER TABLE km_h3_agg   ADD COLUMN IF NOT EXISTS a_digest_state tdigest;
ALTER TABLE km_h3_stats ADD COLUMN IF NOT EXISTS a_digest_state tdigest;

-- The cursor walks each device's beads FORWARD in (fixtime, id), like the pruner: an id order
-- is not time order (late uploads, history loaded again), and a segment joins two beads
-- consecutive in time. A bead that appears or changes behind the cursor is found by the
-- fingerprint in km_device_hour_cells, not by the cursor.
ALTER TABLE system_cursors ADD COLUMN IF NOT EXISTS last_fixtime timestamp;

-- ── the segment rules, one definition ──
-- km_h3_segments(server, device, lo, hi): the segments between consecutive beads whose END
-- bead lies in the key range (lo, hi] (lo NULL: from the first bead). The segment into the
-- range's first bead starts at the bead at or before lo, so chunk after chunk draws every
-- segment exactly once. A segment is booked at its start bead's time.
--   move : dt <= 30 s and 5-250 km/h. km_pruned is post-despike: the despiker is the spike
--          authority (an older relative gate took real driving for gaps, the dotted trail).
--   dwell: below 5 km/h, booked in the start bead's cell.
--   gap  : the rest: the tracker sent nothing usable, the path is unknown; it books nothing.
-- az is the true bearing (on the sphere), the one the readers bin with: a bearing taken on
-- lon/lat degrees is stretched by latitude (40 deg read as 50.5 deg at 46.5 deg N).
DROP FUNCTION IF EXISTS km_h3_agg_chunk(text,bigint,bigint,bigint);
DROP FUNCTION IF EXISTS km_h3_segments(text,bigint,timestamp,bigint,timestamp,bigint);
CREATE OR REPLACE FUNCTION km_h3_segments(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint)
RETURNS TABLE(oft timestamp, geom geometry, v float8, n_v float8, dt float8, chord float8,
              line geometry, tb smallint, az float8, klass text)
LANGUAGE sql STABLE AS $fn$
WITH src AS (
  (SELECT id, fixtime, geom, speed*1.852 AS v FROM km_pruned
    WHERE server_id=p_server AND deviceid=p_device AND p_lo_t IS NOT NULL
      AND (fixtime, id) <= (p_lo_t, p_lo_i)
    ORDER BY fixtime DESC, id DESC LIMIT 1)
  UNION ALL
  SELECT id, fixtime, geom, speed*1.852 FROM km_pruned
   WHERE server_id=p_server AND deviceid=p_device
     AND (p_lo_t IS NULL OR (fixtime, id) > (p_lo_t, p_lo_i))
     AND (fixtime, id) <= (p_hi_t, p_hi_i)
),
seg AS (SELECT fixtime, geom, v, lead(fixtime) OVER w n_ft, lead(geom) OVER w n_geom, lead(v) OVER w n_v
        FROM src WINDOW w AS (ORDER BY fixtime, id)),
s2 AS (SELECT fixtime, geom, v, n_v, n_geom, EXTRACT(EPOCH FROM (n_ft-fixtime))::float8 dt,
              ST_Distance(geom::geography,n_geom::geography) chord
       FROM seg WHERE n_ft IS NOT NULL)
SELECT fixtime, geom, v, n_v, dt, chord, ST_MakeLine(geom,n_geom),
       ((EXTRACT(ISODOW FROM fixtime)::int - 1) * 24 + EXTRACT(HOUR FROM fixtime)::int)::smallint,
       CASE WHEN ST_Equals(geom,n_geom) THEN 0 ELSE ST_Azimuth(geom::geography,n_geom::geography) END,
       CASE WHEN dt<=0 THEN 'skip'
            WHEN dt<=30 AND chord/dt*3.6>=5 AND chord/dt*3.6<=250 THEN 'move'
            WHEN chord/dt*3.6<5 THEN 'dwell' ELSE 'gap' END
FROM s2
$fn$;

-- km_h3_agg_chunk(server, device, lo, hi): the statistics of those segments, per res-12 cell,
-- week-hour and direction. A move spreads its time over the cells it crosses, by length,
-- at the speed interpolated to the middle of its piece; a dwell (up to 300 s) sits in the
-- start bead's cell at its own speed (chord/dt), not at the speeds it was reached with.
DROP FUNCTION IF EXISTS km_h3_agg_chunk(text,bigint,timestamp,bigint,timestamp,bigint);
CREATE OR REPLACE FUNCTION km_h3_agg_chunk(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint)
RETURNS TABLE(h3_index bigint, time_bin smallint, direction_bin smallint,
              n int, t float8, sum_speed float8, m2 float8, sum_cos float8, sum_sin float8,
              lowest_fixtime timestamp, highest_fixtime timestamp,
              t_digest_state tdigest, a_digest_state tdigest,
              sum_dist float8, sum_a_dt float8, sum_a2_dt float8, brake_t float8)
LANGUAGE sql STABLE AS $fn$
WITH cls AS (SELECT * FROM km_h3_segments(p_server, p_device, p_lo_t, p_lo_i, p_hi_t, p_hi_i)),
mv AS (SELECT row_number() OVER () gid, dt, v, n_v, line, tb, az, oft FROM cls WHERE klass='move'),
-- 2 m sampling (was 5 m): a res-12 cell is ~19 m across; 5 m samples skipped
-- corner-clipped cells (<5 m of line inside) — visible single-cell holes.
cand AS (SELECT DISTINCT gid, dt, v, n_v, line, tb, az, oft,
                h3_latlng_to_cell(point(ST_X((dp).geom),ST_Y((dp).geom)),12) c
         FROM (SELECT gid,dt,v,n_v,line,tb,az,oft, ST_DumpPoints(ST_Segmentize(line::geography,2)::geometry) dp FROM mv) q),
pc AS (SELECT gid, c cell, tb, az, oft, dt, v, n_v, ST_Length(cg::geography) d_c,
              ST_LineLocatePoint(line, ST_ClosestPoint(line, ST_Centroid(cg))) frac
       FROM (SELECT gid,c,tb,az,oft,dt,v,n_v,line, ST_Intersection(line, ST_SetSRID(h3_cell_to_boundary(c)::geometry,4326)) cg FROM cand) z
       WHERE ST_Length(cg::geography)>0.01),
contrib AS (
  SELECT cell, tb, (floor(degrees(az)/30)::int %12)::smallint dir, az,
         dt*d_c/sum(d_c) OVER (PARTITION BY gid) t, d_c dist, v+(n_v-v)*frac vmid,
         CASE WHEN least(v,n_v)>=2 THEN greatest(least((n_v-v)*0.27778/dt,15),-15) END a, oft
  FROM pc
  UNION ALL
  SELECT h3_latlng_to_cell(point(ST_X(geom),ST_Y(geom)),12), tb, (floor(degrees(az)/30)::int %12)::smallint, az,
         least(dt,300), chord, chord/dt*3.6, NULL::float8, oft
  FROM cls WHERE klass='dwell'
)
SELECT cell::bigint, tb, dir, count(*)::int, sum(t), sum(vmid*t),
  greatest(sum(vmid*vmid*t) - power(sum(vmid*t),2)/nullif(sum(t),0), 0),
  sum(cos(az)*t), sum(sin(az)*t), min(oft), max(oft),
  -- Digest weights are t in tenths of a second. The tdigest extension stores one entry per unit
  -- of weight and merges neighbours above a total of about 30: whole seconds round the many
  -- sub-0.5 s cell passes up to 1 (fast passes overweighted, percentiles biased high), and
  -- milliseconds fill every digest to its limit. Digests in another unit must not be merged with
  -- these; a change of unit needs a full fuposta.rebuild.
  tdigest(vmid, greatest(round(t*10)::bigint,1), 100),
  tdigest(a, greatest(round(t*10)::bigint,1), 100) FILTER (WHERE a IS NOT NULL),
  COALESCE(sum(dist),0), COALESCE(sum(a*t) FILTER (WHERE a IS NOT NULL),0), COALESCE(sum(a*a*t) FILTER (WHERE a IS NOT NULL),0),
  COALESCE(sum(t) FILTER (WHERE a < -2.5),0)
FROM contrib GROUP BY cell, tb, dir
$fn$;

-- ── transactional chunk ingest: compute once -> upsert agg (+stats in heavy) -> pre-rolls ->
-- the device's hour rows (cells and fingerprint) -> cursor, one transaction ──
DROP FUNCTION IF EXISTS km_h3_ingest_chunk(text,bigint,int);
DROP FUNCTION IF EXISTS km_h3_ingest_chunk(text,bigint,int,text);
CREATE OR REPLACE FUNCTION km_h3_ingest_chunk(p_server text, p_device bigint, p_chunk int DEFAULT 50000,
                                                 p_mode text DEFAULT 'light')
RETURNS TABLE(groups_upserted bigint, new_cursor bigint, beads bigint) LANGUAGE plpgsql AS $ing$
DECLARE v_lo_t timestamp; v_lo_i bigint; v_hi_t timestamp; v_hi_i bigint; v_n bigint; v_cnt bigint;
BEGIN
  -- Per-device advisory lock (released at tx end): concurrent callers — the live worker and
  -- a running rebuild — serialize per device, so both can run at once without double-count
  -- (the second caller blocks, then reads the advanced cursor).
  PERFORM pg_advisory_xact_lock(hashtextextended('h3:'||p_server||':'||p_device::text, 0));
  SELECT last_fixtime, last_pos_id INTO v_lo_t, v_lo_i FROM system_cursors
    WHERE worker_name='h3' AND server_id=p_server AND device_id=p_device;
  SELECT q.fixtime, q.id, q.n INTO v_hi_t, v_hi_i, v_n FROM (
    SELECT fixtime, id, count(*) OVER () n FROM (
      SELECT fixtime, id FROM km_pruned
       WHERE server_id=p_server AND deviceid=p_device
         AND (v_lo_t IS NULL OR (fixtime, id) > (v_lo_t, v_lo_i))
       ORDER BY fixtime, id LIMIT p_chunk) a
    ORDER BY fixtime DESC, id DESC LIMIT 1) q;
  IF v_hi_t IS NULL THEN RETURN QUERY SELECT 0::bigint, v_lo_i, 0::bigint; RETURN; END IF;

  -- Compute the expensive line-hex aggregation ONCE at time_bin grain; both upserts read it.
  DROP TABLE IF EXISTS _h3_chunk;
  CREATE TEMP TABLE _h3_chunk AS
    SELECT * FROM km_h3_agg_chunk(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i);

  -- Light consumer table (always): exact regroup time_bin(168) -> hour_of_day(24).
  -- m2 folds by the pooled identity (exact, not an approximation); tdigests union.
  INSERT INTO km_h3_agg (h3_index,hour_of_day,direction_bin,n,t,sum_speed,m2,sum_cos,sum_sin,
      lowest_fixtime,highest_fixtime,t_digest_state,a_digest_state,sum_dist,sum_a_dt,sum_a2_dt,brake_t)
  SELECT h3_index, (time_bin % 24)::smallint, direction_bin, sum(n)::int, sum(t), sum(sum_speed),
    greatest(sum(m2) + sum(power(sum_speed,2)/nullif(t,0)) - power(sum(sum_speed),2)/nullif(sum(t),0), 0),
    sum(sum_cos), sum(sum_sin), min(lowest_fixtime), max(highest_fixtime),
    tdigest(t_digest_state), tdigest(a_digest_state),
    sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
  FROM _h3_chunk
  GROUP BY h3_index, (time_bin % 24)::smallint, direction_bin
  ORDER BY h3_index, (time_bin % 24)::smallint, direction_bin
  ON CONFLICT (h3_index,hour_of_day,direction_bin) DO UPDATE SET
    n = km_h3_agg.n + EXCLUDED.n,
    t = km_h3_agg.t + EXCLUDED.t,
    sum_speed = km_h3_agg.sum_speed + EXCLUDED.sum_speed,
    m2 = km_h3_agg.m2 + EXCLUDED.m2 + COALESCE(POWER(EXCLUDED.sum_speed/NULLIF(EXCLUDED.t,0) - km_h3_agg.sum_speed/NULLIF(km_h3_agg.t,0),2)
         * (km_h3_agg.t*EXCLUDED.t)/NULLIF(km_h3_agg.t+EXCLUDED.t,0), 0),
    sum_cos = km_h3_agg.sum_cos + EXCLUDED.sum_cos,
    sum_sin = km_h3_agg.sum_sin + EXCLUDED.sum_sin,
    lowest_fixtime = LEAST(km_h3_agg.lowest_fixtime, EXCLUDED.lowest_fixtime),
    highest_fixtime = GREATEST(km_h3_agg.highest_fixtime, EXCLUDED.highest_fixtime),
    sum_dist = km_h3_agg.sum_dist + EXCLUDED.sum_dist,
    sum_a_dt = km_h3_agg.sum_a_dt + EXCLUDED.sum_a_dt,
    sum_a2_dt = km_h3_agg.sum_a2_dt + EXCLUDED.sum_a2_dt,
    brake_t = km_h3_agg.brake_t + EXCLUDED.brake_t,
    t_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg.t_digest_state),(EXCLUDED.t_digest_state)) v(x)),
    a_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg.a_digest_state),(EXCLUDED.a_digest_state)) v(x));
  GET DIAGNOSTICS v_cnt = ROW_COUNT;

  -- Heavy fine head: per-(server,device), full 168-bin time key.
  IF p_mode = 'heavy' THEN
    INSERT INTO km_h3_stats (server_id,h3_index,time_bin,direction_bin,device_id,n,t,sum_speed,m2,
        sum_cos,sum_sin,lowest_fixtime,highest_fixtime,highest_pos_id,t_digest_state,a_digest_state,
        sum_dist,sum_a_dt,sum_a2_dt,brake_t)
    SELECT p_server, h3_index, time_bin, direction_bin, p_device, n, t, sum_speed, m2,
        sum_cos, sum_sin, lowest_fixtime, highest_fixtime, v_hi_i, t_digest_state, a_digest_state,
        sum_dist, sum_a_dt, sum_a2_dt, brake_t
    FROM _h3_chunk
    ORDER BY h3_index, time_bin, direction_bin
    ON CONFLICT (server_id,h3_index,time_bin,direction_bin,device_id) DO UPDATE SET
      n = km_h3_stats.n + EXCLUDED.n,
      t = km_h3_stats.t + EXCLUDED.t,
      sum_speed = km_h3_stats.sum_speed + EXCLUDED.sum_speed,
      m2 = km_h3_stats.m2 + EXCLUDED.m2 + COALESCE(POWER(EXCLUDED.sum_speed/NULLIF(EXCLUDED.t,0) - km_h3_stats.sum_speed/NULLIF(km_h3_stats.t,0),2)
           * (km_h3_stats.t*EXCLUDED.t)/NULLIF(km_h3_stats.t+EXCLUDED.t,0), 0),
      sum_cos = km_h3_stats.sum_cos + EXCLUDED.sum_cos,
      sum_sin = km_h3_stats.sum_sin + EXCLUDED.sum_sin,
      lowest_fixtime = LEAST(km_h3_stats.lowest_fixtime, EXCLUDED.lowest_fixtime),
      highest_fixtime = GREATEST(km_h3_stats.highest_fixtime, EXCLUDED.highest_fixtime),
      highest_pos_id = GREATEST(km_h3_stats.highest_pos_id, EXCLUDED.highest_pos_id),
      sum_dist = km_h3_stats.sum_dist + EXCLUDED.sum_dist,
      sum_a_dt = km_h3_stats.sum_a_dt + EXCLUDED.sum_a_dt,
      sum_a2_dt = km_h3_stats.sum_a2_dt + EXCLUDED.sum_a2_dt,
      brake_t = km_h3_stats.brake_t + EXCLUDED.brake_t,
      t_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_stats.t_digest_state),(EXCLUDED.t_digest_state)) v(x)),
      a_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_stats.a_digest_state),(EXCLUDED.a_digest_state)) v(x));
  END IF;

  -- Coarse pre-rolls (always): per-tick incremental upsert so low zoom stays as fresh as
  -- street zoom (1:1 with v1, which derived the rollups every tick). Same exact-regroup
  -- rules: additive sums, pooled m2, tdigest union. No a_digest here (schema parity with v1).
  INSERT INTO km_h3_agg_all (resolution, cell, n, t, sum_speed, m2, t_digest_state,
      a_digest_state, sum_dist, sum_a_dt, sum_a2_dt, brake_t)
  SELECT r.res::smallint, h3_cell_to_parent(h3_index::h3index, r.res)::bigint,
    sum(n)::int, sum(t), sum(sum_speed),
    greatest(sum(m2) + sum(power(sum_speed,2)/nullif(t,0)) - power(sum(sum_speed),2)/nullif(sum(t),0), 0),
    tdigest(t_digest_state), tdigest(a_digest_state),
    sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
  FROM _h3_chunk, (VALUES (2),(4),(6),(8),(10)) r(res)
  GROUP BY r.res, h3_cell_to_parent(h3_index::h3index, r.res)
  ORDER BY r.res::smallint, h3_cell_to_parent(h3_index::h3index, r.res)::bigint
  ON CONFLICT (resolution, cell) DO UPDATE SET
    n = km_h3_agg_all.n + EXCLUDED.n,
    t = km_h3_agg_all.t + EXCLUDED.t,
    sum_speed = km_h3_agg_all.sum_speed + EXCLUDED.sum_speed,
    m2 = km_h3_agg_all.m2 + EXCLUDED.m2 + COALESCE(POWER(EXCLUDED.sum_speed/NULLIF(EXCLUDED.t,0) - km_h3_agg_all.sum_speed/NULLIF(km_h3_agg_all.t,0),2)
         * (km_h3_agg_all.t*EXCLUDED.t)/NULLIF(km_h3_agg_all.t+EXCLUDED.t,0), 0),
    sum_dist = km_h3_agg_all.sum_dist + EXCLUDED.sum_dist,
    sum_a_dt = km_h3_agg_all.sum_a_dt + EXCLUDED.sum_a_dt,
    sum_a2_dt = km_h3_agg_all.sum_a2_dt + EXCLUDED.sum_a2_dt,
    brake_t = km_h3_agg_all.brake_t + EXCLUDED.brake_t,
    t_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg_all.t_digest_state),(EXCLUDED.t_digest_state)) v(x)),
    a_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg_all.a_digest_state),(EXCLUDED.a_digest_state)) v(x));

  INSERT INTO km_h3_agg_by_dir (resolution, direction_bin, cell, n, t, sum_speed)
  SELECT 10::smallint, direction_bin, h3_cell_to_parent(h3_index::h3index, 10)::bigint,
    sum(n)::int, sum(t), sum(sum_speed)
  FROM _h3_chunk
  GROUP BY direction_bin, h3_cell_to_parent(h3_index::h3index, 10)
  ORDER BY direction_bin, h3_cell_to_parent(h3_index::h3index, 10)::bigint
  ON CONFLICT (resolution, direction_bin, cell) DO UPDATE SET
    n = km_h3_agg_by_dir.n + EXCLUDED.n,
    t = km_h3_agg_by_dir.t + EXCLUDED.t,
    sum_speed = km_h3_agg_by_dir.sum_speed + EXCLUDED.sum_speed;

  DROP TABLE IF EXISTS _h3_chunk;
  PERFORM km_device_hours_add(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i);
  INSERT INTO system_cursors (worker_name,server_id,device_id,last_pos_id,last_fixtime)
    VALUES ('h3',p_server,p_device,v_hi_i,v_hi_t)
    ON CONFLICT (worker_name,server_id,device_id)
    DO UPDATE SET last_pos_id=EXCLUDED.last_pos_id, last_fixtime=EXCLUDED.last_fixtime;
  RETURN QUERY SELECT v_cnt, v_hi_i, v_n;
END $ing$;

-- ── full rebuild driver: the ENABLED h3 set only (km_devices.h3_enabled — the de-duplicated
-- device set; km_pruned also carries cross-server mirrors of the same physical trackers, and
-- folding those would double-count the device-blind agg). COMMIT per chunk (no long txn). ──
CREATE OR REPLACE PROCEDURE km_h3_rebuild_all(p_mode text DEFAULT 'light', p_chunk int DEFAULT 50000)
LANGUAGE plpgsql AS $rb$
DECLARE d record; i int := 0; ndev int; r record;
BEGIN
  SELECT count(*) INTO ndev FROM km_devices WHERE h3_enabled AND NOT disabled;
  FOR d IN SELECT server_id, device_id AS deviceid FROM km_devices
           WHERE h3_enabled AND NOT disabled ORDER BY server_id, device_id LOOP
    i := i + 1;
    LOOP
      SELECT * INTO r FROM km_h3_ingest_chunk(d.server_id, d.deviceid, p_chunk, p_mode);
      COMMIT;
      -- Done = no bead was left. NOT groups=0: a 50k chunk can yield zero groups
      -- (all skip-class duplicate-fixtime beads) while plenty of data remains.
      EXIT WHEN r.beads = 0;
    END LOOP;
    RAISE NOTICE 'device %/% (% of %) caught up at cursor %', d.server_id, d.deviceid, i, ndev, r.new_cursor;
  END LOOP;
END $rb$;
