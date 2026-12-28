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

-- The cursor walks each device's beads FORWARD in (fixtime, id), like the pruner: an id order
-- is not time order (late uploads, history loaded again), and a segment joins two beads
-- consecutive in time. A bead that appears or changes behind the cursor is found by the
-- fingerprint in km_device_hour_cells, not by the cursor.

-- ── the direction bins, one definition: each cell's own geometry ──
-- A cell's bins point at its neighbours' centres (one per edge; id = H3's direction digit of
-- the directed edge - 1, so 0-5) and at its corners (id = 6 + H3's vertex number, 6-11):
-- 12 for a hexagon, 10 for a pentagon. A bin reaches halfway to the bins either side, so its
-- width is whatever the geometry gives (about 25-33 deg), and a bearing belongs to the bin
-- with the nearest centre (km_dir_bin). Bearings are true bearings on the spheroid, as the
-- segments'.
-- A bin id names a direction only within its own cell: H3's frame turns across base cells and
-- around pentagons, so nothing compares or adds ids of different cells; whatever crosses
-- cells goes through a bearing (km_dir_bin, km_dir_map). The readers take the centres
-- and widths from here (fuposta's queries, the cell-direction API).
CREATE OR REPLACE FUNCTION km_geog(p point) RETURNS geography
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ST_SetSRID(ST_MakePoint(p[0], p[1]), 4326)::geography $$;

CREATE OR REPLACE FUNCTION km_dir_bins(p_cell h3index)
RETURNS TABLE(bin smallint, centre float8, lo float8, width float8)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH o AS (SELECT km_geog(h3_cell_to_latlng(p_cell)) g),
  d AS (
    SELECT (((h3_cells_to_directed_edge(p_cell, n)::bigint >> 56) & 7) - 1)::smallint b,
           degrees(ST_Azimuth(o.g, km_geog(h3_cell_to_latlng(n)))) c
      FROM o, h3_grid_disk(p_cell, 1) n WHERE n <> p_cell
    UNION ALL
    SELECT (6 + v)::smallint,
           degrees(ST_Azimuth(o.g, km_geog(h3_vertex_to_latlng(h3_cell_to_vertex(p_cell, v)))))
      FROM o, generate_series(0, CASE WHEN h3_is_pentagon(p_cell) THEN 4 ELSE 5 END) v),
  s AS (SELECT b, c,
               coalesce(lag(c) OVER w, max(c) OVER () - 360) prev,
               coalesce(lead(c) OVER w, min(c) OVER () + 360) nxt
          FROM d WINDOW w AS (ORDER BY c))
  SELECT b, c, (c + prev) / 2 - 360 * floor((c + prev) / 720), (nxt - prev) / 2 FROM s
$$;

-- km_dir_starts(cell): where the cell's bins start (degrees, 0-360, ascending) and their ids in
-- the same order. A bearing belongs to the bin whose stretch [start, next start) holds it,
-- which is the bin with the nearest centre; past the last start it is the last bin, which
-- reaches over north to the first start.
CREATE OR REPLACE FUNCTION km_dir_starts(p_cell h3index)
RETURNS TABLE(starts float8[], ids smallint[]) LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT array_agg(lo ORDER BY lo), array_agg(bin ORDER BY lo) FROM km_dir_bins(p_cell)
$$;

-- km_dir_pick(starts, ids, bearing in degrees): the bin the bearing belongs to (see above).
CREATE OR REPLACE FUNCTION km_dir_pick(p_starts float8[], p_ids smallint[], p_bearing float8)
RETURNS smallint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_ids[coalesce(nullif(width_bucket(p_bearing - 360 * floor(p_bearing / 360), p_starts), 0),
                        cardinality(p_ids))]
$$;

-- km_dir_bin(cell, bearing in degrees): the cell's bin the bearing belongs to.
CREATE OR REPLACE FUNCTION km_dir_bin(p_cell h3index, p_bearing float8) RETURNS smallint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT km_dir_pick(starts, ids, p_bearing) FROM km_dir_starts(p_cell)
$$;

-- km_dir_map(cell, other): for each bin of the cell, the bin of another cell (a parent, a
-- neighbour) that holds its centre: how bins cross cells.
CREATE OR REPLACE FUNCTION km_dir_map(p_cell h3index, p_other h3index)
RETURNS TABLE(bin smallint, other_bin smallint) LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT a.bin, km_dir_pick(o.starts, o.ids, a.centre) FROM km_dir_bins(p_cell) a, km_dir_starts(p_other) o
$$;

-- km_dir_parent_bins(cells, res): the cells' bins and the bins of their parents at res they go
-- to; the one way the roll-ups take bins up a level.
CREATE OR REPLACE FUNCTION km_dir_parent_bins(p_cells bigint[], p_res int)
RETURNS TABLE(h3_index bigint, bin smallint, parent bigint, parent_bin smallint)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH k AS (SELECT c, h3_cell_to_parent(c::h3index, p_res) p FROM unnest(p_cells) c),
  ps AS (SELECT d.p, s.starts, s.ids FROM (SELECT DISTINCT p FROM k) d, LATERAL km_dir_starts(d.p) s)
  SELECT k.c, a.bin, k.p::bigint, km_dir_pick(ps.starts, ps.ids, a.centre)
    FROM k JOIN ps USING (p), LATERAL km_dir_bins(k.c::h3index) a
$$;

-- ── the segment rules, one definition ──
-- km_h3_segments(server, device, lo, hi): the segments between consecutive beads whose END
-- bead lies in the key range (lo, hi] (lo NULL: from the first bead). The segment into the
-- range's first bead starts at the bead at or before lo, so chunk after chunk draws every
-- segment exactly once. A segment is booked at its start bead's time.
-- With p_area (and p_hod) instead: the segments of every device in the statistics that start
-- within reach of the area (a move is at most 30 s at 250 km/h, 2.1 km) in that hour of the
-- day (p_hod NULL: every hour), and that the ingest has drawn (end bead at or behind the
-- device's cursor); each joined to its true next bead, whether or not that lies in the area.
-- For a recompute of the area.
--   move : dt <= 30 s and 5-250 km/h. km_pruned is post-despike: the despiker is the spike
--          authority (an older relative gate took real driving for gaps, the dotted trail).
--   dwell: below 5 km/h, booked in the start bead's cell.
--   gap  : the rest: the tracker sent nothing usable, the path is unknown; it books nothing.
-- az is the true bearing (on the sphere), the one the readers bin with: a bearing taken on
-- lon/lat degrees is stretched by latitude (40 deg read as 50.5 deg at 46.5 deg N).
DROP FUNCTION IF EXISTS km_h3_agg_chunk(text,bigint,timestamp,bigint,timestamp,bigint,geometry,int,bigint[]);
DROP FUNCTION IF EXISTS km_h3_segments(text,bigint,timestamp,bigint,timestamp,bigint,geometry,int);
CREATE OR REPLACE FUNCTION km_h3_segments(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint,
    p_area geometry DEFAULT NULL, p_hod int DEFAULT NULL)
RETURNS TABLE(server_id text, deviceid bigint, oft timestamp, geom geometry, v float8, n_v float8,
              dt float8, chord float8, line geometry, tb smallint, az float8, klass text)
LANGUAGE sql STABLE AS $fn$
WITH src AS (
  (SELECT id, fixtime, geom, speed*1.852 AS v FROM km_pruned
    WHERE p_area IS NULL AND server_id=p_server AND deviceid=p_device AND p_lo_t IS NOT NULL
      AND (fixtime, id) <= (p_lo_t, p_lo_i)
    ORDER BY fixtime DESC, id DESC LIMIT 1)
  UNION ALL
  SELECT id, fixtime, geom, speed*1.852 FROM km_pruned
   WHERE p_area IS NULL AND server_id=p_server AND deviceid=p_device
     AND (fixtime, id) > (coalesce(p_lo_t, '-infinity'), coalesce(p_lo_i, 0))
     AND (fixtime, id) <= (p_hi_t, p_hi_i)
),
seg AS (SELECT p_server sid, p_device did, fixtime, geom, v, lead(fixtime) OVER w n_ft, lead(geom) OVER w n_geom,
               lead(v) OVER w n_v
        FROM src WINDOW w AS (ORDER BY fixtime, id)
        UNION ALL
        SELECT b.server_id, b.deviceid, b.fixtime, b.geom, b.speed*1.852, nx.fixtime, nx.geom, nx.speed*1.852
          FROM km_pruned b
          JOIN km_devices d ON d.server_id = b.server_id AND d.device_id = b.deviceid
                           AND d.h3_enabled AND NOT d.disabled
          JOIN system_cursors c ON c.worker_name = 'h3' AND c.server_id = b.server_id
                               AND c.device_id = b.deviceid
          CROSS JOIN LATERAL (
            SELECT n.fixtime, n.id, n.geom, n.speed FROM km_pruned n
             WHERE n.server_id = b.server_id AND n.deviceid = b.deviceid
               AND (n.fixtime, n.id) > (b.fixtime, b.id)
             ORDER BY n.fixtime, n.id LIMIT 1) nx
         WHERE p_area IS NOT NULL
           AND ST_DWithin(b.geom, p_area, 2100.0 / (111320.0 * cos(radians(ST_Y(ST_Centroid(p_area))))))
           AND (p_hod IS NULL OR EXTRACT(HOUR FROM b.fixtime) = p_hod)
           AND (nx.fixtime, nx.id) <= (c.last_fixtime, c.last_pos_id)),
-- MATERIALIZED: flattened into the query below, the geodesic distance is measured again for every
-- place that names chord
s2 AS MATERIALIZED (SELECT sid, did, fixtime, geom, v, n_v, n_geom, EXTRACT(EPOCH FROM (n_ft-fixtime))::float8 dt,
              ST_Distance(geom::geography,n_geom::geography) chord
       FROM seg WHERE n_ft IS NOT NULL)
SELECT sid, did, fixtime, geom, v, n_v, dt, chord, ST_MakeLine(geom,n_geom),
       ((EXTRACT(ISODOW FROM fixtime)::int - 1) * 24 + EXTRACT(HOUR FROM fixtime)::int)::smallint,
       -- 0 where the bearing is undefined: equal points, and points a float step apart, which
       -- ST_Equals tells apart but the sphere does not (distance 0, azimuth NULL)
       coalesce(ST_Azimuth(geom::geography, n_geom::geography), 0),
       CASE WHEN dt<=0 THEN 'skip'
            WHEN dt<=30 AND chord/dt*3.6>=5 AND chord/dt*3.6<=250 THEN 'move'
            WHEN chord/dt*3.6<5 THEN 'dwell' ELSE 'gap' END
FROM s2
$fn$;

-- km_h3_jumps_set(server, device, from, to): the device's rows of km_h3_jumps with their entry
-- in [from, to), 15 min wider on both sides (a pass takes that long at most), made again from
-- the archive as it is now, up to the cursor. A pass is a 'gap' of a kilometre and more that the
-- car drove on: 15 min at most from entry to exit, the rule of droveOn in the webservice's
-- src/lib/shared/trips.ts (the other place that has it; change both), and positions at most
-- 30 s apart before the entry, as a tracker that only reports now and then jumps everywhere.
-- Many trackers hold their last position in a tunnel and jump at the far end, faster than a car
-- drives: the pass then starts at the first fix at the held position.
CREATE OR REPLACE FUNCTION km_h3_jumps_set(p_server text, p_device bigint,
    p_from timestamp, p_to timestamp)
RETURNS void LANGUAGE plpgsql AS $js$
DECLARE v_from timestamp := p_from - interval '15 minutes';
        v_to timestamp := p_to + interval '15 minutes';
        v_ct timestamp; v_ci bigint; v_hi_t timestamp; v_hi_i bigint;
BEGIN
  DELETE FROM km_h3_jumps
   WHERE server_id = p_server AND device_id = p_device AND t >= v_from AND t < v_to;
  SELECT last_fixtime, last_pos_id INTO v_ct, v_ci FROM system_cursors
   WHERE worker_name = 'h3' AND server_id = p_server AND device_id = p_device;
  IF v_ct IS NULL THEN RETURN; END IF;
  SELECT fixtime, id INTO v_hi_t, v_hi_i FROM km_pruned
   WHERE server_id = p_server AND deviceid = p_device AND fixtime >= v_to + interval '15 minutes'
   ORDER BY fixtime, id LIMIT 1;
  IF v_hi_t IS NULL OR (v_hi_t, v_hi_i) > (v_ct, v_ci) THEN
    v_hi_t := v_ct; v_hi_i := v_ci;
  END IF;
  INSERT INTO km_h3_jumps (server_id, device_id, t, cell, from_cell, seconds, metres)
  SELECT p_server, p_device, e.fixtime,
         h3_latlng_to_cell(point(ST_X(g.z), ST_Y(g.z)), 12)::bigint,
         h3_latlng_to_cell(point(ST_X(e.geom), ST_Y(e.geom)), 12)::bigint,
         EXTRACT(EPOCH FROM g.zt - e.fixtime), ST_Distance(e.geom::geography, g.z::geography)
    FROM (SELECT s.oft, s.geom, ST_EndPoint(s.line) AS z, s.oft + make_interval(secs => s.dt) AS zt,
                 s.chord / s.dt * 3.6 > 250 AS held
            FROM km_h3_segments(p_server, p_device, v_from, 0, v_hi_t, v_hi_i) s
           WHERE s.klass = 'gap' AND s.chord >= 1000 AND s.dt <= 900) g
    LEFT JOIN LATERAL (
      SELECT m.fixtime FROM km_pruned m
       WHERE g.held AND m.server_id = p_server AND m.deviceid = p_device
         AND m.fixtime < g.oft AND m.fixtime >= g.oft - interval '15 minutes'
         AND ST_Distance(m.geom::geography, g.geom::geography) > 5
       ORDER BY m.fixtime DESC LIMIT 1) moved ON true
   CROSS JOIN LATERAL (
      SELECT h.fixtime, h.geom FROM km_pruned h
       WHERE h.server_id = p_server AND h.deviceid = p_device AND h.fixtime <= g.oft
         AND h.fixtime > CASE WHEN g.held
                              THEN coalesce(moved.fixtime, g.oft - interval '15 minutes')
                              ELSE g.oft - interval '1 microsecond' END
       ORDER BY h.fixtime, h.id LIMIT 1) e
   WHERE e.fixtime >= v_from AND e.fixtime < v_to
     AND EXTRACT(EPOCH FROM g.zt - e.fixtime) <= 900
     AND EXISTS (SELECT 1 FROM km_pruned d
                  WHERE d.server_id = p_server AND d.deviceid = p_device
                    AND d.fixtime < e.fixtime AND d.fixtime >= e.fixtime - interval '30 seconds')
  ON CONFLICT DO NOTHING;
END $js$;

-- km_h3_agg_chunk(server, device, lo, hi): the statistics of those segments, per device,
-- res-12 cell, week-hour and direction. A move spreads its time over the cells it crosses,
-- by length (its piece's share of the segment's length), at the speed interpolated to the
-- middle of its piece; a dwell (up to 300 s) sits in the start bead's cell at its own speed
-- (chord/dt), not at the speeds it was reached with. With p_area, p_hod and p_cells9: the
-- same over the area's segments (see km_h3_segments), only for the res-12 cells whose res-9
-- parent is in p_cells9: a piece's share does not depend on the other pieces, so the cells
-- outside are left out before their pieces are cut (the expensive step).
CREATE OR REPLACE FUNCTION km_h3_agg_chunk(p_server text, p_device bigint,
    p_lo_t timestamp, p_lo_i bigint, p_hi_t timestamp, p_hi_i bigint,
    p_area geometry DEFAULT NULL, p_hod int DEFAULT NULL, p_cells9 bigint[] DEFAULT NULL)
RETURNS TABLE(server_id text, device_id bigint, h3_index bigint, time_bin smallint, direction_bin smallint,
              n int, t float8, sum_speed float8, m2 float8, sum_cos float8, sum_sin float8,
              lowest_fixtime timestamp, highest_fixtime timestamp,
              t_digest_state tdigest, a_digest_state tdigest,
              sum_dist float8, sum_a_dt float8, sum_a2_dt float8, brake_t float8, parent10_bin smallint)
LANGUAGE sql STABLE AS $fn$
WITH cls AS (SELECT * FROM km_h3_segments(p_server, p_device, p_lo_t, p_lo_i, p_hi_t, p_hi_i, p_area, p_hod)),
mv AS (SELECT row_number() OVER () gid, server_id sid, deviceid did, dt, v, n_v, line, tb, az, oft,
              ST_Length(line::geography) len
         FROM cls WHERE klass='move' AND (p_area IS NULL OR ST_Intersects(line, p_area))),
-- 2 m sampling (was 5 m): a res-12 cell is ~19 m across; 5 m samples skipped
-- corner-clipped cells (<5 m of line inside) — visible single-cell holes.
-- A segment's cells are made distinct segment by segment: one sort over every point of the
-- chunk (millions of rows, each carrying its segment) took most of the chunk's time.
cand AS (SELECT m.*, x.c FROM mv m CROSS JOIN LATERAL (
           SELECT DISTINCT h3_latlng_to_cell(point(ST_X(d.geom),ST_Y(d.geom)),12) c
             FROM ST_DumpPoints(ST_Segmentize(m.line::geography,2)::geometry) d
            ORDER BY c) x
          WHERE p_cells9 IS NULL OR h3_cell_to_parent(x.c, 9)::bigint = ANY(p_cells9)),
-- OFFSET 0: the piece and its length are worked out once. Flattened, every place that names
-- cg or d_c cuts the line again (four cuts and three lengths per piece).
pc AS (SELECT gid, sid, did, c cell, tb, az, oft, dt, v, n_v, len, d_c,
              ST_LineLocatePoint(line, ST_ClosestPoint(line, ST_Centroid(cg))) frac
       FROM (SELECT y.*, ST_Length(cg::geography) d_c
               FROM (SELECT gid,sid,did,c,tb,az,oft,dt,v,n_v,len,line, ST_Intersection(line, ST_SetSRID(h3_cell_to_boundary(c)::geometry,4326)) cg FROM cand OFFSET 0) y
             OFFSET 0) z
       WHERE d_c>0.01),
contrib AS (
  SELECT sid, did, cell, tb, az, dt*d_c/len t, d_c dist, v+(n_v-v)*frac vmid,
         CASE WHEN least(v,n_v)>=2 THEN greatest(least((n_v-v)*0.27778/dt,15),-15) END a, oft
  FROM pc
  UNION ALL
  SELECT server_id, deviceid, c, tb, az, least(dt,300), chord, chord/dt*3.6, NULL::float8, oft
  FROM cls, LATERAL (SELECT h3_latlng_to_cell(point(ST_X(geom),ST_Y(geom)),12) c) dc
  WHERE klass='dwell'
),
kept AS (SELECT * FROM contrib
          WHERE p_cells9 IS NULL OR h3_cell_to_parent(cell, 9)::bigint = ANY(p_cells9)),
-- the direction bin (km_dir_bin), each cell's bins worked out once: from the distinct cells,
-- as a LATERAL on the rows themselves runs for every one of them. ups: for each bin of the cell,
-- the bin of its res-10 parent that holds its centre (as km_dir_parent_bins), in the order of
-- starts and ids, so the roll-up of a chunk needs no second look at the cells' geometry.
par AS MATERIALIZED (SELECT d.p, s.starts, s.ids
          FROM (SELECT DISTINCT h3_cell_to_parent(cell, 10) p FROM kept) d, LATERAL km_dir_starts(d.p) s),
dirs AS MATERIALIZED (SELECT d.cell, b.starts, b.ids, b.ups
           FROM (SELECT DISTINCT cell FROM kept) d
           JOIN par ON par.p = h3_cell_to_parent(d.cell, 10),
           LATERAL (SELECT array_agg(lo ORDER BY lo) starts, array_agg(bin ORDER BY lo) ids,
                           array_agg(km_dir_pick(par.starts, par.ids, centre) ORDER BY lo) ups
                      FROM km_dir_bins(d.cell)) b),
binned AS (SELECT k.*, km_dir_pick(dirs.starts, dirs.ids, degrees(k.az)) dir,
                  km_dir_pick(dirs.starts, dirs.ups, degrees(k.az)) up
             FROM kept k JOIN dirs USING (cell))
SELECT sid, did, cell::bigint, tb, dir, count(*)::int, sum(t), sum(vmid*t),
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
  COALESCE(sum(t) FILTER (WHERE a < -2.5),0),
  min(up)  -- one per cell and direction
-- in key order: the rollups add these rows up and merge their digests in the order they arrive
FROM binned GROUP BY sid, did, cell, tb, dir
ORDER BY sid, did, binned.cell, tb, dir
$fn$;

-- ── locks: several workers and several ingestor instances at once ──
-- device  'h3:<server>:<device>' exclusive: one chunk of a device at a time (its cursor), and
--         the device's hour rows.
-- region  'h3r:<res-6 cell>' (about 36 km2): a chunk takes it SHARED for every region its rows land in, a
--         remake EXCLUSIVE for the regions it rewrites. Chunks run side by side; a remake waits
--         for the chunks in its regions and they wait for it, so a chunk's rows are either in
--         what the remake reads (committed before) or added on top of what it wrote (after).
--         Rollups at res 10, 8 and 6 lie inside a res-6 region.
-- coarse  'h3coarse': the res-4 and res-2 rollups span regions. Chunks take it SHARED for the
--         rollup upsert; a remake EXCLUSIVE for its last step only (res 4 and 2 from res 6).
-- Order: device, then regions (sorted), then coarse; a chunk holding coarse holds all its
-- regions, so no one waits in a circle.
DROP FUNCTION IF EXISTS km_h3_lock_regions(bigint[], boolean);
CREATE OR REPLACE FUNCTION km_h3_lock_regions(p_cells bigint[], p_exclusive boolean)
RETURNS void LANGUAGE plpgsql AS $lr$
DECLARE r bigint;
BEGIN
  FOR r IN SELECT DISTINCT h3_cell_to_parent(c::h3index, 6)::bigint FROM unnest(p_cells) c ORDER BY 1 LOOP
    IF p_exclusive THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('h3r:'||r::text, 0));
    ELSE
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('h3r:'||r::text, 0));
    END IF;
  END LOOP;
END $lr$;

-- ── transactional chunk ingest: compute once -> upsert agg (+stats in heavy) -> pre-rolls ->
-- the device's hour rows (cells and fingerprint) -> cursor, one transaction ──
DROP FUNCTION IF EXISTS km_h3_ingest_chunk(text,bigint,int,text,boolean);
CREATE OR REPLACE FUNCTION km_h3_ingest_chunk(p_server text, p_device bigint, p_chunk int DEFAULT 50000,
                                                 p_mode text DEFAULT 'light', p_try boolean DEFAULT false)
RETURNS TABLE(groups_upserted bigint, new_cursor bigint, beads bigint) LANGUAGE plpgsql AS $ing$
DECLARE v_lo_t timestamp; v_lo_i bigint; v_hi_t timestamp; v_hi_i bigint; v_n bigint; v_cnt bigint;
BEGIN
  -- Per-device advisory lock (released at tx end): one chunk of a device at a time. p_try: a
  -- device another worker or instance is busy with is skipped (no beads, no cursor) instead
  -- of waited for.
  IF p_try THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended('h3:'||p_server||':'||p_device::text, 0)) THEN
      RETURN QUERY SELECT 0::bigint, NULL::bigint, 0::bigint; RETURN;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended('h3:'||p_server||':'||p_device::text, 0));
  END IF;
  SELECT last_fixtime, last_pos_id INTO v_lo_t, v_lo_i FROM system_cursors
    WHERE worker_name='h3' AND server_id=p_server AND device_id=p_device;
  SELECT q.fixtime, q.id, q.n INTO v_hi_t, v_hi_i, v_n FROM (
    SELECT fixtime, id, count(*) OVER () n FROM (
      SELECT fixtime, id FROM km_pruned
       WHERE server_id=p_server AND deviceid=p_device
         AND (fixtime, id) > (coalesce(v_lo_t, '-infinity'), coalesce(v_lo_i, 0))
       ORDER BY fixtime, id LIMIT p_chunk) a
    ORDER BY fixtime DESC, id DESC LIMIT 1) q;
  IF v_hi_t IS NULL THEN RETURN QUERY SELECT 0::bigint, v_lo_i, 0::bigint; RETURN; END IF;

  -- Compute the expensive line-hex aggregation ONCE at time_bin grain; both upserts read it.
  -- kept for the connection and emptied at commit: made and dropped on every tick, it is a
  -- catalogue change each time
  CREATE TEMP TABLE IF NOT EXISTS _h3_chunk ON COMMIT DELETE ROWS AS
    SELECT * FROM km_h3_agg_chunk(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i) WITH NO DATA;
  INSERT INTO _h3_chunk
    SELECT * FROM km_h3_agg_chunk(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i);
  PERFORM km_h3_lock_regions(ARRAY(SELECT DISTINCT h3_index FROM _h3_chunk), false);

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
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('h3coarse', 0));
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

  INSERT INTO km_h3_agg_by_hour (resolution, hour_of_day, cell, n, t, sum_speed,
      t_digest_state, a_digest_state)
  SELECT r.res::smallint, (time_bin % 24)::smallint, h3_cell_to_parent(h3_index::h3index, r.res)::bigint,
    sum(n)::int, sum(t), sum(sum_speed), tdigest(t_digest_state), tdigest(a_digest_state)
  FROM _h3_chunk, (VALUES (2),(4),(6)) r(res)
  GROUP BY r.res, (time_bin % 24)::smallint, h3_cell_to_parent(h3_index::h3index, r.res)
  ORDER BY 1, 2, 3
  ON CONFLICT (resolution, hour_of_day, cell) DO UPDATE SET
    n = km_h3_agg_by_hour.n + EXCLUDED.n,
    t = km_h3_agg_by_hour.t + EXCLUDED.t,
    sum_speed = km_h3_agg_by_hour.sum_speed + EXCLUDED.sum_speed,
    t_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg_by_hour.t_digest_state),(EXCLUDED.t_digest_state)) v(x)),
    a_digest_state = (SELECT tdigest(x) FROM (VALUES (km_h3_agg_by_hour.a_digest_state),(EXCLUDED.a_digest_state)) v(x));

  -- a bin id is local to its cell: each goes to the parent's bin that holds its centre
  INSERT INTO km_h3_agg_by_dir (resolution, direction_bin, cell, n, t, sum_speed)
  SELECT 10::smallint, parent10_bin, h3_cell_to_parent(h3_index::h3index, 10)::bigint,
         sum(n)::int, sum(t), sum(sum_speed)
  FROM _h3_chunk
  GROUP BY 2, 3
  ORDER BY 2, 3
  ON CONFLICT (resolution, direction_bin, cell) DO UPDATE SET
    n = km_h3_agg_by_dir.n + EXCLUDED.n,
    t = km_h3_agg_by_dir.t + EXCLUDED.t,
    sum_speed = km_h3_agg_by_dir.sum_speed + EXCLUDED.sum_speed;

  DELETE FROM _h3_chunk;  -- the next chunk may run in this transaction
  PERFORM km_device_hours_add(p_server, p_device, v_lo_t, v_lo_i, v_hi_t, v_hi_i);
  INSERT INTO system_cursors (worker_name,server_id,device_id,last_pos_id,last_fixtime)
    VALUES ('h3',p_server,p_device,v_hi_i,v_hi_t)
    ON CONFLICT (worker_name,server_id,device_id)
    DO UPDATE SET last_pos_id=EXCLUDED.last_pos_id, last_fixtime=EXCLUDED.last_fixtime;
  PERFORM km_h3_jumps_set(p_server, p_device, coalesce(v_lo_t, '-infinity'), v_hi_t);
  RETURN QUERY SELECT v_cnt, v_hi_i, v_n;
