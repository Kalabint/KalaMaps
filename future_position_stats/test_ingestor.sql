-- Unit tests for the v2 line-hex H3 ingestor (km_h3_segments / km_h3_agg_chunk /
-- km_h3_ingest_chunk, and the hour rows it writes through km_device_hours_add).
-- Fully isolated: everything runs inside a transaction that ROLLBACKs, so km_pruned
-- and km_h3_agg are untouched (TRUNCATE is transactional in PostgreSQL).
-- Run:  docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
--         -f - < future_position_stats/test_ingestor.sql
-- Requires the functions from ingestor.sql to be loaded first.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL max_parallel_workers_per_gather = 0;
TRUNCATE km_h3_agg;
TRUNCATE km_h3_stats;
DELETE FROM system_cursors WHERE worker_name = 'h3' AND server_id = '__test__';
DELETE FROM km_device_hour_cells WHERE server_id = '__test__';

-- Synthetic device __test__/999. speed is KNOTS (v_kmh = speed*1.852). Ids ascending.
-- 2026-01-01 is a Thursday (ISODOW 4) -> time_bin = 3*24 + 8 = 80 for the 08:xx fixtures.
--   1-4  accelerating 20->80 km/h, 5 s apart          -> 3 move segments, positive accel
--   4-7  parked at one point, 60 s apart              -> 3 dwell segments (occupancy in place)
--   7-8  launch 0->100 km/h over 5 s                  -> move (near-0 endpoint: accel excluded)
--   8-9  brake 100->10 km/h over 3 s                  -> move, a = -8.33 m/s^2 (inside +/-15 clamp)
--   9-10 one hour later AND ~7 km away (implied>=5, dt>30) -> gap segment: books nothing
-- Occupancy accounted: moving 5+5+5+5+3=23, dwell 60*3=180, gap 0  => sum(t)=203.
INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, skipped_points, d_log2, t_log2) VALUES
 ('__test__', 900000001, 999, '2026-01-01 08:00:00', ST_SetSRID(ST_MakePoint(8.50000,47.4000),4326), 10.80, 0,0,0),
 ('__test__', 900000002, 999, '2026-01-01 08:00:05', ST_SetSRID(ST_MakePoint(8.50060,47.4000),4326), 21.60, 0,0,0),
 ('__test__', 900000003, 999, '2026-01-01 08:00:10', ST_SetSRID(ST_MakePoint(8.50120,47.4000),4326), 32.40, 0,0,0),
 ('__test__', 900000004, 999, '2026-01-01 08:00:15', ST_SetSRID(ST_MakePoint(8.50180,47.4000),4326), 43.20, 0,0,0),
 ('__test__', 900000005, 999, '2026-01-01 08:01:15', ST_SetSRID(ST_MakePoint(8.50180,47.4000),4326),  0.50, 0,0,0),
 ('__test__', 900000006, 999, '2026-01-01 08:02:15', ST_SetSRID(ST_MakePoint(8.50180,47.4000),4326),  0.50, 0,0,0),
 ('__test__', 900000007, 999, '2026-01-01 08:03:15', ST_SetSRID(ST_MakePoint(8.50180,47.4000),4326),  0.50, 0,0,0),
 ('__test__', 900000008, 999, '2026-01-01 08:03:20', ST_SetSRID(ST_MakePoint(8.50240,47.4000),4326), 54.00, 0,0,0),
 ('__test__', 900000009, 999, '2026-01-01 08:03:23', ST_SetSRID(ST_MakePoint(8.50300,47.4000),4326),  5.40, 0,0,0),
 ('__test__', 900000010, 999, '2026-01-01 09:03:23', ST_SetSRID(ST_MakePoint(8.60000,47.4000),4326), 19.44, 0,0,0);

-- ── T1: dimension bins in range; fixtures land on Thursday bins 80/81 ────────
DO $$
DECLARE bad int; wrongday int;
BEGIN
  SELECT count(*) INTO bad FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010)
   WHERE direction_bin NOT BETWEEN 0 AND 11 OR time_bin NOT BETWEEN 0 AND 167;
  ASSERT bad = 0, format('T1 bins out of range: %s rows', bad);
  SELECT count(*) INTO wrongday FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010)
   WHERE time_bin NOT IN (80, 81);   -- Thu 08:xx and 09:xx
  ASSERT wrongday = 0, format('T1 time_bin not on Thursday 08/09h: %s rows', wrongday);
  RAISE NOTICE 'PASS T1: direction_bin 0-11, time_bin 0-167, fixtures on Thu bins 80/81';
