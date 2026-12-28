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
 *   DISTANCE  the drives' chord sum over EVERY row, i.e. all tiers: the
 *             pruner's full-detail track. A day's distance is that of its
 *             drives (driveCte). Not Traccar's `totalDistance` (see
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
 * The all-devices list reads PULSE_FLEET_SQL, without trip count and moving time.
 * Its distance needs the drives, about twice the work of a plain chord sum, so it
 * is read a few devices at a time on several connections.
 */

import { kmQueryLong } from './kalamapsDb';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { nextLocalDay, shiftDay } from '$lib/utils/pulseWindow';
import { SPEED_BANDS } from '$lib/utils/speedBands';
import { MIN_TRIP_EXTENT_M, STOP_S, TRIP_GAP_S } from '$lib/shared/trips';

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

export { TRIP_GAP_S };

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

/**
 * Without ignition a device that goes on reporting where it lies has no silence
 * to end its drive. It stays where the minutes of the next TRIP_GAP_S scatter
 * less than STAY_M (root mean square) about their middle, seen for STOP_S before
 * a silence, and this minute lies among them: a quarter of an hour at one place
 * ends a drive whether the device falls silent there or not.
 */
const STAY_M = 40;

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
	/** Metres driven: the distance of the drives that start on the day. */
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
 * The `base`+`seq` prefix the statements share. `seq` adds the previous row's
 * fixtime and position: a segment belongs to the run and the day of its earlier
 * fix, not to those of the row it lands on. `columns` and `lags` are what a
 * statement needs beyond the drives themselves.
 */
const seqCte = (columns = '', lags = '') => `
	WITH base AS (
		SELECT server_id, deviceid, fixtime, geom, t_log2,${columns}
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
		       lag(geom)     OVER w AS prev_geom,${lags}
		       -- A row whose preceding gap exceeds the threshold STARTS a run.
		       CASE WHEN fixtime - lag(fixtime) OVER w > make_interval(secs => $6)
		            THEN 1 ELSE 0 END AS is_start
		FROM base b
		-- Per device: every statement is bound to one server ($2), and leaving it
		-- out of the key spares a second sort.
		WINDOW w AS (PARTITION BY deviceid ORDER BY fixtime)
	)`;