END $ing$;

-- ── remaking cells: one core, three sources of cells ──
-- The statistics are device-blind and their digests do not subtract, so a contribution cannot
-- be taken out and put back. Instead a set of res-9 cells is made again, for one hour of the
-- day or all of them, from all devices' segments as far as each device's ingest has drawn them
-- (km_h3_agg_chunk's area mode). The cells come from:
--   changed hours (km_h3_queue_changed): the cells a device's changed hours touched, before
--     and after the change, for those hours of the day only;
--   a device leaving the statistics (km_h3_drop): its cells, from its hour rows;
--   a change of the rules (km_h3_rolling_start): every cell.
-- All three go to the queue km_h3_todo, keyed (hour of the day or all, cell), so a cell is
-- remade once however many days or crossings touched it. Workers and instances claim batches
-- from it (km_h3_todo_step), the stored rows serving meanwhile, each batch replaced at once.
-- The queue is derived: should it be lost it is filled again from the data (see ingestor.py).

-- The hour rollup (km_h3_agg_by_hour) under some res-6 cells, for one hour of the day or all
-- (p_hod NULL). Res 6 comes from km_h3_agg through the (hour, res-8 parent) index, so the
-- caller holds those regions exclusively; res 4 and 2 come from the next finer level and
-- need the coarse lock.
CREATE OR REPLACE FUNCTION km_h3_by_hour_res6(p_cells6 bigint[], p_hod int)
RETURNS void LANGUAGE plpgsql AS $bh6$
DECLARE v_hours smallint[];
BEGIN
  v_hours := ARRAY(SELECT h::smallint FROM generate_series(0, 23) h WHERE p_hod IS NULL OR h = p_hod);
  DELETE FROM km_h3_agg_by_hour
   WHERE resolution = 6 AND hour_of_day = ANY(v_hours) AND cell = ANY(p_cells6);
  INSERT INTO km_h3_agg_by_hour (resolution, hour_of_day, cell, n, t, sum_speed,
      t_digest_state, a_digest_state)
  SELECT 6, hour_of_day, h3_cell_to_parent(h3_index::h3index, 6)::bigint,
    sum(n)::int, sum(t), sum(sum_speed), tdigest(t_digest_state), tdigest(a_digest_state)
  FROM km_h3_agg
  WHERE hour_of_day = ANY(v_hours)
    AND h3_cell_to_parent(h3_index::h3index, 8) = ANY(ARRAY(
          SELECT h3_cell_to_children(c::h3index, 8) FROM unnest(p_cells6) c))
  GROUP BY hour_of_day, h3_cell_to_parent(h3_index::h3index, 6);
END $bh6$;

CREATE OR REPLACE FUNCTION km_h3_by_hour_coarse(p_cells6 bigint[], p_hod int)
RETURNS void LANGUAGE plpgsql AS $bhc$
DECLARE r int; v_par bigint[]; v_hours smallint[];
BEGIN
  v_hours := ARRAY(SELECT h::smallint FROM generate_series(0, 23) h WHERE p_hod IS NULL OR h = p_hod);
  FOREACH r IN ARRAY ARRAY[4, 2] LOOP
    v_par := ARRAY(SELECT DISTINCT h3_cell_to_parent(c::h3index, r)::bigint FROM unnest(p_cells6) c);
    DELETE FROM km_h3_agg_by_hour
     WHERE resolution = r AND hour_of_day = ANY(v_hours) AND cell = ANY(v_par);
    INSERT INTO km_h3_agg_by_hour (resolution, hour_of_day, cell, n, t, sum_speed,
        t_digest_state, a_digest_state)
    SELECT r, hour_of_day, h3_cell_to_parent(cell::h3index, r)::bigint,
      sum(n)::int, sum(t), sum(sum_speed), tdigest(t_digest_state), tdigest(a_digest_state)
    FROM km_h3_agg_by_hour
    WHERE resolution = r + 2 AND hour_of_day = ANY(v_hours)
      AND cell = ANY(ARRAY(SELECT h3_cell_to_children(p::h3index, r + 2)::bigint FROM unnest(v_par) p))
    GROUP BY hour_of_day, h3_cell_to_parent(cell::h3index, r);
  END LOOP;
END $bhc$;

-- One step of the first fill of km_h3_agg_by_hour in an existing database: the next res-6
-- regions, about p_points points of them (at least one), so chunks in them wait only briefly
-- and everything else goes on. The place reached is the table's comment; after the last region
-- res 4 and 2 are made from res 6 and the comment reads 'ready', from when the map reads the
-- table. Chunks add to it meanwhile; a region's remake replaces what they added. Returns the
-- regions made (0: nothing to do, or another instance is at it).
CREATE OR REPLACE FUNCTION km_h3_by_hour_fill_step(p_points bigint DEFAULT 200000)
RETURNS integer LANGUAGE plpgsql AS $bhf$
DECLARE v_note text; v_cells bigint[];
BEGIN
  v_note := obj_description('km_h3_agg_by_hour'::regclass, 'pg_class');
  IF v_note = 'ready' THEN RETURN 0; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('h3byhour', 0)) THEN RETURN 0; END IF;
  SELECT array_agg(cell) INTO v_cells FROM (
    SELECT cell, sum(n) OVER (ORDER BY cell) - n AS before FROM (
      SELECT cell, n FROM km_h3_agg_all
       WHERE resolution = 6 AND cell > coalesce(substring(v_note FROM 'filling (\d+)')::bigint, 0)
       ORDER BY cell LIMIT 500) a) b
   WHERE before < p_points;
  IF v_cells IS NOT NULL THEN
    PERFORM km_h3_lock_regions(v_cells, true);
    PERFORM km_h3_by_hour_res6(v_cells, NULL);
    EXECUTE format('COMMENT ON TABLE km_h3_agg_by_hour IS %L',
                   'filling ' || (SELECT max(c) FROM unnest(v_cells) c));
    RETURN cardinality(v_cells);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('h3coarse', 0));
  PERFORM km_h3_by_hour_coarse(
    ARRAY(SELECT cell FROM km_h3_agg_all WHERE resolution = 6), NULL);
  COMMENT ON TABLE km_h3_agg_by_hour IS 'ready';
  RETURN 0;
