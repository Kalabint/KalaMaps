-- VALIDATED line-hex H3 integrator prototype.
-- Densify-candidates (5m) -> ST_Intersection clip per hex -> exact per-cell distance/time.
-- Correct (clip lengths sum to chord, ratio->1.0); ~15.6x slower than grid-path resampler.
-- Full run: many beads -> many cells in 21.6min. This is the reference for the v2 ingestor path.
-- Params: bridge cap 30s + kinematic gate; dwell gate (implied<5km/h); accel clamp +/-4 m/s2, skip near-0.
--
\timing on
SET max_parallel_workers_per_gather=0;
\echo '===== june move-segment count (for throughput) ====='
SELECT count(*) FROM km_pruned WHERE server_id='traccar' AND deviceid=1;
\echo '===== TRUE line-hex integrator (timed) ====='
-- migrations-lint: allow (dev prototype, run by hand; no service or Dockerfile step runs it, so it converts no database)
DROP TABLE IF EXISTS zz_h3_dev1_int_full;
CREATE TABLE zz_h3_dev1_int_full AS
WITH seg AS (
  SELECT fixtime, geom, speed*1.852 v,
         h3_latlng_to_cell(point(ST_X(geom),ST_Y(geom)),12) cell,
         lead(fixtime) OVER w n_ft, lead(geom) OVER w n_geom, lead(speed*1.852) OVER w n_v
  FROM km_pruned WHERE server_id='traccar' AND deviceid=1
  WINDOW w AS (ORDER BY fixtime,id)
),
s2 AS (SELECT *, EXTRACT(EPOCH FROM (n_ft-fixtime)) dt,
              ST_Distance(geom::geography,n_geom::geography) chord,
              ST_MakeLine(geom,n_geom) line FROM seg WHERE n_ft IS NOT NULL),
cls AS (SELECT *, CASE WHEN dt<=0 THEN 'skip'
              WHEN dt<=30 AND chord/nullif(dt,0)*3.6>=5 AND chord/nullif(dt,0)*3.6<=1.3*greatest(v,n_v)+5 THEN 'move'
              WHEN chord/nullif(dt,0)*3.6<5 THEN 'dwell' ELSE 'gap' END klass FROM s2),
move AS (SELECT row_number() OVER () gid, dt, v, n_v, line FROM cls WHERE klass='move'),
cand AS (SELECT DISTINCT gid, dt, v, n_v, line,
                h3_latlng_to_cell(point(ST_X((dp).geom),ST_Y((dp).geom)),12) c
         FROM (SELECT gid,dt,v,n_v,line, ST_DumpPoints(ST_Segmentize(line::geography,5)::geometry) dp FROM move) q),
clip AS (SELECT gid, dt, v, n_v, line, c,
                ST_Intersection(line, ST_SetSRID(h3_cell_to_boundary(c)::geometry,4326)) cg FROM cand),
pc AS (SELECT gid, c AS cell, dt, v, n_v, ST_Length(cg::geography) d_c,
              ST_LineLocatePoint(line, ST_ClosestPoint(line, ST_Centroid(cg))) frac
       FROM clip WHERE ST_Length(cg::geography)>0.01),
move_c AS (SELECT cell, dt*d_c/sum(d_c) OVER (PARTITION BY gid) AS t, d_c AS dist,
                  v+(n_v-v)*frac AS vmid,
                  CASE WHEN least(v,n_v)>=2 THEN greatest(least((n_v-v)*0.27778/dt,4),-4) ELSE NULL END a
           FROM pc),
dwell_c AS (SELECT cell, least(dt,300) t, chord dist, (v+n_v)/2 vmid, NULL::float8 a FROM cls WHERE klass='dwell'),
gap_c   AS (SELECT cell, least(dt,30) t, 0::float8 dist, v vmid, NULL::float8 a FROM cls WHERE klass='gap'),
allc AS (SELECT * FROM move_c UNION ALL SELECT * FROM dwell_c UNION ALL SELECT * FROM gap_c)
SELECT cell, sum(t) occ_s, sum(dist) dist_m,
  sum(dist)/nullif(sum(t),0)*3.6 edie_kmh,
  sum(t*vmid)/nullif(sum(t),0) tmean_kmh,
  sqrt(greatest(sum(t*vmid*vmid)/nullif(sum(t),0)-power(sum(t*vmid)/nullif(sum(t),0),2),0)) sd_kmh,
  sum(t*a) FILTER (WHERE a IS NOT NULL)/nullif(sum(t) FILTER (WHERE a IS NOT NULL),0) mean_a,
  sum(t) FILTER (WHERE a<-2.5) brake_s
FROM allc GROUP BY cell;
\echo '===== output cells ====='
SELECT count(*) FROM zz_h3_dev1_int_full;