END $$;

-- ── T2: acceleration clamped to +/-15 m/s^2; brake seg lands unclamped -8.33 ─
DO $$
DECLARE mx float8; mn float8;
BEGIN
  SELECT max(abs(sum_a_dt / NULLIF(t,0))), min(sum_a_dt / NULLIF(t,0)) INTO mx, mn
    FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010) WHERE sum_a_dt <> 0;
  ASSERT mx IS NULL OR mx <= 15.0001, format('T2 accel exceeds clamp: %s', mx);
  ASSERT mn < -8.0, format('T2 expected the -8.33 brake to survive unclamped, min = %s', mn);
  RAISE NOTICE 'PASS T2: |mean accel| <= 15 (max %s), brake mean %s', round(coalesce(mx,0)::numeric,2), round(mn::numeric,2);
END $$;

-- ── T3: occupancy conserved (moving dt + capped dwell = 203 s; the gap books nothing) ──
DO $$
DECLARE tot float8;
BEGIN
  SELECT sum(t) INTO tot FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010);
  ASSERT abs(tot - 203) < 0.5, format('T3 occupancy = %s, expected 203', tot);
  RAISE NOTICE 'PASS T3: occupancy conserved (%s s)', round(tot::numeric,2);
END $$;

-- ── T3b: a dwell books its own speed (chord/dt), not the speeds it was reached with ──
-- The parked cell holds the 180 s dwell at 0 km/h plus a few seconds of the moves into and
-- out of it; booked at the endpoints' mean the 43 km/h arrival would lift it to ~14 km/h.
DO $$
DECLARE mean float8;
BEGIN
  SELECT sum_speed / t INTO mean FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010)
   ORDER BY t DESC LIMIT 1;
  ASSERT mean < 5, format('T3b parked cell mean speed %s km/h, expected under 5', mean);
  RAISE NOTICE 'PASS T3b: parked cell mean % km/h', round(mean::numeric,2);
END $$;

-- ── T4: hard-brake produces brake_t; both accel signs; a_digest present ──────
DO $$
DECLARE brake float8; pos int; neg int; adig int; p10 float8;
BEGIN
  SELECT coalesce(sum(brake_t),0) INTO brake FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010);
  SELECT count(*) FILTER (WHERE sum_a_dt > 0), count(*) FILTER (WHERE sum_a_dt < 0),
         count(*) FILTER (WHERE a_digest_state IS NOT NULL) INTO pos, neg, adig
    FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010);
  SELECT min((SELECT tdigest_percentile(x,0.05) FROM (VALUES (a_digest_state)) v(x))) INTO p10
    FROM km_h3_agg_chunk('__test__',999,NULL,NULL,'2026-01-01 09:03:23',900000010) WHERE a_digest_state IS NOT NULL;
  ASSERT brake > 2 AND brake < 4, format('T4 brake_t = %s, expected ~3', brake);
  ASSERT pos > 0 AND neg > 0, format('T4 expected both accel signs, got +%s -%s', pos, neg);
  ASSERT adig > 0, 'T4 expected a_digest_state on move groups';
  ASSERT p10 < -2, format('T4 a_digest lower tail should reach the brake, p05 = %s', p10);
  RAISE NOTICE 'PASS T4: brake_t=% s, accel groups +%/-%, a_digest groups=% (p05 %)',
    round(brake::numeric,2), pos, neg, adig, round(p10::numeric,2);
END $$;