END $bhf$;

-- km_h3_remake(cells9, hod, mode): make the statistics under those res-9 cells again, for
-- hour of the day p_hod (NULL: every hour), and the rollups above them, each level from the
-- next finer one. It holds its res-6 regions exclusively (see the locks above): chunks in
-- them wait, everything elsewhere goes on, and remakes of other regions run alongside.
-- Returns the km_h3_agg rows written.
DROP FUNCTION IF EXISTS km_h3_remake(bigint[], int, text);
CREATE OR REPLACE FUNCTION km_h3_remake(p_cells9 bigint[], p_hod int, p_mode text DEFAULT 'light')
RETURNS bigint LANGUAGE plpgsql AS $rm$
DECLARE v_area geometry; v_n bigint; r int; v_par bigint[];
BEGIN
  IF coalesce(cardinality(p_cells9), 0) = 0 THEN RETURN 0; END IF;
  PERFORM km_h3_lock_regions(p_cells9, true);
  -- The area the segments are read from reaches one ring further: a res-12 cell under a
  -- res-9 cell can lie partly outside its outline (H3 children are not contained).
  SELECT ST_Union(ST_SetSRID(h3_cell_to_boundary(k)::geometry, 4326)) INTO v_area
    FROM (SELECT DISTINCT k FROM unnest(p_cells9) c, h3_grid_disk(c::h3index, 1) k) x;

  CREATE TEMP TABLE _rm_kids ON COMMIT DROP AS
    SELECT h3_cell_to_children(c::h3index, 12)::bigint AS h3_index FROM unnest(p_cells9) c;
  CREATE TEMP TABLE _rm_chunk ON COMMIT DROP AS
    SELECT * FROM km_h3_agg_chunk(NULL, NULL, NULL, NULL, NULL, NULL, v_area, p_hod, p_cells9);

  DELETE FROM km_h3_agg WHERE (p_hod IS NULL OR hour_of_day = p_hod)
    AND h3_index IN (SELECT h3_index FROM _rm_kids);
  INSERT INTO km_h3_agg (h3_index,hour_of_day,direction_bin,n,t,sum_speed,m2,sum_cos,sum_sin,
      lowest_fixtime,highest_fixtime,t_digest_state,a_digest_state,sum_dist,sum_a_dt,sum_a2_dt,brake_t)
  SELECT h3_index, (time_bin % 24)::smallint, direction_bin, sum(n)::int, sum(t), sum(sum_speed),
    greatest(sum(m2) + sum(power(sum_speed,2)/nullif(t,0)) - power(sum(sum_speed),2)/nullif(sum(t),0), 0),
    sum(sum_cos), sum(sum_sin), min(lowest_fixtime), max(highest_fixtime),
    tdigest(t_digest_state), tdigest(a_digest_state),
    sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
  FROM _rm_chunk GROUP BY h3_index, (time_bin % 24)::smallint, direction_bin;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  IF p_mode = 'heavy' THEN
    DELETE FROM km_h3_stats WHERE (p_hod IS NULL OR time_bin % 24 = p_hod)
      AND h3_index IN (SELECT h3_index FROM _rm_kids);
    INSERT INTO km_h3_stats (server_id,h3_index,time_bin,direction_bin,device_id,n,t,sum_speed,m2,
        sum_cos,sum_sin,lowest_fixtime,highest_fixtime,highest_pos_id,t_digest_state,a_digest_state,
        sum_dist,sum_a_dt,sum_a2_dt,brake_t)
    SELECT k.server_id, h3_index, time_bin, direction_bin, k.device_id, n, t, sum_speed, m2,
        sum_cos, sum_sin, lowest_fixtime, highest_fixtime, c.last_pos_id, t_digest_state, a_digest_state,
        sum_dist, sum_a_dt, sum_a2_dt, brake_t
    FROM _rm_chunk k JOIN system_cursors c ON c.worker_name = 'h3'
      AND c.server_id = k.server_id AND c.device_id = k.device_id;
  END IF;

  -- rollups under the cells: res 10 from km_h3_agg, then each coarser level from the next finer
  v_par := ARRAY(SELECT h3_cell_to_children(c::h3index, 10)::bigint FROM unnest(p_cells9) c);
  DELETE FROM km_h3_agg_all WHERE resolution = 10 AND cell = ANY(v_par);
  INSERT INTO km_h3_agg_all (resolution, cell, n, t, sum_speed, m2, t_digest_state,
      a_digest_state, sum_dist, sum_a_dt, sum_a2_dt, brake_t)
  SELECT 10, h3_cell_to_parent(h3_index::h3index, 10)::bigint, sum(n)::int, sum(t), sum(sum_speed),
    greatest(sum(m2) + sum(power(sum_speed,2)/nullif(t,0)) - power(sum(sum_speed),2)/nullif(sum(t),0), 0),
    tdigest(t_digest_state), tdigest(a_digest_state),
    sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
  FROM km_h3_agg WHERE h3_index IN (SELECT h3_index FROM _rm_kids)
  GROUP BY h3_cell_to_parent(h3_index::h3index, 10);
  DELETE FROM km_h3_agg_by_dir WHERE resolution = 10 AND cell = ANY(v_par);
  -- bins only of the cells that hold rows: few of the res-12 children do, and each cell's bins
  -- are worked out from its geometry
  INSERT INTO km_h3_agg_by_dir (resolution, direction_bin, cell, n, t, sum_speed)
  WITH a AS MATERIALIZED (SELECT h3_index, direction_bin, n, t, sum_speed FROM km_h3_agg
                           WHERE h3_index IN (SELECT h3_index FROM _rm_kids))
  SELECT 10, m.parent_bin, m.parent, sum(a.n)::int, sum(a.t), sum(a.sum_speed)
  FROM a
  JOIN km_dir_parent_bins(ARRAY(SELECT DISTINCT h3_index FROM a), 10) m
    ON m.h3_index = a.h3_index AND m.bin = a.direction_bin
  GROUP BY m.parent_bin, m.parent;
  -- the hour rollup: res 6 under the regions held, its coarser levels after the loop below
  -- has taken the coarse lock
  v_par := ARRAY(SELECT DISTINCT h3_cell_to_parent(c::h3index, 6)::bigint FROM unnest(p_cells9) c);
  PERFORM km_h3_by_hour_res6(v_par, p_hod);
  FOREACH r IN ARRAY ARRAY[8, 6, 4, 2] LOOP
    -- res 4 and 2 span regions: the last step, under the coarse lock
    IF r = 4 THEN PERFORM pg_advisory_xact_lock(hashtextextended('h3coarse', 0)); END IF;
    v_par := ARRAY(SELECT DISTINCT h3_cell_to_parent(c::h3index, r)::bigint FROM unnest(p_cells9) c);
    DELETE FROM km_h3_agg_all WHERE resolution = r AND cell = ANY(v_par);
    INSERT INTO km_h3_agg_all (resolution, cell, n, t, sum_speed, m2, t_digest_state,
        a_digest_state, sum_dist, sum_a_dt, sum_a2_dt, brake_t)
    SELECT r, h3_cell_to_parent(cell::h3index, r)::bigint, sum(n)::int, sum(t), sum(sum_speed),
      greatest(sum(m2) + sum(power(sum_speed,2)/nullif(t,0)) - power(sum(sum_speed),2)/nullif(sum(t),0), 0),
      tdigest(t_digest_state), tdigest(a_digest_state),
      sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
    FROM km_h3_agg_all
    WHERE resolution = r + 2
      AND cell IN (SELECT h3_cell_to_children(p::h3index, r + 2)::bigint FROM unnest(v_par) p)
    GROUP BY h3_cell_to_parent(cell::h3index, r);
  END LOOP;
  PERFORM km_h3_by_hour_coarse(
    ARRAY(SELECT DISTINCT h3_cell_to_parent(c::h3index, 6)::bigint FROM unnest(p_cells9) c), p_hod);
  DROP TABLE _rm_kids;
  DROP TABLE _rm_chunk;
  RETURN v_n;
