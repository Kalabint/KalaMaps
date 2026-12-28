/**
 * Pulse — the per-device activity summary behind /statistics (the statistics
 * hub). Reads km_pruned directly, one bounded window per request.
 *
 * WHY km_pruned AND NOT A DAY ROLLUP. A day rollup would have to be a
 * maintained pipeline table, and no service writes one; km_pruned runs to the
 * live edge. Nothing may depend on an ad-hoc analysis table; the aggregate is
 * computed here.
 *
 * DECIMATION. km_pruned is a decimated pyramid: derive nothing from one TIER's
 * surviving points, which is the LOD-dependent error queryWindowDistanceKm
 * documents (10 km vs 1410 km for the same month at two tiers). Instead:
 *
 *   DISTANCE  the chord sum over EVERY row, i.e. all tiers: the pruner's
 *             full-detail track, the same figure queryWindowDistanceKm and
 *             queryTripStats report. Not Traccar's `totalDistance` (see
 *             queryWindowDistanceKm for why).
 *   MOVING   summed over fix gaps, so it too is decimation-independent: fewer
 *             surviving points splits one long gap into several short ones
 *             whose Δt still sums to the same total.
 *
 * THE TWO ARTEFACTS THAT DECIMATION DOES INTRODUCE, both handled here:
 *   1. DWELL BEADS. A stopped device emits an unconditional keepalive bead per
 *      t_log2 cadence (docs/design/contracts.md, the two-state machine),
 *      so a day of parking yields ~1 row per cadence interval rather than
 *      thousands. A naive 15-minute gap rule over beads counts EACH BEAD AS A
 *      TRIP: a car's day showed 24 runs of which 17 were single beads at
 *      0 km. A trip here must GO somewhere (see MIN_TRIP_EXTENT_M) or it is
 *      not a trip. Note this is the opposite of a "data looks thin" problem — thin
 *      pruned rows over a stationary device are the pruner working correctly.
 *   2. CADENCE GAPS. Decimation can stretch a real inter-fix gap past the trip
 *      threshold, splitting one trip in two. Measured over 4 days: 15 min
 *      yields 14 runs on a phone and 42 on a car, against 12 and 35 at
 *      30 min. The gap rule is therefore TRIP_GAP_S = 15 min, the value
 *      pointRoute.ts and the /extent walk already use, and the residual
 *      split-one-trip effect is accepted rather than tuned away — a longer rule
 *      would merge genuine short stops into one trip, which is the worse error
 *      for a page whose job is to say how many times you went somewhere.
 *      A tracker with ignition also ends a trip where the car was switched off
 *      (TRIP_CTE, docs/design/drives.md).
 *
 * COST. One window query over km_pruned's (server_id, deviceid, fixtime) index:
 * 7 days across several devices measured 336-384 ms (PULSE_DAYS_SQL). The page ships a
 * 7-day window rather than 30; a longer horizon needs a maintained
 * day rollup, which is a pipeline change, not a query change. Day buckets are
 * computed in the CALLER's timezone, so the DB's own zone is irrelevant.
 *
 * The all-devices list reads PULSE_FLEET_SQL, without trips and moving time: 189
 * devices, 633k rows in 7 days measured 3.4-4.1 s through PULSE_DAYS_SQL, 1.24-1.39 s
 * without those two and 0.47-0.61 s split over 4 connections.
 */

import { kmQueryLong } from './kalamapsDb';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { nextLocalDay, shiftDay } from '$lib/utils/pulseWindow';
import { SPEED_BANDS } from '$lib/utils/speedBands';
import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';

/**
 * Postgres JIT costs these queries a fixed 0.5-0.85 s of compile time and only
 * pays off on very large plans. Fleet-list days query (PULSE_DAYS_SQL, all
 * devices), JIT on vs off:
 *   7 d,  88k rows, plan cost 1.84M: 1.48 s vs 0.53 s
 *   31 d (API cap), 421k rows, cost 9.5M: 4.5 s vs 3.1 s
 *   90 d, 1.2M rows, cost 29.9M: no difference within noise
 * JIT stays off below the 90 d plan's cost; above it (a much bigger fleet) it
 * was not measured to lose, so Postgres may use it.
 */
export const PULSE_JIT_ABOVE_COST = 30_000_000;

/** A gap this long ends a trip. Matches pointRoute.ts's TRIP_GAP_S. */
export const TRIP_GAP_S = 15 * 60;

/**
 * A tracker that reports its ignition says where a drive ends, gap or no gap:
 * switched off at least RESTART_S before it is on again. Shorter off stretches
 * are a restart, a stall or an ignition line flickering while driving (at 45 s,
 * 13 more drives of 1,205 came out in two).
 */