-- ── T5: chunk-boundary equivalence (1 chunk == 2 chunks) ────────────────────
DO $$
DECLARE t1 float8; n1 bigint; g1 bigint; d1 float8; t2 float8; n2 bigint; g2 bigint; d2 float8;
BEGIN
  TRUNCATE km_h3_agg; DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  SELECT sum(t),sum(n),count(*),sum(sum_dist) INTO t1,n1,g1,d1 FROM km_h3_agg;
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  TRUNCATE km_h3_agg; DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,5);   -- ids 1-5
  PERFORM km_h3_ingest_chunk('__test__',999,5);   -- ids 6-10, boundary segment 5->6 via lookback
  SELECT sum(t),sum(n),count(*),sum(sum_dist) INTO t2,n2,g2,d2 FROM km_h3_agg;
  ASSERT abs(t1-t2)<0.001 AND n1=n2 AND g1=g2 AND abs(d1-d2)<0.001,
    format('T5 boundary mismatch t %s/%s n %s/%s g %s/%s d %s/%s', t1,t2,n1,n2,g1,g2,d1,d2);
  RAISE NOTICE 'PASS T5: chunk-boundary equivalence (t=% n=% groups=%)', round(t2::numeric,1), n2, g2;
END $$;

-- ── T5b: the hour rows: one chunk == two chunks; fingerprint = the beads taken in ──
DO $$
DECLARE one text; two text; np int; ids bigint;
BEGIN
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  TRUNCATE km_h3_agg; DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  SELECT string_agg(format('%s/%s:%s:%s:%s', day, hod, n_points, sum_ids,
                           (SELECT array_agg(c ORDER BY c) FROM unnest(cells) c)), ' ' ORDER BY day, hod)
    INTO one FROM km_device_hour_cells WHERE server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  TRUNCATE km_h3_agg; DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,5);
  PERFORM km_h3_ingest_chunk('__test__',999,5);
  SELECT string_agg(format('%s/%s:%s:%s:%s', day, hod, n_points, sum_ids,
                           (SELECT array_agg(c ORDER BY c) FROM unnest(cells) c)), ' ' ORDER BY day, hod)
    INTO two FROM km_device_hour_cells WHERE server_id='__test__';
  ASSERT one = two, format('T5b hour rows differ: %s / %s', one, two);
  SELECT sum(n_points), sum(sum_ids) INTO np, ids FROM km_device_hour_cells WHERE server_id='__test__';
  ASSERT np = 10 AND ids = 9000000055, format('T5b fingerprint %s beads, id sum %s', np, ids);
  RAISE NOTICE 'PASS T5b: hour rows chunk-independent, fingerprint 10 beads';
END $$;

-- ── T6: idempotency (re-run at caught-up cursor is a no-op) ──────────────────
DO $$
DECLARE proc bigint; g_before bigint; g_after bigint;
BEGIN
  SELECT count(*) INTO g_before FROM km_h3_agg;
  SELECT groups_upserted INTO proc FROM km_h3_ingest_chunk('__test__',999,1000);
  SELECT count(*) INTO g_after FROM km_h3_agg;
  ASSERT proc = 0, format('T6 expected 0 processed at caught-up cursor, got %s', proc);
  ASSERT g_before = g_after, format('T6 group count changed on no-op: %s -> %s', g_before, g_after);
  RAISE NOTICE 'PASS T6: idempotent (re-run processed 0, groups stable at %)', g_after;
END $$;

-- ── T7: heavy mode — fine head written per device; agg identical to light ────
DO $$
DECLARE ta float8; na bigint; ts float8; ns bigint; srows bigint; lightt float8;
BEGIN
  -- light baseline
  TRUNCATE km_h3_agg; TRUNCATE km_h3_stats;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000,'light');
  SELECT sum(t) INTO lightt FROM km_h3_agg;
  SELECT count(*) INTO srows FROM km_h3_stats;
  ASSERT srows = 0, format('T7 light wrote %s stats rows, expected 0', srows);
  -- heavy run
  TRUNCATE km_h3_agg; TRUNCATE km_h3_stats;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000,'heavy');
  SELECT sum(t), sum(n) INTO ta, na FROM km_h3_agg;
  SELECT sum(t), sum(n) INTO ts, ns FROM km_h3_stats;
  ASSERT abs(ta - lightt) < 0.001, format('T7 heavy agg t %s != light agg t %s', ta, lightt);
  ASSERT abs(ta - ts) < 0.001 AND na = ns, format('T7 agg/stats mismatch t %s/%s n %s/%s', ta, ts, na, ns);
  ASSERT (SELECT count(*) FROM km_h3_stats WHERE server_id='__test__' AND device_id=999
            AND time_bin IN (80,81)) = (SELECT count(*) FROM km_h3_stats),
    'T7 stats rows not keyed to __test__/999 on Thu bins';
  RAISE NOTICE 'PASS T7: heavy writes fine head (t=% n=%), agg == light', round(ts::numeric,1), ns;