END $rm$;

-- The queue of res-9 cells to make again, for one hour of the day (hod 0-23) or all (-1).
-- tries: failed remakes of the entry. An entry that failed is claimed alone, after the others,
-- and set aside into km_h3_todo_failed after the third failure, with the error: one cell that
-- always fails must not hold up the queue, nor take its batch with it.
-- w: what remaking the entry costs, which is the data stored under the cell (km_h3_cell_weight:
-- 1 for the entry plus the points under it), not how many entries a step carries.
-- ord: the place the entry's res-6 region takes in its remake (km_h3_region_ord), the same
-- number for every entry of that region. NULL for an entry queued outside a remake: those keep
-- the spatial order and go ahead of the remake's.
CREATE TABLE IF NOT EXISTS km_h3_todo (cell9 bigint NOT NULL, hod smallint NOT NULL,
                                       tries smallint NOT NULL DEFAULT 0,
                                       w bigint NOT NULL DEFAULT 1,
                                       ord double precision NULL,
                                       PRIMARY KEY (hod, cell9));
-- km_h3_prep: the steps of a rules set-up ("preparing") already done, so one cut short goes
-- on where it stopped (ingestor.py start_rolling).
CREATE TABLE IF NOT EXISTS km_h3_prep (server_id text NOT NULL, device_id bigint NOT NULL,
                                       PRIMARY KEY (server_id, device_id));