const RESTART_S = 60;

/**
 * The pruner keeps few rows of a stand, often none with the ignition off. Then a
 * silence of STAND_S between two of its rows at most STAND_M apart is the stop.
 */
const STAND_S = 420;
const STAND_M = 20;

/** Speed at/above which a fix counts as moving. Matches queryTripStats. */
export const MOVING_KMH = 3;

/**
 * Only a fix this accurate (metres) or better can set a trip's max speed. A
 * phone waking from a stop reports its first fixes at 30-45 m with single speed
 * spikes past 20 km/h. Trackers that report accuracy 0 or none always pass.
 */
export const SPEED_ACC_M = 20;

export interface PulseDay {
	/** Local calendar day (YYYY-MM-DD) in the caller's timezone. */
	day: string;
	/** Track distance, metres: the chord sum of the day's segments. */
	distanceM: number;
	/** Seconds above MOVING_KMH, summed over gaps shorter than TRIP_GAP_S. */
	movingS: number;
	/** Movement-gated trips (see MIN_TRIP_EXTENT_M). Excludes dwell beads. */
	trips: number;
	/** Pruned rows behind the day — the honesty figure behind a thin day. */
	rows: number;
}

export interface PulseTrip {
	/** Local day (YYYY-MM-DD) the trip started on. */
	day: string;
	/** Start instant, epoch ms. */
	startedAt: number;
	/** Last fix of the run, epoch ms. */
	endedAt: number;
	/** Wall-clock span, seconds. */
	durationS: number;
	distanceM: number;
	maxKmh: number;
	/** Where it starts and ends (its first and last fix that is not a dwell bead). */
	startLat: number;
	startLon: number;
	endLat: number;
	endLon: number;
}

/**
 * The `base`+`seq` prefix shared by both queries. `seq` adds the previous row's
 * fixtime/position/day per device — all three are needed for a segment to be
 * attributed to the day it actually happened on rather than the day the row
 * lands in. Kept in one string so the two queries cannot drift apart.
 */
export const SEQ_CTE = `
	WITH base AS (
		SELECT server_id, deviceid, fixtime, geom,
		       ((fixtime AT TIME ZONE 'UTC') AT TIME ZONE $1)::date AS day,
		       COALESCE(speed, 0)::float * 1.852 AS kmh,
		       accuracy, t_log2,
		       -- Ignition as the tracker says it, null when it does not. Cut out of
		       -- the text: every row of the window passes here, so none is parsed.
		       CASE btrim(split_part(split_part(attributes, '"ignition":', 2), ',', 1), ' }')
		         WHEN 'true' THEN true WHEN 'false' THEN false
		       END AS ign
		FROM km_pruned
		WHERE server_id = $2
		  AND deviceid = ANY($3::bigint[])
		  AND fixtime >= $4::timestamptz
		  AND fixtime < $5::timestamptz
		  -- (0,0) is a null-island placeholder, never a real fix; a segment to
		  -- it would add thousands of km.
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
	), seq AS (
		SELECT b.*,
		       lag(fixtime) OVER w AS prev_ft,
		       lag(geom)     OVER w AS prev_geom,
		       lag(day)      OVER w AS prev_day,
		       -- A row whose preceding gap exceeds the threshold STARTS a run.
		       CASE WHEN fixtime - lag(fixtime) OVER w > make_interval(secs => $6)
		            THEN 1 ELSE 0 END AS is_start
		FROM base b
		-- Partitioned by the COMPOSITE key, not the bare number: two servers may
		-- each carry a device 1, and a lag computed across that boundary would
		-- pair one server's last fix with the other's first: a segment
		-- spanning two vehicles.
		WINDOW w AS (PARTITION BY server_id, deviceid ORDER BY fixtime)
	)`;

/**
 * SEQ_CTE's rows numbered into runs (trip_no): a silence of TRIP_GAP_S starts
 * one, and for a tracker with ignition so does a stop (RESTART_S, STAND_S).
 * \`aside\` marks the rows of a stand, which are no drive's start or end: dwell
 * beads and rows with the ignition off.
 */
