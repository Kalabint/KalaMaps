-- Two synthetic devices for tests/ui/smoke.cjs and tests/ui/track_fade_out.cjs on
-- a stack that holds no data. Device 1: one track of 20 000 fixes around a
-- triangle of Dutch railway stations, ending now. Device 2: 6 000 fixes between
-- two of those stations by another way, ending 40 days ago, so a shorter date
-- range or switching the device off takes points off the map. Both live under
-- their own server id, 'smoke', and stay out of the h3 statistics.
--
--   docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
--     < kalaMaps_webservice/tests/ui/smoke_seed.sql
--
-- The pruner picks the tracks up on its next tick (up to a minute). Run the file
-- again to renew them; the DELETEs below are also the way to remove them.

DELETE FROM km_pruned WHERE server_id = 'smoke';
DELETE FROM km_pruner_state WHERE server_id = 'smoke';
DELETE FROM km_loader_state WHERE server_id = 'smoke';
DELETE FROM km_positions WHERE server_id = 'smoke';
DELETE FROM km_devices WHERE server_id = 'smoke';

INSERT INTO km_devices (server_id, device_id, name, unique_id, h3_enabled)
VALUES
	('smoke', 1, 'Smoke test track', 'smoke-0001', false),
	('smoke', 2, 'Smoke test track, older', 'smoke-0002', false);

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

-- Device 2: Utrecht to Amsterdam by way of Hilversum, 40 days ago.
WITH wp (n, lat, lon) AS (
	VALUES (0, 52.0894, 5.1101), (1, 52.2258, 5.1757), (2, 52.3791, 4.9003)
),
s AS (
	SELECT i, i / 3000 AS seg, (i % 3000) / 3000.0 AS f FROM generate_series(0, 5999) AS i
)
INSERT INTO km_positions
	(id, deviceid, fixtime, lon, lat, altitude, speed, course, accuracy, server_id, attributes, is_spike)
SELECT
	s.i + 1,
	2,
	(now() AT TIME ZONE 'utc') - interval '40 days' - (5999 - s.i) * interval '2 seconds',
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

-- The loader's cursor rows: the pruner reads no further than despiked_fixtime.
INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime, despiked_id, earliest_fixtime, backfill_at)
SELECT 'smoke', deviceid, max(fixtime), max(id), min(fixtime), min(fixtime)
FROM km_positions WHERE server_id = 'smoke' GROUP BY deviceid;

UPDATE km_devices d
SET last_fixtime = (
	SELECT max(fixtime) FROM km_positions p WHERE p.server_id = 'smoke' AND p.deviceid = d.device_id
) AT TIME ZONE 'utc'
WHERE server_id = 'smoke';