CREATE TABLE IF NOT EXISTS km_h3_todo_failed (cell9 bigint NOT NULL, hod smallint NOT NULL,
                                              error text, failed_at timestamptz NOT NULL DEFAULT now(),
                                              PRIMARY KEY (hod, cell9));
-- The queue's episode, one row: the work queued since the queue last stood empty. w_total is
-- the sum of the weights every enqueue actually inserted, since when the episode started.
-- "% done" is 1 - (the weight still in the queue) / w_total; the step that finds the queue
-- empty resets it. seed is the remake under way's order number (km_h3_rolling_start draws a
-- new one, km_h3_rolling_device reads this one), and outlives the reset: what a remake drew
-- belongs to that remake, not to how far it got.
CREATE TABLE IF NOT EXISTS km_h3_todo_episode (
    id      smallint    NOT NULL DEFAULT 1 PRIMARY KEY,  -- one row: a constant key
    w_total bigint      NOT NULL DEFAULT 0,
    since   timestamptz NOT NULL DEFAULT now(),
    seed    bigint      NOT NULL DEFAULT 0
);

-- The episode's queued weight: what the enqueues since the reset added. Nothing inserted (an
-- entry already in the queue keeps its row) adds nothing, and so touches no row.
CREATE OR REPLACE FUNCTION km_h3_episode_add(p_w bigint) RETURNS bigint LANGUAGE plpgsql AS $ea$
BEGIN
  IF coalesce(p_w, 0) > 0 THEN
    INSERT INTO km_h3_todo_episode (id, w_total) VALUES (1, p_w)
      ON CONFLICT (id) DO UPDATE SET w_total = km_h3_todo_episode.w_total + EXCLUDED.w_total;
  END IF;
  RETURN coalesce(p_w, 0);