END $$;

-- rows of an hour rollup snapshot that differ from the table as it stands, digests by weight
CREATE FUNCTION pg_temp.by_hour_diff(p_snap regclass) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE bad bigint;
BEGIN
  EXECUTE format($q$
    SELECT count(*) FROM %s i FULL JOIN km_h3_agg_by_hour f USING (resolution, hour_of_day, cell)
     WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6
        OR abs(i.sum_speed - f.sum_speed) > 1e-6
        OR (regexp_match(i.t_digest_state::text, 'count (\d+)'))[1]
           IS DISTINCT FROM (regexp_match(f.t_digest_state::text, 'count (\d+)'))[1]
        OR (regexp_match(i.a_digest_state::text, 'count (\d+)'))[1]
           IS DISTINCT FROM (regexp_match(f.a_digest_state::text, 'count (\d+)'))[1]$q$, p_snap)
    INTO bad;
  RETURN bad;
END $$;

-- ── T8: preroll parity — per-tick incremental upserts == full rebuild ────────
-- The one-off "prerolls == agg" check, made repeatable: ingest in
-- two chunks (the second exercises the DO UPDATE merge path), snapshot the
-- incrementally-maintained prerolls, then km_h3_build_prerolls() and diff.
DO $$
DECLARE bad_all int; bad_dir int; n_all int; n_dir int; bad_dig int;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,5);   -- ids 1-5: fresh INSERT path
  PERFORM km_h3_ingest_chunk('__test__',999,5);   -- ids 6-10: ON CONFLICT merge path

  CREATE TEMP TABLE t8_all ON COMMIT DROP AS SELECT * FROM km_h3_agg_all;
  CREATE TEMP TABLE t8_dir ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_dir;
  CREATE TEMP TABLE t8_hour ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_hour;
  ASSERT (SELECT count(DISTINCT resolution) FROM t8_hour) = 3, 'T8 expected 3 hour rollup resolutions';
  SELECT count(*) INTO n_all FROM t8_all;
  SELECT count(*) INTO n_dir FROM t8_dir;
  ASSERT n_all > 0 AND n_dir > 0, 'T8 incremental prerolls are empty';
  ASSERT (SELECT count(DISTINCT resolution) FROM t8_all) = 5, 'T8 expected 5 preroll resolutions';

  PERFORM km_h3_build_prerolls();

  -- additive columns exact-ish (float sum order), m2 pairwise-vs-pooled epsilon
  SELECT count(*) INTO bad_all
  FROM t8_all i FULL OUTER JOIN km_h3_agg_all f USING (resolution, cell)
  WHERE i.n IS NULL OR f.n IS NULL
     OR i.n <> f.n
     OR abs(i.t - f.t) > 1e-6 OR abs(i.sum_speed - f.sum_speed) > 1e-6
     OR abs(i.sum_dist - f.sum_dist) > 1e-6
     OR abs(i.sum_a_dt - f.sum_a_dt) > 1e-6 OR abs(i.sum_a2_dt - f.sum_a2_dt) > 1e-6
     OR abs(i.brake_t - f.brake_t) > 1e-6
     OR abs(i.m2 - f.m2) > 1e-3;
  ASSERT bad_all = 0, format('T8 %s agg_all rows diverge between incremental and rebuild', bad_all);
  ASSERT (SELECT count(*) FROM km_h3_agg_all) = n_all, 'T8 agg_all row count changed on rebuild';

  -- tdigests: percentile interpolation is union-order-sensitive on bimodal
  -- micro-data (medians legitimately drift a few km/h here — verified: weights
  -- identical, medians differ), but total WEIGHT is exact. A broken union
  -- (dropped or double-merged digest) shows up as a weight or NULL mismatch.
  SELECT count(*) INTO bad_dig
  FROM t8_all i JOIN km_h3_agg_all f USING (resolution, cell)
  WHERE (i.t_digest_state IS NULL) <> (f.t_digest_state IS NULL)
     OR (regexp_match(i.t_digest_state::text, 'count (\d+)'))[1]
        IS DISTINCT FROM (regexp_match(f.t_digest_state::text, 'count (\d+)'))[1]
     OR (i.a_digest_state IS NULL) <> (f.a_digest_state IS NULL)
     OR (regexp_match(i.a_digest_state::text, 'count (\d+)'))[1]
        IS DISTINCT FROM (regexp_match(f.a_digest_state::text, 'count (\d+)'))[1];
  ASSERT bad_dig = 0, format('T8 %s rows with digest weight/NULL mismatch', bad_dig);

  SELECT count(*) INTO bad_dir
  FROM t8_dir i FULL OUTER JOIN km_h3_agg_by_dir f USING (resolution, direction_bin, cell)
  WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n
     OR abs(i.t - f.t) > 1e-6 OR abs(i.sum_speed - f.sum_speed) > 1e-6;
  ASSERT bad_dir = 0, format('T8 %s agg_by_dir rows diverge between incremental and rebuild', bad_dir);
  ASSERT pg_temp.by_hour_diff('t8_hour') = 0, 'T8 agg_by_hour diverges between incremental and rebuild';

  RAISE NOTICE 'PASS T8: preroll parity (agg_all % rows, agg_by_dir % rows, digest weights exact)',
    n_all, n_dir;