const TRIP_CTE = `
	, switched AS (
		-- The last row with the ignition on before this one, and the latest with it
		-- off that lies RESTART_S back: the second after the first is a stop. One
		-- order for every window, so seq's sort serves them all.
		SELECT s.*,
		       max(fixtime) FILTER (WHERE ign) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS on_ft,
		       max(fixtime) FILTER (WHERE NOT ign) OVER (w RANGE BETWEEN UNBOUNDED PRECEDING
		                                 AND make_interval(secs => ${RESTART_S}) PRECEDING) AS off_ft
		FROM seq s
		WINDOW w AS (PARTITION BY server_id, deviceid ORDER BY fixtime)
	), tripped AS (
		SELECT c.*, t_log2 IS NOT NULL OR ign IS FALSE AS aside,
		       sum(CASE WHEN is_start = 1
		                  OR (ign AND off_ft > COALESCE(on_ft, '-infinity'))
		                  OR (ign IS NOT NULL
		                      AND fixtime - prev_ft >= make_interval(secs => ${STAND_S})
		                      AND ST_DistanceSphere(geom, prev_geom) <= ${STAND_M})
		                THEN 1 ELSE 0 END)
		         OVER (PARTITION BY server_id, deviceid ORDER BY fixtime) AS trip_no
		FROM switched c
	)`;

/**
 * The two statement bodies, exported so a test can assert the shared CTE and
 * each query's own tail agree on PARAMETER NUMBERING.
 *
 * This is a real hazard, not a hypothetical one. Both statements embed the same
 * SEQ_CTE and therefore share $1-$6, but Postgres binds and type-checks the
 * parameter list across the WHOLE statement. A gap in the numbering fails at
 * RUNTIME with "could not determine data type of parameter $n" — a 500 on the
 * page, and only for whichever query has the gap. Both tails below therefore
 * take their first own parameter as $7.
 */
export const PULSE_DAYS_SQL = `
	${SEQ_CTE}
	-- Runs as in PULSE_TRIPS_SQL: the day rollup counts trips, and the movement
	-- gate needs the whole run.
	${TRIP_CTE}
	, anchored AS (
		-- Where the trip starts: its first fix that is not of a stand.
		SELECT t.*, first_value(geom) OVER (PARTITION BY server_id, deviceid, trip_no
		                                    ORDER BY aside, fixtime) AS g0
		FROM tripped t
	), trip_agg AS (
		SELECT server_id, deviceid, trip_no,
		       -- The day the trip STARTED, in the caller's zone — a trip counts
		       -- against the day it began, matching queryPulseTrips's own
		       -- per-day scope (today's trips = trips STARTING today).
		       -- Picked as PULSE_TRIPS_SQL's started_at.
		       COALESCE(min(day) FILTER (WHERE NOT aside),
		                min(day) FILTER (WHERE t_log2 IS NULL), min(day)) AS trip_day,
		       max(ST_DistanceSphere(g0, geom)) FILTER (WHERE t_log2 IS NULL) AS extent_m
		FROM anchored
		GROUP BY server_id, deviceid, trip_no
	), trip_counts AS (
		SELECT server_id, deviceid, trip_day AS day, count(*)::int AS trips
		FROM trip_agg
		-- Same gate as PULSE_TRIPS_SQL (MIN_TRIP_EXTENT_M).
		WHERE extent_m >= $8
		GROUP BY server_id, deviceid, trip_day
	)
	SELECT s.server_id,
	       s.deviceid,
	       -- to_char, not a raw date: node-postgres hands back a JS Date in the
	       -- SESSION zone, which would silently re-shift the bucket.
	       to_char(COALESCE(s.prev_day, s.day), 'YYYY-MM-DD') AS day,
	       sum(ST_DistanceSphere(s.geom, s.prev_geom))::float8 AS distance_m,
	       -- float8, NOT int: 13% of fixtimes carry sub-second precision, so this
	       -- sum lands on a fraction and an int cast would truncate it (and
	       -- round every value down). Rounded to whole seconds in JS.
	       (sum(EXTRACT(EPOCH FROM (s.fixtime - s.prev_ft)))
	         FILTER (WHERE s.prev_ft IS NOT NULL
	                   AND s.fixtime - s.prev_ft < make_interval(secs => $6)
	                   AND s.kmh >= $7))::float8 AS moving_s,
	       count(*)::int AS rows,
	       (extract(epoch FROM max(s.fixtime)) * 1000)::float8 AS last_fix_ms,
	       -- Trip count for this exact (server, device, day) if any trip started
	       -- on it, else 0 — a day with rows but no qualifying trip (only dwell
	       -- beads) must read 0, not be absent from the join.
	       coalesce(max(tc.trips), 0) AS trips
	FROM seq s
	LEFT JOIN trip_counts tc
	  ON tc.server_id = s.server_id AND tc.deviceid = s.deviceid
	 AND tc.day = COALESCE(s.prev_day, s.day)
	-- GROUP BY carries server_id: a device_id is unique only within a server,
	-- so grouping on the number alone would merge two servers' device 1 into
	-- one row. Selecting it also lets the caller re-key on the composite
	-- identity instead of guessing which rows belong to which device.
	GROUP BY s.server_id, s.deviceid, COALESCE(s.prev_day, s.day)
	ORDER BY s.server_id, s.deviceid, COALESCE(s.prev_day, s.day)`;

