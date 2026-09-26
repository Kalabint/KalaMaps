/**
 * Pulse — the per-device activity summary behind /statistics (the statistics
 * hub). Reads km_pruned directly, one bounded window per request.
 *
 * WHY km_pruned AND NOT A DAY ROLLUP. A day rollup would have to be a
 * maintained pipeline table, and no service writes one; km_pruned runs to the
 * live edge. Nothing may depend on an ad-hoc analysis table; the aggregate is
 * computed here.
 *
 * WHY THE NUMBERS ARE TRUSTWORTHY DESPITE DECIMATION. km_pruned is a decimated
 * pyramid, so nothing here may be derived from a chord sum over surviving
 * points — that is the LOD-dependent error queryTripStats documents (10 km vs
 * 1410 km for the same month at two tiers). Instead:
 *
 *   DISTANCE  from Traccar's own cumulative `totalDistance` odometer, carried on
 *             every row (measured: 100% of rows over an 8-day window). Its
 *             per-row delta is the vehicle's own reckoning, so it is
 *             zoom-independent by construction. This is the same source and
 *             precedence queryWindowDistanceKm uses, extended to many days.
 *   MOVING    summed over fix gaps, so it too is decimation-independent: fewer
 *             surviving points splits one long gap into several short ones
 *             whose Δt still sums to the same total.
 *
 * THE TWO ARTEFACTS THAT DECIMATION DOES INTRODUCE, both handled here:
 *   1. DWELL BEADS. A stopped device emits an unconditional keepalive bead per
 *      t_log2 cadence (docs/design/contracts.md, the two-state machine),
 *      so a day of parking yields ~1 row per cadence interval rather than
 *      thousands. A naive 15-minute gap rule over beads counts EACH BEAD AS A
 *      TRIP: a car's day showed 24 runs of which 17 were single beads at
 *      0 km. A trip here must MOVE (see MIN_TRIP_M / MIN_TRIP_KMH) or it is not
 *      a trip. Note this is the opposite of a "data looks thin" problem — thin
 *      pruned rows over a stationary device are the pruner working correctly.
 *   2. CADENCE GAPS. Decimation can stretch a real inter-fix gap past the trip
 *      threshold, splitting one trip in two. Measured over 4 days: 15 min
 *      yields 14 runs on a phone and 42 on a car, against 12 and 35 at
 *      30 min. The gap rule is therefore TRIP_GAP_S = 15 min, the value
 *      pointRoute.ts and the /extent walk already use, and the residual
 *      split-one-trip effect is accepted rather than tuned away — a longer rule
 *      would merge genuine short stops into one trip, which is the worse error
 *      for a page whose job is to say how many times you went somewhere.
 *
 * COST. One window query over km_pruned's (server_id, deviceid, fixtime) index:
 * 7 days over all devices measured 806 ms, 8 days 1.5 s. That is why the
 * page ships a 7-day window rather than 30; a longer horizon needs a maintained
 * day rollup, which is a pipeline change, not a query change. Day buckets are
 * computed in the CALLER's timezone, so the DB's own zone is irrelevant.
 */

import { kmQueryLong } from './kalamapsDb';
import { nextLocalDay } from '$lib/utils/pulseWindow';

/** A gap this long ends a trip. Matches pointRoute.ts's TRIP_GAP_S. */
const TRIP_GAP_S = 15 * 60;

/** Speed at/above which a fix counts as moving. Matches queryTripStats. */
const MOVING_KMH = 3;

/**
 * A run only counts as a trip if it MOVED. Two floors, either of which is
 * enough, because the pruned representation loses whichever signal is sparser:
 *  - 250 m of odometer: catches a slow crawl (walking pace) whose fixes are
 *    decimated, where max speed is low but ground was covered.
 *  - 10 km/h: catches a short hop of a few seconds between fixes, where a
 *    single coarse sample carries the whole distance and the odometer delta may
 *    be attributed to a neighbouring run. Not a speed claim — a liveness test.
 */
const MIN_TRIP_M = 250;
const MIN_TRIP_KMH = 10;