END $$;

-- ── T9: a bead changed behind the cursor: its hour is found and recomputed, and the result
--        equals a full re-ingest of the changed archive ──
DO $$
DECLARE hrs timestamp[]; bad int; nh int;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  UPDATE km_devices SET h3_enabled = false;
  INSERT INTO km_devices (server_id, device_id, name, h3_enabled) VALUES ('__test__', 999, 'test', true)
    ON CONFLICT (server_id, device_id) DO UPDATE SET h3_enabled = true, disabled = false;
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  DELETE FROM km_pruned WHERE server_id='__test__' AND id = 900000003;           -- a repair took it
  INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, skipped_points, d_log2, t_log2)
    VALUES ('__test__', 900000099, 999, '2026-01-01 08:00:12',                  -- a late bead
            ST_SetSRID(ST_MakePoint(8.50150,47.4001),4326), 38.00, 0,0,0);
  hrs := ARRAY(SELECT hour FROM km_device_hours_changed('__test__', 999, NULL));
  ASSERT hrs = ARRAY['2026-01-01 08:00'::timestamp], format('T9 changed hours %s', hrs);
  PERFORM km_h3_queue_changed('__test__', 999, hrs);
  LOOP EXIT WHEN (SELECT remade FROM km_h3_todo_step(50)) = 0; END LOOP;
  SELECT count(*) INTO nh FROM km_device_hours_changed('__test__', 999, NULL);
  ASSERT nh = 0, format('T9 %s hours still changed after the recompute', nh);
  CREATE TEMP TABLE t9_agg ON COMMIT DROP AS SELECT * FROM km_h3_agg;
  CREATE TEMP TABLE t9_all ON COMMIT DROP AS SELECT * FROM km_h3_agg_all;
  CREATE TEMP TABLE t9_hour ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_hour;
  TRUNCATE km_h3_agg, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  SELECT count(*) INTO bad FROM t9_agg i FULL JOIN km_h3_agg f USING (h3_index, hour_of_day, direction_bin)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6 OR abs(i.sum_speed - f.sum_speed) > 1e-6;
  ASSERT bad = 0, format('T9 %s km_h3_agg rows differ from a full re-ingest', bad);
  SELECT count(*) INTO bad FROM t9_all i FULL JOIN km_h3_agg_all f USING (resolution, cell)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6;
  ASSERT bad = 0, format('T9 %s rollup rows differ from a full re-ingest', bad);
  ASSERT pg_temp.by_hour_diff('t9_hour') = 0, 'T9 hour rollup differs from a full re-ingest';
  RAISE NOTICE 'PASS T9: changed hour found and recomputed, equal to a full re-ingest';
END $$;