export const PULSE_TRIPS_SQL = `
	${SEQ_CTE}
	${TRIP_CTE}
	, anchored AS (
		-- g0/g1: the first and last fix that is not of a stand, the trip's start
		-- and end points (a run's own first/last row may be of the stop).
		SELECT t.*, first_value(geom) OVER (PARTITION BY server_id, deviceid, trip_no
		                                    ORDER BY aside, fixtime) AS g0,
		       first_value(geom) OVER (PARTITION BY server_id, deviceid, trip_no
		                               ORDER BY aside, fixtime DESC) AS g1
		FROM tripped t
	), agg AS (
		SELECT trip_no,
		       min(ST_X(g0)) AS start_lon, min(ST_Y(g0)) AS start_lat,
		       min(ST_X(g1)) AS end_lon, min(ST_Y(g1)) AS end_lat,
		       -- Without the stand's rows at either end (aside): a run opens on the
		       -- bead of the stop before it whenever the silence after that bead is
		       -- shorter than the trip gap. Not by reported speed: phones walk
		       -- with speed 0 or none, which shrank real walks to 0 min.
		       COALESCE(min(fixtime) FILTER (WHERE NOT aside), min(fixtime)) AS started_at,
		       COALESCE(max(fixtime) FILTER (WHERE NOT aside), max(fixtime)) AS ended_at,
		       -- Not the chord of the row a silence opened the run with: it reaches
		       -- back to the previous run's last fix.
		       sum(ST_DistanceSphere(geom, prev_geom)) FILTER (WHERE is_start = 0) AS m,
		       max(kmh) FILTER (WHERE accuracy IS NULL OR accuracy <= $8) AS max_kmh,
		       max(ST_DistanceSphere(g0, geom)) FILTER (WHERE t_log2 IS NULL) AS extent_m
		FROM anchored
		GROUP BY trip_no
	)
	SELECT to_char(((started_at AT TIME ZONE 'UTC') AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS day,
	       (extract(epoch FROM started_at) * 1000)::float8 AS started_at,
	       (extract(epoch FROM ended_at) * 1000)::float8 AS ended_at,
	       GREATEST(EXTRACT(EPOCH FROM (ended_at - started_at)), 0)::float8 AS duration_s,
	       GREATEST(m, 0)::float8 AS distance_m,
	       COALESCE(max_kmh, 0)::float8 AS max_kmh,
	       start_lon::float8, start_lat::float8, end_lon::float8, end_lat::float8
	FROM agg
	-- A trip goes somewhere (MIN_TRIP_EXTENT_M); a bead or a drifting phone does not.
	WHERE extent_m >= $7
	ORDER BY started_at`;

/** Track distance per $7-second bucket, keyed by the bucket of the segment's first fix. */
export const PULSE_SERIES_SQL = `
	${SEQ_CTE}
	SELECT (floor(extract(epoch FROM prev_ft) / $7) * $7 * 1000)::float8 AS t,
	       sum(ST_DistanceSphere(geom, prev_geom))::float8 AS m
	FROM seq
	WHERE prev_geom IS NOT NULL
	GROUP BY 1
	ORDER BY 1`;

/**
 * The all-devices list's read: PULSE_DAYS_SQL's day, distance_m, rows and
 * last_fix_ms, figure for figure. Its own statement rather than SEQ_CTE, which
 * computes day, speed, accuracy and tier for every row; here the zone conversion
 * runs once per row, after the lag, and nothing sorts for trips.
 */
export const PULSE_FLEET_SQL = `
	SELECT server_id,
	       deviceid,
	       -- The day of the segment's EARLIER fix, as in queryPulseDays.
	       to_char(((COALESCE(prev_ft, fixtime) AT TIME ZONE 'UTC') AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS day,
	       sum(ST_DistanceSphere(geom, prev_geom))::float8 AS distance_m,
	       count(*)::int AS rows,
	       (extract(epoch FROM max(fixtime)) * 1000)::float8 AS last_fix_ms
	FROM (
		SELECT server_id, deviceid, fixtime, geom,
		       lag(fixtime) OVER w AS prev_ft,
		       lag(geom)    OVER w AS prev_geom
		FROM km_pruned
		WHERE server_id = $2
		  AND deviceid = ANY($3::bigint[])
		  AND fixtime >= $4::timestamptz
		  AND fixtime < $5::timestamptz
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		WINDOW w AS (PARTITION BY server_id, deviceid ORDER BY fixtime)
	) s
	GROUP BY 1, 2, 3
	ORDER BY 1, 2, 3`;

