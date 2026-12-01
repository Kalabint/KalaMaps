-- A synthetic device for tests/ui/smoke.cjs on a stack that holds no data: one
-- track of 20 000 fixes around a triangle of Dutch railway stations, ending now.
-- It lives under its own server id, 'smoke', and stays out of the h3 statistics.
--
--   docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
--     < kalaMaps_webservice/tests/ui/smoke_seed.sql
--
-- The pruner picks the track up on its next tick (up to a minute). Run the file
-- again to renew the track; the DELETEs below are also the way to remove it.

DELETE FROM km_pruned WHERE server_id = 'smoke';
DELETE FROM km_pruner_state WHERE server_id = 'smoke';
DELETE FROM km_loader_state WHERE server_id = 'smoke';
DELETE FROM km_positions WHERE server_id = 'smoke';
DELETE FROM km_devices WHERE server_id = 'smoke';

INSERT INTO km_devices (server_id, device_id, name, unique_id, h3_enabled)
VALUES ('smoke', 1, 'Smoke test track', 'smoke-0001', false);

WITH wp (n, lat, lon) AS (
	VALUES (0, 52.0894, 5.1101), (1, 52.3791, 4.9003), (2, 52.3874, 4.6383), (3, 52.0894, 5.1101)
),
s AS (
	SELECT i, i / 6667 AS seg, (i % 6667) / 6667.0 AS f FROM generate_series(0, 19999) AS i
)
INSERT INTO km_positions
	(id, deviceid, fixtime, lon, lat, altitude, speed, course, accuracy, server_id, attributes, is_spike)
SELECT
	s.i + 1,
	1,
	(now() AT TIME ZONE 'utc') - (19999 - s.i) * interval '2 seconds',
	a.lon + (b.lon - a.lon) * s.f + 0.0003 * sin(s.i / 40.0),
	a.lat + (b.lat - a.lat) * s.f + 0.0003 * cos(s.i / 55.0),
	0,
	35 + 10 * sin(s.i / 300.0),
	(degrees(atan2(b.lon - a.lon, b.lat - a.lat))::numeric + 360) % 360,
	5,
	'smoke',
	'{}',
	false
FROM s
JOIN wp a ON a.n = s.seg
JOIN wp b ON b.n = s.seg + 1;

-- The loader's cursor row: the pruner reads no further than despiked_fixtime.
INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime, despiked_id, earliest_fixtime, backfill_at)
SELECT 'smoke', 1, max(fixtime), max(id), min(fixtime), min(fixtime) FROM km_positions WHERE server_id = 'smoke';

UPDATE km_devices
SET last_fixtime = (SELECT max(fixtime) FROM km_positions WHERE server_id = 'smoke') AT TIME ZONE 'utc'
WHERE server_id = 'smoke';