-- ── T10: a device leaves the statistics: its cells are queued and remade without it, cell by
--         cell; the result equals the statistics of the remaining device alone ──
DO $$
DECLARE bad int; n int; left_rows int;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  -- device 998: the same drive 20 m north, 2 s later
  INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, skipped_points, d_log2, t_log2)
  SELECT server_id, id + 1000, 998, fixtime + interval '2 s', ST_Translate(geom, 0, 0.00018), speed, 0, 0, 0
    FROM km_pruned WHERE server_id='__test__' AND deviceid=999;
  INSERT INTO km_devices (server_id, device_id, name, h3_enabled) VALUES ('__test__', 998, 'test2', true)
    ON CONFLICT (server_id, device_id) DO UPDATE SET h3_enabled = true, disabled = false;
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  PERFORM km_h3_ingest_chunk('__test__',998,1000);
  UPDATE km_devices SET h3_enabled = false WHERE server_id='__test__' AND device_id=998;
  SELECT km_h3_drop('__test__', 998) INTO n;
  ASSERT n > 0, 'T10 nothing queued for the dropped device';
  LOOP EXIT WHEN (SELECT remade FROM km_h3_todo_step(2)) = 0; END LOOP;   -- small batches: several steps
  SELECT count(*) INTO left_rows FROM km_device_hour_cells WHERE server_id='__test__' AND deviceid=998;
  ASSERT left_rows = 0, format('T10 %s hour rows of the dropped device left', left_rows);
  CREATE TEMP TABLE t10_agg ON COMMIT DROP AS SELECT * FROM km_h3_agg;
  CREATE TEMP TABLE t10_all ON COMMIT DROP AS SELECT * FROM km_h3_agg_all;
  CREATE TEMP TABLE t10_hour ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_hour;
  TRUNCATE km_h3_agg, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  SELECT count(*) INTO bad FROM t10_agg i FULL JOIN km_h3_agg f USING (h3_index, hour_of_day, direction_bin)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6 OR abs(i.sum_speed - f.sum_speed) > 1e-6;
  ASSERT bad = 0, format('T10 %s km_h3_agg rows differ from the remaining device alone', bad);
  SELECT count(*) INTO bad FROM t10_all i FULL JOIN km_h3_agg_all f USING (resolution, cell)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6;
  ASSERT bad = 0, format('T10 %s rollup rows differ from the remaining device alone', bad);
  ASSERT pg_temp.by_hour_diff('t10_hour') = 0, 'T10 hour rollup differs from the remaining device alone';
  RAISE NOTICE 'PASS T10: dropped device remade out cell by cell (% cells), equal to the rest alone', n;
END $$;

-- ── T11: a rules change merged in cell by cell: rows made with other rules (here: every
--         time doubled, and a stray cell) are replaced, ending equal to a fresh ingest ──
DO $$
DECLARE bad int; n int; steps int := 0;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  CREATE TEMP TABLE t11_ref ON COMMIT DROP AS SELECT * FROM km_h3_agg;
  CREATE TEMP TABLE t11_ref_all ON COMMIT DROP AS SELECT * FROM km_h3_agg_all;
  CREATE TEMP TABLE t11_ref_hour ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_hour;
  UPDATE km_h3_agg SET t = t * 2, sum_speed = sum_speed * 2;                 -- "old rules"
  INSERT INTO km_h3_agg (h3_index, hour_of_day, direction_bin, n, t, lowest_fixtime, highest_fixtime)
  SELECT h3_cell_to_center_child(h3_cell_to_parent(h3_index::h3index, 9), 12)::bigint, 3, 0, 1, 30, now(), now()
    FROM km_h3_agg ORDER BY h3_index LIMIT 1
  ON CONFLICT DO NOTHING;                                                     -- a cell the old rules booked
  PERFORM km_h3_build_prerolls();
  UPDATE system_cursors SET last_fixtime = NULL WHERE worker_name='h3' AND server_id='__test__';  -- an old cursor
  SELECT km_h3_rolling_start() INTO n;
  PERFORM km_h3_rolling_device('__test__', 999);
  ASSERT (SELECT last_fixtime FROM system_cursors WHERE worker_name='h3' AND server_id='__test__' AND device_id=999)
         = '2026-01-01 09:03:23', 'T11 cursor not at the newest bead';
  LOOP EXIT WHEN (SELECT remade FROM km_h3_todo_step(1)) = 0; steps := steps + 1; END LOOP;
  SELECT count(*) INTO bad FROM km_h3_agg i FULL JOIN t11_ref f USING (h3_index, hour_of_day, direction_bin)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6 OR abs(i.sum_speed - f.sum_speed) > 1e-6;
  ASSERT bad = 0, format('T11 %s km_h3_agg rows differ from a fresh ingest after the merge', bad);
  SELECT count(*) INTO bad FROM km_h3_agg_all i FULL JOIN t11_ref_all f USING (resolution, cell)
   WHERE i.n IS NULL OR f.n IS NULL OR i.n <> f.n OR abs(i.t - f.t) > 1e-6;
  ASSERT bad = 0, format('T11 %s rollup rows differ from a fresh ingest after the merge', bad);
  ASSERT pg_temp.by_hour_diff('t11_ref_hour') = 0, 'T11 hour rollup differs from a fresh ingest';
  RAISE NOTICE 'PASS T11: rules merged in over % steps, equal to a fresh ingest', steps;