END $ea$;

-- ── what a queued cell weighs ──
-- The measured cost of a queue step spans 659x for the same number of entries and follows the
-- data stored under the cells, not the entries (the correlation with entries per step is 0.36).
-- So the queue carries a weight per entry, and km_h3_cell_weight is what it is: 1 for the
-- entry itself plus the points stored under the cell.
--   hod -1 (every hour of the day): the res-10 rollups of the cell's 7 res-10 children, one
--     primary-key lookup each in km_h3_agg_all.
--   hod 0-23: the stored counts in km_h3_agg for that hour of the day over the cell's res-12
--     children. A cell's descendants are one contiguous range of ids (H3 orders children by
--     their digits), so this is an index range over the primary key, not a scan.
-- The cells of every entry holding statistics, for every hour of the day, with the same weight:
-- grouped over km_h3_agg, so the weight is the stored count summed once per cell rather than
-- km_h3_cell_weight called per res-12 row.
-- p_hod is an integer as everywhere else in this file (km_h3_remake, km_h3_segments): an hour
-- of the day arrives as a plain integer from callers, and Postgres resolves a function's
-- signature before it casts, so a smallint parameter would leave every call with an integer
-- literal (the -1 of km_h3_drop and the rest) unresolvable.
CREATE OR REPLACE FUNCTION km_h3_cell_weight(p_cell9 bigint, p_hod integer)
RETURNS bigint LANGUAGE sql STABLE AS $cw$
  SELECT 1 + coalesce(CASE WHEN p_hod < 0 THEN
           (SELECT sum(a.n)::bigint FROM km_h3_agg_all a
             WHERE a.resolution = 10
               AND a.cell = ANY(ARRAY(SELECT h3_cell_to_children(p_cell9::h3index, 10)::bigint)))
         ELSE
           (SELECT sum(a.n)::bigint FROM km_h3_agg a
             WHERE a.hour_of_day = p_hod
               AND a.h3_index BETWEEN (SELECT min(x::bigint) FROM h3_cell_to_children(p_cell9::h3index, 12) x)
                               AND (SELECT max(x::bigint) FROM h3_cell_to_children(p_cell9::h3index, 12) x)
               AND h3_cell_to_parent(a.h3_index::h3index, 9)::bigint = p_cell9)
         END, 0)
$cw$;

DROP FUNCTION IF EXISTS km_h3_cells9_weighted();
CREATE OR REPLACE FUNCTION km_h3_cells9_weighted()
RETURNS TABLE(cell9 bigint, w bigint) LANGUAGE sql STABLE AS $c9$
  SELECT s.cell9, 1 + s.w FROM (
    SELECT h3_cell_to_parent(h3_index::h3index, 9)::bigint cell9, sum(n) w
      FROM km_h3_agg GROUP BY h3_cell_to_parent(h3_index::h3index, 9)) s
$c9$;

-- ── the claim's guard on the region ──
-- A remake rewrites a whole res-6 region at once, so the claim must not hand two workers part
-- of the same one: each would re-read the region's surroundings and the two would write over
-- each other's work. The claim therefore takes the region's lock BEFORE it takes an entry, and
-- passes an entry over when another worker holds it. The lock is the one km_h3_lock_regions
-- takes for a remake (the same key, exclusive, for the transaction), so the remake the claim
-- goes on to run re-takes a lock its transaction already holds and never waits on itself.
-- An entry that is not a cell has no region (test_ingestor.sql T13 puts one there on purpose):
-- there is nothing to guard and it is claimed as before, to fail on its own remake.
DROP FUNCTION IF EXISTS km_h3_region_take(bigint);
CREATE OR REPLACE FUNCTION km_h3_region_take(p_cell9 bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $rt$
DECLARE v_key bigint;
BEGIN
  BEGIN
    -- the same key km_h3_lock_regions builds for the same res-6 cell
    v_key := hashtextextended('h3r:' || h3_cell_to_parent(p_cell9::h3index, 6)::bigint::text, 0);
  EXCEPTION
    WHEN OTHERS THEN RETURN true;
  END;
  RETURN pg_try_advisory_xact_lock(v_key);
END $rt$;

-- ── the order a remake works its regions in ──
-- A change of the rules makes every stored cell wrong, which counts as a rebuild: the work it
-- queues should lie evenly over the map rather than fill one corner, so that what is left
-- when it is cut short (or still running alongside the ingest) is spread out instead of a
-- finished half and an untouched half. Each res-6 region therefore draws its number from the
-- remake's seed and its own id (km_h3_region_ord, into [0, 1)), and the claim takes them
-- lowest first. Every entry of one region draws the same number, so a claim still takes the
-- region whole and the guard above stays what it was. Entries queued outside a remake carry no
-- number and are worked first: they are live-ish work and must not wait behind a whole remake.
DROP FUNCTION IF EXISTS km_h3_region_ord(bigint, bigint);
CREATE OR REPLACE FUNCTION km_h3_region_ord(p_seed bigint, p_cell9 bigint)
RETURNS double precision LANGUAGE sql STABLE AS $ro$
  -- the hash's sign bit cleared, then scaled: the same number for one region under one seed,
  -- a different one under another seed, and nothing to sort by but the number itself
  SELECT (hashtextextended('h3o:' || coalesce(p_seed, 0)::text || ':'
                           || h3_cell_to_parent(p_cell9::h3index, 6)::bigint::text, 0)
          & 9223372036854775807)::double precision / 9223372036854775808.0
$ro$;

-- km_h3_queue_changed(server, device, hours[], all_hours): the device's changed hours: its
-- hour rows of those hours are made again (km_device_hours_set), and the cells they touched
-- before and after, with their neighbours (a res-12 cell's res-9 parent can be a neighbour
-- of the res-9 cell its centre lies in), are queued for those hours of the day (all_hours:
-- for every hour, when there are many). The hour of the bead before each changed hour comes
-- along: the segment into the hour starts there (a dwell can start hours earlier). Returns
-- the queue entries added.
DROP FUNCTION IF EXISTS km_h3_queue_changed(text, bigint, timestamp[], boolean);
CREATE OR REPLACE FUNCTION km_h3_queue_changed(p_server text, p_device bigint, p_hours timestamp[],
                                               p_all_hours boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql AS $qc$
DECLARE h int; v_all timestamp[]; v_hours timestamp[]; v_old bigint[]; v_cnt bigint := 0;
        v_n bigint; v_w bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('h3:'||p_server||':'||p_device::text, 0));
  v_all := ARRAY(
    SELECT date_trunc('hour', x) FROM unnest(p_hours) x
    UNION
    SELECT date_trunc('hour', (SELECT fixtime FROM km_pruned
                                WHERE server_id = p_server AND deviceid = p_device
                                  AND fixtime < date_trunc('hour', x)
                                ORDER BY fixtime DESC, id DESC LIMIT 1))
      FROM unnest(p_hours) x);
  v_all := array_remove(v_all, NULL);
  FOR h IN SELECT DISTINCT EXTRACT(HOUR FROM x)::int FROM unnest(v_all) x LOOP
    v_hours := ARRAY(SELECT x FROM unnest(v_all) x WHERE EXTRACT(HOUR FROM x) = h);
    SELECT coalesce(array_agg(DISTINCT c), '{}') INTO v_old
      FROM km_device_hour_cells, unnest(cells) c
     WHERE server_id = p_server AND deviceid = p_device
       AND day + make_interval(hours => hod) = ANY(v_hours);
    PERFORM km_device_hours_set(p_server, p_device, x, x + interval '1 hour') FROM unnest(v_hours) x;
    PERFORM km_h3_jumps_set(p_server, p_device, x, x + interval '1 hour') FROM unnest(v_hours) x;
    WITH src AS (
      SELECT DISTINCT k::bigint cell9,
             CASE WHEN p_all_hours THEN -1::smallint ELSE h::smallint END hod
        FROM (SELECT unnest(v_old) c
              UNION SELECT c FROM km_device_hour_cells, unnest(cells) c
                     WHERE server_id = p_server AND deviceid = p_device
                       AND day + make_interval(hours => hod) = ANY(v_hours)) x,
             h3_grid_disk(c::h3index, 1) k),
    ins AS (
      INSERT INTO km_h3_todo (cell9, hod, w)
      SELECT cell9, hod, km_h3_cell_weight(cell9, hod) FROM src
      ON CONFLICT DO NOTHING
      RETURNING w)
    SELECT count(*), coalesce(sum(w), 0)::bigint INTO v_n, v_w FROM ins;
    v_cnt := v_cnt + v_n;
    PERFORM km_h3_episode_add(v_w);
  END LOOP;
  RETURN v_cnt;
END $qc$;

-- km_h3_todo_claim(retry): the entry to claim next, out of zero or one. The candidates are
-- walked in claim order — hour of the day, then the remake's draw with NULL first
-- (km_h3_region_ord), then the cell; retry: failed entries' tries lowest first — and each
-- candidate's region guard (km_h3_region_take) is tried only as its entry comes up, the walk
-- stopping at the first region taken. Taking the guard inside the claim's WHERE instead ran
-- it on EVERY queue row before the sort (no index serves the order) and held, until the step
-- ended, every free region's transaction lock: one step locked the whole queue, serialising
-- the workers and putting thousands of advisory locks into one transaction. Now at most one
-- region lock is held per step, plus the failed tries, which hold nothing. The entry row is
-- locked for update with SKIP LOCKED once its region is got; one another worker took or holds
-- it meanwhile is passed over, and the walk goes on.
-- No index serves this order yet is not wanted: measured on a queue of 10,000 entries across
-- 1,000 regions, walking the queue in order takes about 8ms of a ~17ms step, and neither a plain
-- (hod, ord, cell9) index (which cannot serve NULLS FIRST order, so the planner kept the
-- sequential scan and the sort) nor an index on coalesce(ord, -infinity) with the order
-- rewritten to match changed the plan or the time.
DROP FUNCTION IF EXISTS km_h3_todo_claim(boolean);
CREATE OR REPLACE FUNCTION km_h3_todo_claim(p_retry boolean)
RETURNS TABLE(hod smallint, cell9 bigint, w bigint) LANGUAGE plpgsql AS $cl$
DECLARE r record; v_locked boolean;
BEGIN
  FOR r IN
    SELECT t.hod, t.cell9, t.w FROM km_h3_todo t
     WHERE (t.tries > 0) = p_retry
     ORDER BY (CASE WHEN p_retry THEN t.tries END), t.hod, t.ord NULLS FIRST, t.cell9
  LOOP
    IF NOT km_h3_region_take(r.cell9) THEN
      CONTINUE;
    END IF;
    SELECT true INTO v_locked FROM km_h3_todo t
     WHERE t.hod = r.hod AND t.cell9 = r.cell9
     FOR UPDATE SKIP LOCKED;
    IF v_locked IS NOT NULL THEN
      RETURN QUERY SELECT r.hod, r.cell9, r.w;
      EXIT;  -- the walk stops here: one region per call, however long the queue is
    END IF;
  END LOOP;
END $cl$;

-- km_h3_todo_step(n, mode): claim the queued entries of one region (a res-6 cell, about
-- 36 km2; up to n) for one hour of the day or all (FOR UPDATE SKIP LOCKED: workers and
-- instances never take the same entry), remake them, and take them off the queue, in one
-- transaction. A whole region at once: the remake reads every bead within 2.1 km of its
-- cells, so small scattered batches would read the same beads again and again. With
-- nothing to claim and the queue empty, what it was waiting for is finished: the hour rows of
-- devices that left the statistics (km_h3_drop took their cursor) go, and the queue's episode
-- is over. Returns the entries remade and their weight (0: nothing to claim).
-- The claim takes the region's lock before it takes an entry, so two workers never take part
-- of one region and re-read its surroundings twice, trying the guards in claim order and
-- taking at most one region per step (km_h3_todo_claim). The order over the
-- queue is the hour of the day, then the remake's own order: entries with no number (queued
-- outside a remake) come first, in cell order as always, and a remake's regions follow in the
-- order they drew. Its batch is unchanged: the rest of the first entry's res-6 region, which
-- is the one this transaction holds.
DROP FUNCTION IF EXISTS km_h3_todo_step(int, text);
CREATE OR REPLACE FUNCTION km_h3_todo_step(p_n int, p_mode text DEFAULT 'light',
                                           OUT remade bigint, OUT weight bigint)