export const SEQ_CTE = seqCte(
	`
		       ((fixtime AT TIME ZONE 'UTC') AT TIME ZONE $1)::date AS day,
		       COALESCE(speed, 0)::float * 1.852 AS kmh,
		       accuracy,`,
	`
		       lag(day)      OVER w AS prev_day,`
);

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
		       max(fixtime) FILTER (WHERE ign IS NOT NULL) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS said_ft,
		       max(fixtime) FILTER (WHERE is_start = 1) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS start_ft,
		       max(fixtime) FILTER (WHERE NOT ign) OVER (w RANGE BETWEEN UNBOUNDED PRECEDING
		                                 AND make_interval(secs => ${RESTART_S}) PRECEDING) AS off_ft
		FROM seq s
		WINDOW w AS (PARTITION BY deviceid ORDER BY fixtime)
	), tripped AS (
		SELECT c.*, t_log2 IS NOT NULL OR ign IS FALSE AS aside,
		       CASE WHEN ign IS NULL AND (is_start = 1 OR said_ft IS NULL OR said_ft < start_ft)
		            THEN date_bin('1 min', fixtime, '2000-01-01') END AS minute,
		       sum(CASE WHEN is_start = 1
		                  OR (ign AND off_ft > COALESCE(on_ft, '-infinity'))
		                  OR (ign IS NOT NULL
		                      AND fixtime - prev_ft >= make_interval(secs => ${STAND_S})
		                      AND ST_DistanceSphere(geom, prev_geom) <= ${STAND_M})
		                THEN 1 ELSE 0 END)
		         OVER (PARTITION BY deviceid ORDER BY fixtime) AS trip_no
		FROM switched c
	)`;

/**
 * The drives, on TRIP_CTE: the one rule of what was driven, for the trips, the
 * days, the series and the all-devices list. A drive's distance is that of its
 * rows with \`is_start = 0\`, and nothing outside a drive is distance: not the
 * chord across a silence, not the jitter of a device that gets nowhere
 * (docs/design/drives.md).
 *
 * `parts` are the runs, cut further by `keys` (a day, a series bucket), so that
 * one pass over the rows serves a statement's figures and its drives: rows read
 * twice are written out in between. `minExtent` is the statement's parameter for
 * MIN_TRIP_EXTENT_M; `ends` adds columns to `anchored`, `sums` to `parts` and
 * `figures` to `drives`.
 *
 * Without ignition a run is cut by the minute too, and `pieces` ends its drives
 * where the device stays (STAY_M): judged on the minutes, not on the fixes, of
 * which there are twenty times as many. It looks at the run alone.
 */
const driveCte = (
	minExtent: string,
	{ keys = [] as string[], ends = '', sums = '', figures = '' } = {}
) => `
	${TRIP_CTE}
	, anchored AS (
		-- g0: where the run starts, its first fix that is not of a stand. (The minute
		-- changes nothing in the order; the groups below need it.)
		SELECT t.*, first_value(geom) OVER (PARTITION BY deviceid, trip_no
		                                    ORDER BY aside, minute, fixtime) AS g0${ends}
		FROM tripped t
	), parts AS (
		SELECT server_id, deviceid, trip_no, ${keys.map((k) => `${k}, `).join('')}minute, aside,
		       sum(ST_Y(geom)) FILTER (WHERE minute IS NOT NULL) AS lat_sum,
		       sum(ST_X(geom)) FILTER (WHERE minute IS NOT NULL) AS lon_sum,
		       count(*) AS n, min(fixtime) AS first_any, max(fixtime) AS last_fix,
		       min(fixtime) FILTER (WHERE NOT aside) AS first_on,
		       max(fixtime) FILTER (WHERE NOT aside) AS last_on,
		       -- Not the chord of the row a silence opened the run with: it reaches
		       -- back to the previous run's last fix.
		       sum(ST_DistanceSphere(geom, prev_geom)) FILTER (WHERE is_start = 0) AS m,
		       max(ST_DistanceSphere(g0, geom)) FILTER (WHERE t_log2 IS NULL) AS extent_m${sums}
		FROM anchored
		-- In the order of g0's window, which spares a second sort of all the rows.
		GROUP BY deviceid, trip_no, aside, minute, ${[1, ...keys.map((_k, i) => 4 + i)].join(', ')}
	), minutes AS (
		-- Where the device was in each minute. A minute may be in parts (\`aside\`, \`keys\`):
		-- each has the whole one's middle, and one of them (\`once\`) counts.
		SELECT p.*, sum(lat_sum) OVER w / sum(n) OVER w AS lat,
		       sum(lon_sum) OVER w / sum(n) OVER w AS lon, row_number() OVER w = 1 AS once
		FROM parts p
		WINDOW w AS (PARTITION BY deviceid, trip_no, minute ORDER BY aside
		             ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
	), ahead AS (
		SELECT m.*, max(minute) OVER a - minute AS seen, cosd(lat) ^ 2 AS k,
		       avg(lat) FILTER (WHERE once) OVER a AS lat_m, avg(lon) FILTER (WHERE once) OVER a AS lon_m,
		       var_pop(lat) FILTER (WHERE once) OVER a AS lat_v, var_pop(lon) FILTER (WHERE once) OVER a AS lon_v,
		       bool_or(minute IS NULL) OVER (PARTITION BY deviceid, trip_no) AS switched
		FROM minutes m
		WINDOW a AS (PARTITION BY deviceid, trip_no ORDER BY minute
		             RANGE BETWEEN CURRENT ROW AND make_interval(secs => $6) FOLLOWING)
	), stood AS (
		SELECT a.*, COALESCE(bool_or(NOT switched AND seen >= make_interval(secs => ${STOP_S})
		                AND lat_v + lon_v * k <= (${STAY_M} / 111195.0) ^ 2
		                AND (lat - lat_m) ^ 2 + (lon - lon_m) ^ 2 * k
		                    <= 2.25 * GREATEST(lat_v + lon_v * k, (5 / 111195.0) ^ 2))
		         OVER (PARTITION BY deviceid, trip_no ORDER BY minute
		               RANGE BETWEEN make_interval(secs => $6) PRECEDING AND interval '1 min' PRECEDING), false) AS stays
		FROM ahead a
	), pieces AS (
		-- A piece goes by the last minute of the stay before it. With each minute the
		-- places before and after it, for a piece's ends.
		SELECT s.*, COALESCE(max(minute) FILTER (WHERE stays) OVER w, '-infinity') AS piece,
		       lag(lat) OVER w AS lat_0, lag(lon) OVER w AS lon_0,
		       lead(lat) OVER w AS lat_1, lead(lon) OVER w AS lon_1,
		       GREATEST(extent_m, lead(extent_m) OVER w) AS reach_m
		FROM stood s
		WINDOW w AS (PARTITION BY deviceid, trip_no ORDER BY minute, aside)
	), drives AS (
		SELECT server_id, deviceid, trip_no, piece,
		       -- Without the stand's rows at either end (aside): a run opens on the
		       -- bead of the stop before it whenever the silence after that bead is
		       -- shorter than the trip gap. Not by reported speed: phones walk
		       -- with speed 0 or none, which shrank real walks to 0 min.
		       COALESCE(min(first_on), min(first_any)) AS started_at,
		       COALESCE(max(last_on), max(last_fix)) AS ended_at,
		       sum(m) AS m${figures}
		FROM pieces
		WHERE NOT stays
		GROUP BY server_id, deviceid, trip_no, piece
		-- A drive goes somewhere (MIN_TRIP_EXTENT_M); a bead or a drifting phone does not.
		-- After a stay it is measured over its minutes and the places it lies between.
		HAVING CASE WHEN piece = '-infinity' THEN max(reach_m) ELSE ST_DistanceSphere(
		         ST_MakePoint(min(LEAST(lon, lon_0, lon_1)), min(LEAST(lat, lat_0, lat_1))),
		         ST_MakePoint(max(GREATEST(lon, lon_0, lon_1)), max(GREATEST(lat, lat_0, lat_1))))
		       END >= ${minExtent}
	)`;

/** The local day a drive counts on: the one it starts on. */
const DRIVE_DAY = "((started_at AT TIME ZONE 'UTC') AT TIME ZONE $1)::date";

/**
 * The statement bodies, exported so a test can assert the shared CTE and each
 * query's own tail agree on PARAMETER NUMBERING.
 *
 * This is a real hazard, not a hypothetical one. The statements embed the same
 * SEQ_CTE and therefore share $1-$6, but Postgres binds and type-checks the
 * parameter list across the WHOLE statement. A gap in the numbering fails at
 * RUNTIME with "could not determine data type of parameter $n" — a 500 on the
 * page, and only for whichever query has the gap. The tails therefore take
 * their first own parameter as $7.
 */
/** Each day's drives: their number and distance. */
const DAY_DRIVES_CTE = `
	, day_drives AS (
		SELECT server_id, deviceid, ${DRIVE_DAY} AS day,
		       count(*)::int AS trips, sum(m) AS distance_m
		FROM drives
		GROUP BY 1, 2, 3
	)`;

export const PULSE_DAYS_SQL = `
	${SEQ_CTE}
	${driveCte('$8', {
		keys: ['COALESCE(prev_day, day) AS day'],
		sums: `,
		       -- float8, NOT int: 13% of fixtimes carry sub-second precision, so this
		       -- sum lands on a fraction and an int cast would truncate it (and
		       -- round every value down). Rounded to whole seconds in JS.
		       EXTRACT(EPOCH FROM sum(fixtime - prev_ft)
		         FILTER (WHERE prev_ft IS NOT NULL
		                   AND fixtime - prev_ft < make_interval(secs => $6)
		                   AND kmh >= $7)) AS moving_s`
	})}
	, day_rows AS (
		-- GROUP BY carries server_id: a device_id is unique only within a server,
		-- so grouping on the number alone would merge two servers' device 1 into
		-- one row. Selecting it also lets the caller re-key on the composite
		-- identity instead of guessing which rows belong to which device.
		SELECT server_id, deviceid, day, sum(n)::int AS rows,
		       sum(moving_s)::float8 AS moving_s, max(last_fix) AS last_fix
		FROM parts
		GROUP BY 1, 2, 3
	)
	${DAY_DRIVES_CTE}
	SELECT s.server_id,
	       s.deviceid,
	       -- to_char, not a raw date: node-postgres hands back a JS Date in the
	       -- SESSION zone, which would silently re-shift the bucket.
	       to_char(s.day, 'YYYY-MM-DD') AS day,
	       -- A day with rows but no drive has driven nothing, and reads 0.
	       coalesce(d.distance_m, 0)::float8 AS distance_m,
	       s.moving_s,
	       s.rows,
	       (extract(epoch FROM s.last_fix) * 1000)::float8 AS last_fix_ms,
	       coalesce(d.trips, 0) AS trips
	FROM day_rows s
	LEFT JOIN day_drives d USING (server_id, deviceid, day)
	ORDER BY s.server_id, s.deviceid, s.day`;

export const PULSE_TRIPS_SQL = `
	${SEQ_CTE}
	${driveCte('$7', {
		ends: `,
		       -- g1: the last fix of a stand and the last of none, in g0's order. The drive
		       -- ends at the latter.
		       last_value(geom) OVER (PARTITION BY deviceid, trip_no, aside ORDER BY minute, fixtime
		                              ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS g1`,
		sums: `,
		       min(ST_X(g0)) AS start_lon, min(ST_Y(g0)) AS start_lat,
		       min(ST_X(g1)) AS end_lon, min(ST_Y(g1)) AS end_lat,
		       max(kmh) FILTER (WHERE accuracy IS NULL OR accuracy <= $8) AS max_kmh`,
		figures: `,
		       -- Between two stays: from the one place to the other.
		       COALESCE((array_agg(lon_0 ORDER BY minute, aside))[1], min(start_lon)) AS start_lon,
		       COALESCE((array_agg(lat_0 ORDER BY minute, aside))[1], min(start_lat)) AS start_lat,
		       COALESCE((array_agg(lon_1 ORDER BY minute DESC, aside DESC))[1], (array_agg(end_lon ORDER BY aside))[1]) AS end_lon,
		       COALESCE((array_agg(lat_1 ORDER BY minute DESC, aside DESC))[1], (array_agg(end_lat ORDER BY aside))[1]) AS end_lat,
		       max(max_kmh) AS max_kmh`
	})}
	SELECT to_char(${DRIVE_DAY}, 'YYYY-MM-DD') AS day,
	       (extract(epoch FROM started_at) * 1000)::float8 AS started_at,
	       (extract(epoch FROM ended_at) * 1000)::float8 AS ended_at,
	       GREATEST(EXTRACT(EPOCH FROM (ended_at - started_at)), 0)::float8 AS duration_s,
	       GREATEST(m, 0)::float8 AS distance_m,
	       COALESCE(max_kmh, 0)::float8 AS max_kmh,
	       start_lon::float8, start_lat::float8, end_lon::float8, end_lat::float8
	FROM drives
	ORDER BY started_at`;

/** The drives' distance per $7-second bucket, keyed by the bucket of the segment's first fix. */
export const PULSE_SERIES_SQL = `
	${SEQ_CTE}
	${driveCte('$8', {
		keys: ["date_bin(make_interval(secs => $7), prev_ft, '1970-01-01') AS bucket"]
	})}
	SELECT (extract(epoch FROM bucket) * 1000)::float8 AS t, sum(m)::float8 AS m
	FROM pieces
	-- IS TRUE keeps the drives a hashed lookup: as a join the planner, which
	-- expects one row of each, loops over every pair.
	WHERE m IS NOT NULL AND NOT stays
	  AND ((server_id, deviceid, trip_no, piece) IN (SELECT server_id, deviceid, trip_no, piece FROM drives)) IS TRUE
	GROUP BY 1
	ORDER BY 1`;

/**
 * The all-devices list's read: PULSE_DAYS_SQL's day, distance_m, rows and
 * last_fix_ms, figure for figure. It carries no speed, accuracy or moving time,
 * and works out the day once per part of a run rather than once per row.
 */
export const PULSE_FLEET_SQL = `
	${seqCte()}
	${driveCte('$7', {
		keys: ["((COALESCE(prev_ft, fixtime) AT TIME ZONE 'UTC') AT TIME ZONE $1)::date AS day"]
	})}
	, day_rows AS (
		SELECT server_id, deviceid, day, sum(n)::int AS rows, max(last_fix) AS last_fix
		FROM parts
		GROUP BY 1, 2, 3
	)
	${DAY_DRIVES_CTE}
	SELECT s.server_id,
	       s.deviceid,
	       to_char(s.day, 'YYYY-MM-DD') AS day,
	       coalesce(d.distance_m, 0)::float8 AS distance_m,
	       s.rows,
	       (extract(epoch FROM s.last_fix) * 1000)::float8 AS last_fix_ms
	FROM day_rows s
	LEFT JOIN day_drives d USING (server_id, deviceid, day)
	ORDER BY s.server_id, s.deviceid, s.day`;

/** Statements the all-devices read runs at once, at most; the pool holds 30 connections. */
export const FLEET_PARTS = 4;
/** Statements one read is cut into, at most: more than run at once, so that they even out. */
export const FLEET_CHUNKS = 32;

/** The ids dealt round robin into the statements of one all-devices read. */
export function splitFleet(ids: number[]): number[][] {
	const n = Math.min(FLEET_CHUNKS, ids.length);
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
 * so the parallel statements' rows are just joined. Each runner takes the next
 * statement as it finishes one: a device can hold a quarter of the rows.
 */
export async function queryPulseFleet(
	timeZone: string,
	serverId: string,
	deviceIds: number[],
	from: Date,
	to: Date
): Promise<PulseFleetDay[]> {
	const read = (ids: number[]) =>
		kmQueryLong<{
			server_id: string;
			deviceid: string;
			day: string;
			distance_m: number | null;
			rows: number;
			last_fix_ms: number | null;
		}>(
			PULSE_FLEET_SQL,
			[
				timeZone,
				serverId,
				ids,
				from.toISOString(),
				to.toISOString(),
				TRIP_GAP_S,
				MIN_TRIP_EXTENT_M
			],
			{ jitAboveCost: PULSE_JIT_ABOVE_COST }
		);
	const chunks = splitFleet(deviceIds);
	const results: Awaited<ReturnType<typeof read>>[] = [];
	let taken = 0;
	const runner = async () => {
		while (taken < chunks.length) {
			const i = taken++;
			results[i] = await read(chunks[i]);
		}
	};
	await Promise.all(Array.from({ length: FLEET_PARTS }, runner));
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
 * A day's distance and trip count are those of the drives that START on it, so
 * a drive over midnight stays whole. A row belongs to the day of the segment's
 * EARLIER fix, which COALESCE(prev_day, day) picks.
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

/** A row of PULSE_TRIPS_SQL. */
export interface PulseTripRow {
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
}

export const pulseTripOf = (row: PulseTripRow): PulseTrip => ({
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
});

/** Movement-gated trips for one device in [from, to), earliest first. */
export async function queryPulseTrips(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<PulseTrip[]> {
	const r = await kmQueryLong<PulseTripRow>(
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
	return r.rows.map(pulseTripOf);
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
			SERIES_BUCKET_S,
			MIN_TRIP_EXTENT_M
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