END $$;

-- ── T13: a queue entry whose remake always fails holds nothing up: the others are made, it is
--         retried alone after them and set aside after its third failure ──
DO $$
DECLARE steps int := 0;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo, km_h3_todo_failed;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);
  INSERT INTO km_h3_todo (cell9, hod) VALUES (1, -1);   -- not a cell: it fails every time, first in line
  INSERT INTO km_h3_todo (cell9, hod)
  SELECT DISTINCT h3_cell_to_parent(h3_index::h3index, 9)::bigint, -1 FROM km_h3_agg ON CONFLICT DO NOTHING;
  LOOP
    EXIT WHEN NOT EXISTS (SELECT 1 FROM km_h3_todo) OR steps > 50;
    PERFORM km_h3_todo_step(343);
    steps := steps + 1;
  END LOOP;
  ASSERT NOT EXISTS (SELECT 1 FROM km_h3_todo),
    format('T13 %s entries left after %s steps', (SELECT count(*) FROM km_h3_todo), steps);
  ASSERT (SELECT count(*) FROM km_h3_todo_failed WHERE cell9 = 1 AND hod = -1) = 1,
    'T13 the failing entry was not set aside';
  ASSERT (SELECT count(*) FROM km_h3_todo_failed) = 1, 'T13 a good entry was set aside';
  ASSERT EXISTS (SELECT 1 FROM km_h3_agg), 'T13 the good entries were not made';
  RAISE NOTICE 'PASS T13: the failing entry set aside after % steps, the others made', steps;
END $$;

-- ── T14: a dwell between two points a float step apart (the sphere sees no distance and no
--         bearing) books under bearing 0 (north) instead of failing on a missing bin ──
DO $$
DECLARE r record;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, skipped_points, d_log2, t_log2) VALUES
    ('__test__', 900700001, 997, '2026-01-01 08:30:00', ST_SetSRID(ST_MakePoint(8.50150, 47.40010), 4326), 0, 0, 0, 0),
    ('__test__', 900700002, 997, '2026-01-01 08:30:11',
     ST_SetSRID(ST_MakePoint(8.50150 + 1e-15, 47.40010 + 1e-15), 4326), 0, 0, 0, 0);
  SELECT * INTO r FROM km_h3_ingest_chunk('__test__', 997, 1000);
  ASSERT NOT EXISTS (SELECT 1 FROM km_h3_agg WHERE direction_bin IS NULL), 'T14 a row without a direction bin';
  ASSERT EXISTS (SELECT 1 FROM km_h3_agg WHERE direction_bin = km_dir_bin(h3_index::h3index, 0) AND t = 11),
    'T14 the dwell was not booked under bearing 0';
  RAISE NOTICE 'PASS T14: a dwell without a bearing books under bearing 0';
END $$;

-- ── T15: the direction bins come from each cell's geometry: 12 for a hexagon, 10 for a
--         pentagon, their widths adding up to 360 deg; the bearing to a neighbour falls in that
--         edge's bin (H3's direction digit - 1); a bin crosses cells through its bearing, so
--         across a base-cell boundary the same direction can carry another id ──
DO $$
DECLARE m h3index := '8c1f4d34d2e9bff';   -- base cell 15, next to n
        n h3index := '8c11a69a6d259ff';   -- base cell 8
        pent h3index; k h3index; b smallint; b_to smallint; c_m float8; c_n float8; w_n float8;