LANGUAGE plpgsql AS $ts$
DECLARE v_hods smallint[]; v_cells bigint[]; h int; v_hod smallint; v_c bigint; v_w bigint;
        v_p h3index; v_retry boolean := false; v_err text; gone record;
BEGIN
  remade := 0; weight := 0;
  -- the first entry not yet failed whose region no other worker holds; failed ones only when
  -- nothing else is left, one at a time. A remake's entries (ord set) come after the ones with
  -- no number: they are worked in the order the remake drew its regions in (km_h3_region_ord).
  SELECT c.hod, c.cell9, c.w INTO v_hod, v_c, v_w FROM km_h3_todo_claim(false) c;
  IF v_hod IS NULL THEN
    SELECT c.hod, c.cell9, c.w INTO v_hod, v_c, v_w FROM km_h3_todo_claim(true) c;
    v_retry := v_hod IS NOT NULL;
  END IF;
  IF v_hod IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM km_h3_todo) THEN
      -- every idle step comes by here, so it asks per device, not per hour row: the devices
      -- holding hour rows are read off the primary key, one probe each.
      FOR gone IN
        WITH RECURSIVE dev(server_id, deviceid) AS (
          (SELECT k.server_id, k.deviceid FROM km_device_hour_cells k
            ORDER BY k.server_id, k.deviceid LIMIT 1)
          UNION ALL
          SELECT n.server_id, n.deviceid FROM dev CROSS JOIN LATERAL (
            SELECT k.server_id, k.deviceid FROM km_device_hour_cells k
             WHERE (k.server_id, k.deviceid) > (dev.server_id, dev.deviceid)
             ORDER BY k.server_id, k.deviceid LIMIT 1) n)
        SELECT dev.server_id, dev.deviceid FROM dev
         WHERE NOT EXISTS (SELECT 1 FROM km_devices d WHERE d.server_id = dev.server_id
                              AND d.device_id = dev.deviceid AND d.h3_enabled AND NOT d.disabled)
           AND NOT EXISTS (SELECT 1 FROM system_cursors c WHERE c.worker_name = 'h3'
                              AND c.server_id = dev.server_id AND c.device_id = dev.deviceid)
      LOOP
        -- the conditions again: the device may have come back since the list was read
        DELETE FROM km_device_hour_cells hc
         WHERE hc.server_id = gone.server_id AND hc.deviceid = gone.deviceid
           AND NOT EXISTS (SELECT 1 FROM km_devices d WHERE d.server_id = hc.server_id
                              AND d.device_id = hc.deviceid AND d.h3_enabled AND NOT d.disabled)
           AND NOT EXISTS (SELECT 1 FROM system_cursors c WHERE c.worker_name = 'h3'
                              AND c.server_id = hc.server_id AND c.device_id = hc.deviceid);
      END LOOP;
      UPDATE km_h3_todo_episode SET w_total = 0, since = now() WHERE w_total > 0;
    END IF;
    RETURN;
  END IF;
  v_hods := ARRAY[v_hod]; v_cells := ARRAY[v_c]; weight := v_w;
  BEGIN
    IF NOT v_retry THEN
      -- the rest of its res-6 region: the res-9 cells under a res-6 cell are one range of ids
      -- (H3 orders children by their digits), so the entries are read off the primary key.
      -- Its region is the one this transaction already holds. Both kinds of that region go
      -- together: the batch is one region, and what a remake drew an order for is only which
      -- region comes next.
      v_p := h3_cell_to_parent(v_c::h3index, 6);
      WITH c AS (SELECT t.hod, t.cell9, t.w FROM km_h3_todo t
                  WHERE t.hod = v_hod AND t.tries = 0
                    AND t.cell9 BETWEEN (SELECT min(x::bigint) FROM h3_cell_to_children(v_p, 9) x)
                                    AND (SELECT max(x::bigint) FROM h3_cell_to_children(v_p, 9) x)
                    AND h3_cell_to_parent(t.cell9::h3index, 6) = v_p
                  ORDER BY t.cell9 LIMIT p_n FOR UPDATE OF t SKIP LOCKED)
      SELECT array_agg(hod), array_agg(cell9), coalesce(sum(w), 0)::bigint
        INTO v_hods, v_cells, weight FROM c;
      IF v_cells IS NULL OR NOT v_c = ANY(v_cells) THEN
        v_hods := v_hods || v_hod; v_cells := v_cells || v_c; weight := weight + v_w;
      END IF;
    END IF;
    FOR h IN SELECT DISTINCT x FROM unnest(v_hods) x ORDER BY 1 LOOP
      PERFORM km_h3_remake(ARRAY(SELECT c FROM unnest(v_hods, v_cells) u(o, c) WHERE o = h),
                           CASE WHEN h = -1 THEN NULL ELSE h END, p_mode);
    END LOOP;
    DELETE FROM km_h3_todo t USING unnest(v_hods, v_cells) u(o, c) WHERE t.hod = u.o AND t.cell9 = u.c;
    remade := cardinality(v_cells);
    RETURN;
  EXCEPTION WHEN OTHERS THEN
    -- the batch is rolled back to here; its entries count a failure, and an entry that
    -- failed three times alone goes aside with its error
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    remade := 0; weight := 0;
    UPDATE km_h3_todo t SET tries = tries + 1
      FROM unnest(v_hods, v_cells) u(o, c) WHERE t.hod = u.o AND t.cell9 = u.c;
    IF v_retry THEN
      WITH gone AS (DELETE FROM km_h3_todo WHERE hod = v_hod AND cell9 = v_c AND tries >= 3
                    RETURNING hod, cell9)
      INSERT INTO km_h3_todo_failed (cell9, hod, error) SELECT cell9, hod, v_err FROM gone
      ON CONFLICT (hod, cell9) DO UPDATE SET error = EXCLUDED.error, failed_at = now();
    END IF;
    RAISE WARNING 'cell queue: % entries failed (%): %', cardinality(v_cells),
      CASE WHEN v_retry THEN 'alone' ELSE 'batch' END, v_err;
    RETURN;
  END;