/** Statements the all-devices read runs at once, at most; the pool holds 30 connections. */
export const FLEET_PARTS = 4;
/** Devices per statement below which splitting is not worth a connection. */
export const FLEET_MIN_PER_PART = 25;

/** The ids dealt round robin into the statements of one all-devices read. */
export function splitFleet(ids: number[]): number[][] {
	if (ids.length === 0) return [];
	const n = Math.max(1, Math.min(FLEET_PARTS, Math.floor(ids.length / FLEET_MIN_PER_PART)));
	return Array.from({ length: n }, (_, k) => ids.filter((_id, i) => i % n === k));
}

/** One device's day in the all-devices list. */
export interface PulseFleetDay {
	/** The composite identity, as stored. */
	serverId: string;
	deviceId: number;
	day: string;
	distanceM: number;
	rows: number;
	lastFixMs: number | null;
}

/**
 * Per-device, per-day figures for every listed device. Devices are independent,
 * so the parallel statements' rows are just joined.
 */
export async function queryPulseFleet(
	timeZone: string,
	serverId: string,
	deviceIds: number[],
	from: Date,
	to: Date
): Promise<PulseFleetDay[]> {
	const results = await Promise.all(
		splitFleet(deviceIds).map((ids) =>
			kmQueryLong<{
				server_id: string;
				deviceid: string;
				day: string;
				distance_m: number | null;
				rows: number;
				last_fix_ms: number | null;
			}>(PULSE_FLEET_SQL, [timeZone, serverId, ids, from.toISOString(), to.toISOString()], {
				jitAboveCost: PULSE_JIT_ABOVE_COST
			})
		)
	);
	return results.flatMap((r) =>
		r.rows.map((row) => ({
			serverId: String(row.server_id),
			deviceId: Number(row.deviceid),
			day: String(row.day),
			distanceM: Math.round(Number(row.distance_m ?? 0)),
			rows: Number(row.rows),
			lastFixMs: row.last_fix_ms === null ? null : Number(row.last_fix_ms)
		}))
	);
}

const SERIES_BUCKET_S = 5 * 60;

/**
 * Per-device, per-day totals across the window.
 *
 * Day attribution is by the SEGMENT, not the row: the distance between
 * two fixes belongs to the day of the EARLIER fix, hence COALESCE(prev_day,
 * day) — bucketing by the current row would push a late-evening trip's last
 * stretch into tomorrow. The first row of a device has no predecessor, so its
 * segment is excluded rather than counted against a null.
 */
export async function queryPulseDays(
	timeZone: string,
	serverId: string,
	deviceIds: number[],
	from: Date,
	to: Date
): Promise<
	{
		/** The composite identity, as stored — NOT the caller's label for it. */
		serverId: string;
		deviceId: number;
		day: string;
		distanceM: number;
		movingS: number;
		rows: number;
		lastFixMs: number | null;
		/** Movement-gated trips STARTING on this day (see MIN_TRIP_EXTENT_M). */
		trips: number;
	}[]