BEGIN
  ASSERT (SELECT array_agg(bin ORDER BY bin) FROM km_dir_bins(m))
       = ARRAY[0,1,2,3,4,5,6,7,8,9,10,11]::smallint[], 'T15 a hexagon has bins 0-11';
  ASSERT (SELECT abs(sum(width) - 360) < 1e-9 AND min(width) > 20 AND max(width) < 40
            FROM km_dir_bins(m)), 'T15 the widths of a hexagon';
  SELECT x INTO pent FROM h3_get_pentagons(12) x LIMIT 1;
  ASSERT (SELECT count(*) = 10 AND abs(sum(width) - 360) < 1e-9 FROM km_dir_bins(pent)),
    'T15 a pentagon has 10 bins over 360 deg';
  FOR k IN SELECT x FROM h3_grid_disk(m, 1) x WHERE x <> m LOOP
    b := km_dir_bin(m, degrees(ST_Azimuth(km_geog(h3_cell_to_latlng(m)), km_geog(h3_cell_to_latlng(k)))));
    ASSERT b = ((h3_cells_to_directed_edge(m, k)::bigint >> 56) & 7) - 1,
      format('T15 towards %s: bin %s, not its edge', k, b);
  END LOOP;
  b := ((h3_cells_to_directed_edge(m, n)::bigint >> 56) & 7) - 1;
  SELECT other_bin INTO b_to FROM km_dir_map(m, n) WHERE bin = b;
  SELECT centre INTO c_m FROM km_dir_bins(m) WHERE bin = b;
  SELECT centre, width INTO c_n, w_n FROM km_dir_bins(n) WHERE bin = b_to;
  ASSERT abs((c_m - c_n) - 360 * round((c_m - c_n) / 360)) < w_n / 2,
    'T15 the bin found across the boundary points another way';
  ASSERT b_to <> b, 'T15 the same id across this boundary: H3 frame expected to turn';
  RAISE NOTICE 'PASS T15: bins from the geometry; across a base-cell boundary bin % is bin %', b, b_to;
END $$;

-- ── T16: the first fill of the hour rollup in an existing database, a region at a time, with a
--         chunk taken in between, ends equal to a full build and marks the table ready ──
DO $$
DECLARE steps int := 0;
BEGIN
  TRUNCATE km_h3_agg, km_h3_stats, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, km_h3_todo;
  DELETE FROM system_cursors WHERE worker_name='h3' AND server_id='__test__';
  DELETE FROM km_device_hour_cells WHERE server_id='__test__';
  PERFORM km_h3_ingest_chunk('__test__',999,5);
  TRUNCATE km_h3_agg_by_hour;                                      -- a database without it
  COMMENT ON TABLE km_h3_agg_by_hour IS NULL;
  ASSERT km_h3_by_hour_fill_step(1) = 1, 'T16 a step of one point takes one region';
  ASSERT obj_description('km_h3_agg_by_hour'::regclass, 'pg_class') LIKE 'filling %', 'T16 no place kept';
  PERFORM km_h3_ingest_chunk('__test__',999,1000);                 -- the rest, mid-fill
  LOOP EXIT WHEN km_h3_by_hour_fill_step(1) = 0 OR steps > 50; steps := steps + 1; END LOOP;
  ASSERT obj_description('km_h3_agg_by_hour'::regclass, 'pg_class') = 'ready', 'T16 not marked ready';
  CREATE TEMP TABLE t16_hour ON COMMIT DROP AS SELECT * FROM km_h3_agg_by_hour;
  PERFORM km_h3_build_prerolls();
  ASSERT pg_temp.by_hour_diff('t16_hour') = 0, 'T16 the filled rollup differs from a full build';
  RAISE NOTICE 'PASS T16: hour rollup filled region by region, equal to a full build';
END $$;

ROLLBACK;   -- undo synthetic km_pruned rows, cursor, and km_h3_agg/_stats changes