export interface PulseDay {
	/** Local calendar day (YYYY-MM-DD) in the caller's timezone. */
	day: string;
	/** Odometer-derived distance, metres. 0 when the device did not report movement. */
	distanceM: number;
	/** Seconds above MOVING_KMH, summed over gaps shorter than TRIP_GAP_S. */
	movingS: number;
	/** Movement-gated trips (see MIN_TRIP_M). Excludes dwell beads. */
	trips: number;
	/** Pruned rows behind the day — the honesty figure behind a thin day. */
	rows: number;
}

export interface PulseTrip {
	/** 1-based, in time order within the day. */
	number: number;
	/** Start instant, epoch ms. */
	startedAt: number;
	/**
	 * End instant, epoch ms. Half-open with startedAt: the window the trip
	 * occupies, and the exact fetch window for the map's geometry.
	 */
	endedAt: number;
	/** Wall-clock span, seconds. */
	durationS: number;
	distanceM: number;
	maxKmh: number;
}

export interface PulseDeviceDay extends PulseDay {
	/** Epoch ms of the device's last fix inside the window; null when it has none. */
	lastFixMs: number | null;
	trips: number;
	/** Today's trips, movement-gated, earliest first. Empty for past days. */
	todayTrips: PulseTrip[];
}

export interface PulseSummary {
	deviceId: number;
	days: PulseDay[];
	/** Per-day trip detail for TODAY only, keyed by local day string. */
	today: { day: string; trips: PulseTrip[] } | null;
	lastFixMs: number | null;
}

/**
 * The `base`+`seq` prefix shared by both queries. `seq` adds the previous row's
 * fixtime/odometer/day per device — all three are needed for a delta to be
 * attributed to the day it actually happened on rather than the day the row
 * lands in. Kept in one string so the two queries cannot drift apart.
 */
export const SEQ_CTE = `
	WITH base AS (
		SELECT server_id, deviceid, fixtime,
		       (fixtime AT TIME ZONE $1)::date AS day,
		       NULLIF(attributes::json->>'totalDistance', '')::float8 AS odo,
		       COALESCE(speed, 0)::float * 1.852 AS kmh
		FROM km_pruned
		WHERE server_id = $2
		  AND deviceid = ANY($3::bigint[])
		  AND fixtime >= $4::timestamptz
		  AND fixtime < $5::timestamptz
		  -- (0,0) is a null-island placeholder, never a valid fix; counted by
		  -- nobody and would break the odometer delta's sign.
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
	), seq AS (
		SELECT b.*,
		       lag(fixtime) OVER w AS prev_ft,
		       lag(odo)      OVER w AS prev_odo,
		       lag(day)      OVER w AS prev_day,
		       -- A row whose preceding gap exceeds the threshold STARTS a run.
		       CASE WHEN fixtime - lag(fixtime) OVER w > make_interval(secs => $6)
		            THEN 1 ELSE 0 END AS is_start
		FROM base b
		-- Partitioned by the COMPOSITE key, not the bare number: two servers may
		-- each carry a device 1, and a lag computed across that boundary would
		-- pair one server's last fix with the other's first — an odometer delta
		-- spanning two vehicles.
		WINDOW w AS (PARTITION BY server_id, deviceid ORDER BY fixtime)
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
	SELECT server_id,
	       deviceid,
	       -- to_char, not a raw date: node-postgres hands back a JS Date in the
	       -- SESSION zone, which would silently re-shift the bucket.
	       to_char(COALESCE(prev_day, day), 'YYYY-MM-DD') AS day,
	       sum(GREATEST(odo - prev_odo, 0)) FILTER (WHERE prev_odo IS NOT NULL)::float8 AS distance_m,
	       -- float8, NOT int: 13% of fixtimes carry sub-second precision, so this
	       -- sum lands on a fraction and an int cast would truncate it (and
	       -- round every value down). Rounded to whole seconds in JS.
	       (sum(EXTRACT(EPOCH FROM (fixtime - prev_ft)))
	         FILTER (WHERE prev_ft IS NOT NULL
	                   AND fixtime - prev_ft < make_interval(secs => $6)
	                   AND kmh >= $7))::float8 AS moving_s,
	       count(*)::int AS rows,
	       (extract(epoch FROM max(fixtime)) * 1000)::float8 AS last_fix_ms
	FROM seq
	-- GROUP BY carries server_id: a device_id is unique only within a server,
	-- so grouping on the number alone would merge two servers' device 1 into
	-- one row. Selecting it also lets the caller re-key on the composite
	-- identity instead of guessing which rows belong to which device.
	GROUP BY server_id, deviceid, COALESCE(prev_day, day)
	ORDER BY server_id, deviceid, COALESCE(prev_day, day)`;