> {
	const r = await kmQueryLong<{
		server_id: string;
		deviceid: string;
		day: string;
		distance_m: string;
		moving_s: number;
		rows: number;
		last_fix_ms: number;
		trips: number;
	}>(
		PULSE_DAYS_SQL,
		[
			timeZone,
			serverId,
			deviceIds,
			from.toISOString(),
			to.toISOString(),
			TRIP_GAP_S,
			MOVING_KMH,
			MIN_TRIP_EXTENT_M
		],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	return r.rows.map((row) => ({
		serverId: String(row.server_id),
		deviceId: Number(row.deviceid),
		day: String(row.day),
		distanceM: Math.round(Number(row.distance_m ?? 0)),
		// ROUND to a whole second, not truncate. 13% of km_pruned fixtimes carry
		// sub-second precision (measured: 226 of 1725 rows on one device over one
		// day), so a gap sum lands on a fraction — 4000.01 s. Casting that to int
		// in SQL truncated it to 4000 and made the rounding direction arbitrary;
		// rounding here is at least consistent and exact at the millisecond.
		movingS: Math.round(Number(row.moving_s ?? 0)),
		rows: Number(row.rows),
		lastFixMs: row.last_fix_ms === null ? null : Number(row.last_fix_ms),
		trips: Number(row.trips ?? 0)
	}));
}

/** Degrees to 5 decimals, about a metre. */
const coord = (v: number) => Math.round(Number(v) * 1e5) / 1e5;

/** Movement-gated trips for one device in [from, to), earliest first. */
export async function queryPulseTrips(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<PulseTrip[]> {
	const r = await kmQueryLong<{
		day: string;
		started_at: number;
		ended_at: number;
		duration_s: number;
		distance_m: number;
		max_kmh: number;
		start_lat: number;
		start_lon: number;
		end_lat: number;
		end_lon: number;
	}>(
		PULSE_TRIPS_SQL,
		[
			timeZone,
			serverId,
			[deviceId],
			from.toISOString(),
			to.toISOString(),
			TRIP_GAP_S,
			MIN_TRIP_EXTENT_M,
			SPEED_ACC_M
		],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	return r.rows.map((row) => ({
		day: String(row.day),
		startedAt: Math.round(Number(row.started_at)),
		endedAt: Math.round(Number(row.ended_at)),
		durationS: Math.round(Number(row.duration_s)),
		distanceM: Math.round(Number(row.distance_m)),
		maxKmh: Math.round(Number(row.max_kmh)),
		startLat: coord(row.start_lat),
		startLon: coord(row.start_lon),
		endLat: coord(row.end_lat),
		endLon: coord(row.end_lon)
	}));
}

/**
 * The device's last km_pruned row, then every km_positions row after it that is
 * not a spike: the stretch the pruner has not reached yet. Nothing when the
 * last pruned row is older than $3 hours.
 */
export const PULSE_TAIL_SQL = `
	WITH last AS (
		SELECT fixtime, ST_X(geom) AS lon, ST_Y(geom) AS lat, speed
		FROM km_pruned
		WHERE server_id = $1 AND deviceid = $2
		  AND fixtime > (now() AT TIME ZONE 'UTC') - make_interval(hours => $3)
		ORDER BY fixtime DESC
		LIMIT 1
	)
	SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t, lon, lat, speed FROM last
	UNION ALL
	SELECT (extract(epoch FROM p.fixtime) * 1000)::float8, p.lon, p.lat, p.speed
	FROM km_positions p, last
	WHERE p.server_id = $1 AND p.deviceid = $2 AND p.fixtime > last.fixtime
	  AND p.is_spike IS NOT TRUE
	ORDER BY 1`;

/** How far back the tail's starting row may be, hours. */
const TAIL_MAX_H = 2;

/** [epoch ms, lon, lat, km/h] from the last pruned row on (PULSE_TAIL_SQL). */
export async function queryPulseTail(
	serverId: string,
	deviceId: number
): Promise<[number, number, number, number][]> {
	const r = await kmQueryLong<{ t: number; lon: number; lat: number; speed: number | null }>(
		PULSE_TAIL_SQL,
		[serverId, deviceId, TAIL_MAX_H]
	);
	return r.rows.map((row) => [
		Number(row.t),
		Number(row.lon),
		Number(row.lat),
		Math.round((Number(row.speed) || 0) * KNOTS_TO_KMH * 10) / 10
	]);
}

/** [bucket start epoch ms, metres] for one device in [from, to), SERIES_BUCKET_S buckets. */
export async function queryPulseSeries(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<[number, number][]> {
	const r = await kmQueryLong<{ t: number; m: number }>(
		PULSE_SERIES_SQL,
		[
			timeZone,
			serverId,
			[deviceId],
			from.toISOString(),
			to.toISOString(),
			TRIP_GAP_S,
			SERIES_BUCKET_S
		],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	return r.rows.map((row) => [Number(row.t), Math.round(Number(row.m))]);
}

/**
 * Time-at-speed over the window, one device, bucketed into SPEED_BANDS
 * (lib/utils/speedBands.ts — the SAME boundaries the tile renders, so the
 * bars on screen sum exactly what this returns).
 *
 * Reuses SEQ_CTE's `kmh` and gap columns rather than a new scan: each band's
 * seconds is the same moving-time sum PULSE_DAYS_SQL's `moving_s` column
 * already computes, just filtered into 5 buckets instead of 1. The MOVING_KMH
 * floor and TRIP_GAP_S cap both apply here too — a stopped device's dwell
 * beads must not inflate the 0-10 band, and a decimation gap must not be
 * counted as time spent at whatever speed the two fixes happened to report.
 */
export async function queryPulseSpeedBands(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<{ label: string; seconds: number }[]> {
	const sql = `
		${SEQ_CTE}
		SELECT ${SPEED_BANDS.map(
			(b, i) => `
		(sum(EXTRACT(EPOCH FROM (fixtime - prev_ft)))
		  FILTER (WHERE prev_ft IS NOT NULL
		            AND fixtime - prev_ft < make_interval(secs => $6)
		            AND kmh >= $7
		            AND kmh >= ${b.minKmh} AND kmh < ${Number.isFinite(b.maxKmh) ? b.maxKmh : '1e9'}))::float8 AS band_${i}`
		).join(',\n\t\t')}
		FROM seq`;
	const r = await kmQueryLong<Record<string, number | null>>(
		sql,
		[timeZone, serverId, [deviceId], from.toISOString(), to.toISOString(), TRIP_GAP_S, MOVING_KMH],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	const row = r.rows[0] ?? {};
	return SPEED_BANDS.map((b, i) => ({
		label: b.label,
		seconds: Math.round(Number(row[`band_${i}`] ?? 0))
	}));
}

export interface PulseCellDiscovery {
	/** Distinct cells first logged on `day` (today, in the caller's zone). */
	newToday: number;
	/** Distinct cells first logged in the chosen range, [rangeStart, day]. */
	newRange: number;
	/** The same count for the equally long window just before the range. */
	prevRange: number;
	/** Distinct cells ever logged for this device, as of the end of `day`. */
	totalEver: number;
}

/**
 * "Cells explored" for the Pulse hero tile — a set-diff against the union of
 * prior days' arrays, computed here at READ time rather than stored.
 *
 * WHY NOT A STORED COLUMN. This is the same call the original design (see
 * cell_discovery.sql's header) made and measured: the arrays
 * in km_device_hour_cells are already small, so unioning them all and
 * diffing is cheap: 137 ms over the full history in the original benchmark,
 * 36.9 ms for one device's day here. A stored "new_cells" column would need updating
 * retroactively whenever an EARLIER day's chunk lands out of order (the
 * ingestor's cursor can process any device's backlog at any pace), which a
 * read-time diff never has to worry about.
 *
 * `km_device_hour_cells` is written by `future_position_stats`'s h3 ingestor
 * (km_h3_ingest_chunk calls km_device_hours_add, cell_discovery.sql), in the
 * same transaction as the statistics. This is a plain read against a table
 * another service owns, the same relationship pulse.ts has with km_pruned.
 */
export async function queryPulseCellDiscovery(
	serverId: string,
	deviceId: number,
	timeZone: string,
	today: string,
	days = 7
): Promise<PulseCellDiscovery> {
	const rangeStart = zonedMidnight(timeZone, today)
		? shiftDay(timeZone, today, -(days - 1))
		: today;
	const prevStart = shiftDay(timeZone, rangeStart, -days);
	const r = await kmQueryLong<{
		new_today: string;
		new_range: string;
		prev_range: string;
		total_ever: string;
	}>(
		// One pass: each cell's first day. NOT IN against the history list is
		// hashed only while the list fits work_mem x2; past that Postgres rescans
		// it once per cell, so the cost grows with cells x history.
		`
		WITH first_seen AS (
			SELECT c, min(day) AS first_day
			FROM km_device_hour_cells, unnest(cells) AS c
			WHERE server_id = $1 AND deviceid = $2 AND day <= $3::date
			GROUP BY c
		)
		SELECT count(*) FILTER (WHERE first_day = $3::date) AS new_today,
		       count(*) FILTER (WHERE first_day >= $4::date) AS new_range,
		       count(*) FILTER (WHERE first_day >= $5::date AND first_day < $4::date) AS prev_range,
		       count(*) AS total_ever
		FROM first_seen`,
		[serverId, deviceId, today, rangeStart, prevStart]
	);
	const row = r.rows[0];
	return {
		newToday: Number(row?.new_today ?? 0),
		newRange: Number(row?.new_range ?? 0),
		prevRange: Number(row?.prev_range ?? 0),
		totalEver: Number(row?.total_ever ?? 0)
	};
}

export interface PulseNewGround {
	/** Cells first logged inside the range, as hex H3 indexes (h3-js reads hex). */
	newCells: string[];
	/** Cells first logged in the equally long window before the range. */
	newPrev: number;
	/** Distinct cells ever logged, as of `today`. */
	totalEver: number;
}

/**
 * The cells behind queryPulseCellDiscovery's counts: same first_seen pass, but
 * the range's new cells come back as ids for the places map. The rollup's bigint
 * cells arrive as decimal strings; h3-js reads hex.
 */
export async function queryPulseNewGround(
	serverId: string,
	deviceId: number,
	timeZone: string,
	today: string,
	days = 7
): Promise<PulseNewGround> {
	const rangeStart = zonedMidnight(timeZone, today)
		? shiftDay(timeZone, today, -(days - 1))
		: today;
	const prevStart = shiftDay(timeZone, rangeStart, -days);
	const r = await kmQueryLong<{
		new_cells: string[] | null;
		prev_range: string;
		total_ever: string;
	}>(
		`
		WITH first_seen AS (
			SELECT c, min(day) AS first_day
			FROM km_device_hour_cells, unnest(cells) AS c
			WHERE server_id = $1 AND deviceid = $2 AND day <= $3::date
			GROUP BY c
		)
		SELECT array_agg(c) FILTER (WHERE first_day >= $4::date) AS new_cells,
		       count(*) FILTER (WHERE first_day >= $5::date AND first_day < $4::date) AS prev_range,
		       count(*) AS total_ever
		FROM first_seen`,
		[serverId, deviceId, today, rangeStart, prevStart]
	);
	const row = r.rows[0];
	return {
		newCells: (row?.new_cells ?? []).map((c) => BigInt(c).toString(16)),
		newPrev: Number(row?.prev_range ?? 0),
		totalEver: Number(row?.total_ever ?? 0)
	};
}

/** YYYY-MM-DD of an instant, as seen in `timeZone`. */
export function isoDate(timeZone: string, at: Date): string {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).format(at);
}

/**
 * Epoch ms of local midnight for `YYYY-MM-DD` in `timeZone`, or null when the
 * label is malformed or the zone cannot name that date.
 *
 * Resolved with Intl rather than a tz database on the server. The search is for
 * a FIXED POINT: the instant whose own rendering in the zone is exactly
 * 00:00 on `day`. Each pass reads the guess back, compares it with the target,
 * and shifts by the difference; a pass that agrees returns immediately.
 *
 * The naive version of this — shift once, return — is WRONG and fails by whole
 * hours: the first guess (`day`T00:00Z) renders in Zurich as 02:00 local, the
 * correction lands correctly on 22:00Z the day before, and re-applying the
 * same shift then walks it two hours further back every pass. Converging on the
 * agreement test is what makes the second pass a no-op instead of a new error.
 */
export function zonedMidnight(timeZone: string, day: string): Date | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
	const target = Date.parse(`${day}T00:00:00Z`);
	if (isNaN(target)) return null;
	const fmt = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hour12: false
	});
	let guess = target;
	for (let i = 0; i < 4; i++) {
		const parts = fmt.formatToParts(new Date(guess));
		const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
		// en-CA renders midnight as hour 24 in some ICU versions; %24 normalises it.
		const shown = Date.UTC(
			get('year'),
			get('month') - 1,
			get('day'),
			get('hour') % 24,
			get('minute')
		);
		if (shown === target) return new Date(guess);
		const shifted = guess - (shown - target);
		if (shifted === guess) break; // no progress; give up rather than spin
		guess = shifted;
	}
	return null;
}

/**
 * The local day labels covering [from, to) in `timeZone`, oldest first. The
 * page's x-axis: EVERY label appears, including days with no data, so an absent
 * day reads as an absent day rather than quietly shortening the series.
 */
export function pulseDayLabels(timeZone: string, from: Date, to: Date): string[] {
	const labels: string[] = [];
	let cursor = zonedMidnight(timeZone, isoDate(timeZone, from));
	if (!cursor) return labels;
	const end = zonedMidnight(timeZone, isoDate(timeZone, new Date(to.getTime() - 1)));
	for (let guard = 0; guard < 400 && cursor; guard++) {
		const label = isoDate(timeZone, cursor);
		labels.push(label);
		if (end && cursor.getTime() >= end.getTime()) break;
		// Advance to the next local MIDNIGHT, not +24 h: a DST transition makes a
		// local day 23 or 25 hours long, and a fixed stride would then repeat or
		// skip a day twice a year.
		const next = nextLocalDay(timeZone, label);
		if (next === label) break; // no progress; stop rather than spin
		cursor = zonedMidnight(timeZone, next);
	}
	return labels;
}

/**
 * The window behind a `days` request, shared by /api/pulse and /api/pulse/routine
 * so both cut the same days: `days` LOCAL days ending today, both bounds local
 * midnights (today whole). Neither bound is a "now" instant; passing the "now"
 * instant instead would make the last day partial and drop today from the label
 * walk.
 */
export function pulseWindowBounds(
	timeZone: string,
	days: number,
	now: Date = new Date()
): { from: Date; to: Date; today: string; firstDay: string } {
	const today = isoDate(timeZone, now);
	const firstDay = shiftDay(timeZone, today, -(days - 1));
	return {
		from: zonedMidnight(timeZone, firstDay) ?? new Date(now.getTime() - days * 86_400_000),
		// Upper bound is the END of today, not its start: today's data must be in.
		to:
			zonedMidnight(timeZone, nextLocalDay(timeZone, today)) ??
			new Date(now.getTime() + 86_400_000),
		today,
		firstDay
	};
}

export { nextLocalDay };