END $ts$;

-- km_h3_drop(server, device): a device that left the statistics. Its cells (from its hour
-- rows, with their neighbours) go to the queue and its cursor goes; the remake reads only
-- devices still in the statistics, so its contribution drops out cell by cell while the rest
-- keeps serving. Its hour rows stay until the queue is empty: they are what the queue is made
-- from again should it be lost (km_h3_todo_refill). Returns the cells queued.
DROP FUNCTION IF EXISTS km_h3_drop(text, bigint);
CREATE OR REPLACE FUNCTION km_h3_drop(p_server text, p_device bigint)
RETURNS bigint LANGUAGE plpgsql AS $dr$
DECLARE v_cnt bigint; v_w bigint;
BEGIN
  DELETE FROM system_cursors WHERE worker_name = 'h3' AND server_id = p_server AND device_id = p_device;
  -- its passes are rows of its own: nothing to remake
  DELETE FROM km_h3_jumps WHERE server_id = p_server AND device_id = p_device;
  WITH ins AS (
    INSERT INTO km_h3_todo (cell9, hod, w)
    SELECT DISTINCT k::bigint, -1::smallint, km_h3_cell_weight(k::bigint, -1)
      FROM km_device_hour_cells, unnest(cells) c, h3_grid_disk(c::h3index, 1) k
     WHERE server_id = p_server AND deviceid = p_device
    ON CONFLICT DO NOTHING
    RETURNING w)
  SELECT count(*), coalesce(sum(w), 0)::bigint INTO v_cnt, v_w FROM ins;
  PERFORM km_h3_episode_add(v_w);
  RETURN v_cnt;
END $dr$;

-- km_h3_rolling_start(): the rules changed; the stored rows keep serving and are replaced cell
-- by cell through the queue. Every device in the statistics gets its cursor at its newest
-- bead (the remake covers everything behind it; the ingest continues from there with the new
-- rules), and every cell holding statistics is queued. The devices' hour rows are made again
-- next (km_h3_rolling_device), their cells queued too. One instance runs it, before any
-- instance ingests (the ingestor holds a session lock and marks the rules "preparing").
-- The remake counts as a rebuild, so the cells go in a random region order (km_h3_region_ord)
-- off a seed drawn here and kept with the queue's episode for km_h3_rolling_device to use.
DROP FUNCTION IF EXISTS km_h3_rolling_start();
CREATE OR REPLACE FUNCTION km_h3_rolling_start() RETURNS bigint LANGUAGE plpgsql AS $rs$
DECLARE v_cnt bigint; v_w bigint; v_seed bigint;
BEGIN
  INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id, last_fixtime)
  SELECT 'h3', d.server_id, d.device_id, b.id, b.fixtime
    FROM km_devices d CROSS JOIN LATERAL (
      SELECT id, fixtime FROM km_pruned p WHERE p.server_id = d.server_id AND p.deviceid = d.device_id
       ORDER BY fixtime DESC, id DESC LIMIT 1) b
   WHERE d.h3_enabled AND NOT d.disabled
  ON CONFLICT (worker_name, server_id, device_id)
  DO UPDATE SET last_pos_id = EXCLUDED.last_pos_id, last_fixtime = EXCLUDED.last_fixtime;
  -- the remake's own number: when this set-up started, down to the millisecond, which no two
  -- set-ups share. It stays with the episode through a cut-short set-up resumed later.
  v_seed := trunc(extract(epoch from clock_timestamp()) * 1000)::bigint;
  INSERT INTO km_h3_todo_episode (id, seed) VALUES (1, v_seed)
  ON CONFLICT (id) DO UPDATE SET seed = EXCLUDED.seed;
  WITH ins AS (
    INSERT INTO km_h3_todo (cell9, hod, w, ord)
    SELECT cell9, -1::smallint, w, km_h3_region_ord(v_seed, cell9) FROM km_h3_cells9_weighted()
    ON CONFLICT DO NOTHING
    RETURNING w)
  SELECT count(*), coalesce(sum(w), 0)::bigint INTO v_cnt, v_w FROM ins;
  PERFORM km_h3_episode_add(v_w);
  RETURN v_cnt;
END $rs$;

-- km_h3_rolling_device(server, device): the device's hour rows made again over its whole
-- history up to its cursor, with the current rules, and their cells (with neighbours) queued.
-- Their place in the remake is the number km_h3_rolling_start drew for the remake.
DROP FUNCTION IF EXISTS km_h3_rolling_device(text, bigint);
CREATE OR REPLACE FUNCTION km_h3_rolling_device(p_server text, p_device bigint)
RETURNS bigint LANGUAGE plpgsql AS $rd$
DECLARE v_cnt bigint; v_w bigint; v_seed bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('h3:'||p_server||':'||p_device::text, 0));
  PERFORM km_device_hours_set(p_server, p_device, '-infinity'::timestamp, 'infinity'::timestamp);
  PERFORM km_h3_jumps_set(p_server, p_device, '-infinity'::timestamp, 'infinity'::timestamp);
  v_seed := coalesce((SELECT seed FROM km_h3_todo_episode WHERE id = 1), 0);
  WITH ins AS (
    INSERT INTO km_h3_todo (cell9, hod, w, ord)
    SELECT DISTINCT k::bigint, -1::smallint, km_h3_cell_weight(k::bigint, -1),
           km_h3_region_ord(v_seed, k::bigint)
      FROM km_device_hour_cells, unnest(cells) c, h3_grid_disk(c::h3index, 1) k
     WHERE server_id = p_server AND deviceid = p_device
    ON CONFLICT DO NOTHING
    RETURNING w)
  SELECT count(*), coalesce(sum(w), 0)::bigint INTO v_cnt, v_w FROM ins;
  PERFORM km_h3_episode_add(v_w);
  RETURN v_cnt;
END $rd$;

-- km_h3_todo_refill(all): the queue made again from the data, for when it was lost: the cells
-- of devices that left the statistics (hour rows without a cursor), and with p_all (a rules
-- change under way) every cell holding statistics and every device's cells.
DROP FUNCTION IF EXISTS km_h3_todo_refill(boolean);
CREATE OR REPLACE FUNCTION km_h3_todo_refill(p_all boolean) RETURNS bigint LANGUAGE plpgsql AS $rf$
DECLARE v_cnt bigint; v_w bigint;
BEGIN
  WITH src AS (
    SELECT k::bigint cell9, -1::smallint hod, km_h3_cell_weight(k::bigint, -1) w
      FROM km_device_hour_cells h, unnest(h.cells) c, h3_grid_disk(c::h3index, 1) k
     WHERE p_all OR NOT EXISTS (SELECT 1 FROM system_cursors s WHERE s.worker_name = 'h3'
                                  AND s.server_id = h.server_id AND s.device_id = h.deviceid)
    UNION
    SELECT cell9, -1::smallint, w FROM km_h3_cells9_weighted() WHERE p_all),
  ins AS (
    INSERT INTO km_h3_todo (cell9, hod, w) SELECT cell9, hod, w FROM src
    ON CONFLICT DO NOTHING
    RETURNING w)
  SELECT count(*), coalesce(sum(w), 0)::bigint INTO v_cnt, v_w FROM ins;
  PERFORM km_h3_episode_add(v_w);
  RETURN v_cnt;
END $rf$;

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