export const PULSE_TRIPS_SQL = `
	${SEQ_CTE}
	, tripped AS (
		SELECT s.*, sum(is_start) OVER (PARTITION BY server_id, deviceid ORDER BY fixtime) AS trip_no
		FROM seq s
	), agg AS (
		SELECT trip_no,
		       min(fixtime) AS started_at,
		       max(fixtime) AS ended_at,
		       sum(GREATEST(odo - prev_odo, 0)) FILTER (WHERE prev_odo IS NOT NULL) AS m,
		       max(kmh) AS max_kmh
		FROM tripped
		GROUP BY trip_no
	)
	SELECT (extract(epoch FROM started_at) * 1000)::float8 AS started_at,
	       (extract(epoch FROM ended_at) * 1000)::float8 AS ended_at,
	       GREATEST(EXTRACT(EPOCH FROM (ended_at - started_at)), 0)::float8 AS duration_s,
	       GREATEST(m, 0)::float8 AS distance_m,
	       max_kmh::float8
	FROM agg
	-- Movement gate. Without it a dwell bead is a "trip" (see the header).
	WHERE m >= $7 OR max_kmh >= $8
	ORDER BY started_at`;

/**
 * Per-device, per-day totals across the window.
 *
 * Day attribution is by the SEGMENT, not the row: the odometer delta between
 * two fixes belongs to the day of the EARLIER fix, hence COALESCE(prev_day,
 * day) — bucketing by the current row would push a late-evening trip's last
 * stretch into tomorrow. The first row of a device has no predecessor, so its
 * delta is excluded rather than counted against a null.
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
	}>(PULSE_DAYS_SQL, [
		timeZone,
		serverId,
		deviceIds,
		from.toISOString(),
		to.toISOString(),
		TRIP_GAP_S,
		MOVING_KMH
	]);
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
		lastFixMs: row.last_fix_ms === null ? null : Number(row.last_fix_ms)
	}));
}

/**
 * Movement-gated trips for ONE device on ONE local day.
 *
 * Separate from queryPulseDays because it returns per-trip detail for a
 * single device-day (a bounded, small result the page lists), where the daily
 * rollup above returns one row per device-day for every device at once. The
 * page calls this once, for the selected device, for today.
 */
export async function queryPulseTrips(
	timeZone: string,
	serverId: string,
	deviceId: number,
	day: string
): Promise<PulseTrip[]> {
	// The day's local bounds, resolved in the caller's zone and handed to
	// Postgres as absolute instants. `day` is validated, never interpolated raw.
	const from = zonedMidnight(timeZone, day);
	const to = from ? zonedMidnight(timeZone, nextLocalDay(timeZone, day)) : null;
	if (!from || !to) return [];

	const r = await kmQueryLong<{
		started_at: number;
		ended_at: number;
		duration_s: number;
		distance_m: number;
		max_kmh: number;
	}>(PULSE_TRIPS_SQL, [
		timeZone,
		serverId,
		[deviceId],
		from.toISOString(),
		to.toISOString(),
		TRIP_GAP_S,
		MIN_TRIP_M,
		MIN_TRIP_KMH
	]);
	return r.rows.map((row, i) => ({
		number: i + 1,
		startedAt: Math.round(Number(row.started_at)),
		endedAt: Math.round(Number(row.ended_at)),
		durationS: Math.round(Number(row.duration_s)),
		distanceM: Math.round(Number(row.distance_m)),
		maxKmh: Math.round(Number(row.max_kmh))
	}));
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

export { nextLocalDay };
