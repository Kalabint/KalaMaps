-- Coarse pre-rolls — the rollups the read path needs so
-- km_h3_agg can serve every zoom (not just street). Pure rollups of km_h3_agg:
--   agg_all   : per (resolution, parent cell), all-time/all-direction  (res 2/4/6/8/10)
--   agg_by_dir: per (resolution=10, direction_bin, parent cell)
-- Additive columns sum; m2 uses the pooled-variance correction (a plain sum is wrong across
-- groups); the speed tdigest unions. m2 is stored but the coarse read path doesn't consume it.
-- One-shot full rebuild (TRUNCATE + INSERT); fast (a GROUP BY over km_h3_agg, no beadwork).
-- signed accel tdigest rolls up too (symmetric hard-accel/hard-brake shares at coarse zoom)
-- Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
-- ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it waits.
DO $$
DECLARE c text[];
BEGIN
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ['km_h3_agg_all', 'a_digest_state', 'tdigest']] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
                      AND attname = c[2] AND NOT attisdropped) THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION km_h3_build_prerolls() RETURNS void LANGUAGE plpgsql AS $$
DECLARE r smallint;
BEGIN
  TRUNCATE km_h3_agg_all;
  FOREACH r IN ARRAY ARRAY[2,4,6,8,10]::smallint[] LOOP
    INSERT INTO km_h3_agg_all
      (resolution, cell, n, t, sum_speed, m2, t_digest_state, a_digest_state,
       sum_dist, sum_a_dt, sum_a2_dt, brake_t)
    SELECT r,
           h3_cell_to_parent(h3_index::h3index, r)::bigint,
           sum(n), sum(t), sum(sum_speed),
           greatest(sum(m2) + sum(sum_speed*sum_speed/nullif(t,0))
                    - power(sum(sum_speed),2)/nullif(sum(t),0), 0),   -- pooled variance sum
           tdigest(t_digest_state), tdigest(a_digest_state),
           sum(sum_dist), sum(sum_a_dt), sum(sum_a2_dt), sum(brake_t)
    FROM km_h3_agg
    GROUP BY h3_cell_to_parent(h3_index::h3index, r);
  END LOOP;

  TRUNCATE km_h3_agg_by_dir;
  -- a bin id is local to its cell: each goes to the parent's bin that holds its centre
  -- (km_dir_parent_bins, ingestor.sql)
  INSERT INTO km_h3_agg_by_dir (resolution, direction_bin, cell, n, t, sum_speed)
  SELECT 10::smallint, m.parent_bin, m.parent, sum(a.n), sum(a.t), sum(a.sum_speed)
  FROM km_h3_agg a
  JOIN km_dir_parent_bins(ARRAY(SELECT DISTINCT h3_index FROM km_h3_agg), 10) m
    ON m.h3_index = a.h3_index AND m.bin = a.direction_bin
  GROUP BY m.parent_bin, m.parent;
END $$;

-- One-shot full build:  SELECT km_h3_build_prerolls();
-- Live ticks keep these tables current incrementally (km_h3_ingest_chunk upserts them);
-- the full build is for cold starts and post-rebuild refresh.
