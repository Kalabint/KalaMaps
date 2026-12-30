/**
 * Vehicle: the OBD figures behind Pulse's vehicle widgets. A Teltonika FMC unit on
 * the car's CAN bus sends the car's own readings as raw attributes of the fix
 * (power, ignition, io<N>); one read turns a window of km_pruned into per-day
 * figures, the refuels in it, and the car's latest known state.
 *
 * COST. The JSON attribute text of every row in the window is parsed, about
 * 12 us a row (json_to_record; jsonb is twice that, regexes worse), so a window
 * costs rows, not days: 30 days of a 1 Hz car is ~1.2 s. MAX_WINDOW_D keeps the
 * densest device near 3 s.
 */

import { kmQueryLong } from './kalamapsDb';
import { TRIP_GAP_S } from './pulse';

/**
 * An OBD tracker: one of its newest OBD_PROBE_ROWS rows carries engine RPM
 * (io36). Not the newest alone: a parked FMC003 sends heartbeat rows with no
 * CAN data, so a car that is not driving would read as a phone.
 */
const OBD_PROBE_ROWS = 3000;
export async function hasObd(serverId: string, deviceId: number): Promise<boolean> {
	const r = await kmQueryLong<{ obd: boolean | null }>(
		`SELECT bool_or(attributes LIKE '%"io36"%') AS obd FROM (
		   SELECT attributes FROM km_pruned
		   WHERE server_id = $1 AND deviceid = $2 ORDER BY fixtime DESC LIMIT ${OBD_PROBE_ROWS}) s`,
		[serverId, deviceId]
	);
	return r.rows[0]?.obd === true;
}

/** Widest window one read may span, days. */
export const MAX_WINDOW_D = 60;

/**
 * Litres above this are not a level: one unit sends 128-135 L (io390
 * 1280-1350) below ~10 % on its gauge.
 */
const MAX_FUEL_L = 100;

/** A refuel is a rise between consecutive fuel readings at most this far apart. */
const REFUEL_GAP = '2 hours';
const REFUEL_MIN_L = 5;
/** Used instead when no row of the window carries litres. */
const REFUEL_MIN_PCT = 8;
/**
 * A row with per cent but no litres (one car's offset-coded low range, or
 * a row without io390) is read in litres at the device's median litres per
 * cent, taken from rows at or above this level where the ratio is not rounding noise.
 */
const RATIO_MIN_PCT = 20;

/** CAN rows the latest known value of each channel is taken from. */
const LATEST_ROWS = 200;

export interface VehicleDay {
	day: string;
	/** 12 V supply with the ignition off: min, median, max. */
	parkedMin: number | null;
	parkedMedian: number | null;
	parkedMax: number | null;
	/** 12 V with the ignition on. */
	runningMin: number | null;
	runningMax: number | null;
	/** Last reading of the day, litres and per cent. */
	fuelL: number | null;
	fuelPct: number | null;
	fuelLMin: number | null;
	fuelLMax: number | null;
	odoMin: number | null;
	odoMax: number | null;
	/** km until the next service, lowest of the day. */
	service: number | null;
	dtc: number | null;
	milKm: number | null;
	coolantMax: number | null;
	oilMax: number | null;
	ambientMin: number | null;
	ambientMax: number | null;
	/** Mean eco score (0-10) of the rows with the engine on. */
	eco: number | null;
	engineH: number | null;
}

export interface Refuel {
	/** Epoch ms of the first reading after the rise. */
	t: number;
	/** Level before and after, in VehicleData.unit. */
	before: number;
	after: number;
	/** Either level was estimated from per cent. */
	estimated: boolean;
	odo: number | null;
}

export interface VehicleLatest {
	/** Epoch ms of the device's newest row, and of the newest CAN row. */
	at: number;
	canAt: number | null;
	ignition: boolean | null;
	volts: number | null;
	/** Last value each channel reported among the newest CAN rows. */
	odo: number | null;
	service: number | null;
	dtc: number | null;
	milKm: number | null;
	fuelL: number | null;
	fuelPct: number | null;
	coolant: number | null;
	oil: number | null;
	ambient: number | null;
	/** Epoch ms each of those channels last reported; null when it never did. */
	times: Record<'odo' | 'service' | 'dtc' | 'fuel' | 'coolant' | 'oil' | 'ambient', number | null>;
}

export interface VehicleData {
	/** The device sends CAN data (hasObd). When false nothing else is read. */
	obd: boolean;
	/** What the fuel figures are in: litres when any row carries them. */
	unit: 'L' | '%' | null;
	days: VehicleDay[];
	refuels: Refuel[];
	latest: VehicleLatest | null;
}

/** Attributes read, as json_to_record columns; a key a device does not send is NULL. */
const COLUMNS = `power float8, ignition boolean, io390 float8, io48 float8, io389 float8,
	io402 float8, io30 float8, io43 float8, io32 float8, io58 float8, io53 float8, io15 float8`;

const SOURCE = `km_pruned k CROSS JOIN LATERAL json_to_record(k.attributes::json) AS x(${COLUMNS})`;

/**
 * One fix, decoded. Units are the raw ones: io32/io58/io53 degrees C, io389 and
 * io402 km, io390 litres x10, io48 per cent, io15 eco score x100.
 * power under 5 V is the unit unplugged, not a reading; a 0 in io389, io390 or
 * io402 is the CAN value before it initialises (io48 is valid on the same rows).
 */
const ROW = `
	k.fixtime,
	x.ignition AS ign,
	CASE WHEN x.power >= 5 THEN x.power END AS volts,
	CASE WHEN x.io390 > 0 AND x.io390 <= ${MAX_FUEL_L * 10} THEN x.io390 / 10 END AS fuel_l,
	x.io48 AS fuel_pct,
	NULLIF(x.io389, 0) AS odo,
	NULLIF(x.io402, 0) AS service,
	x.io30 AS dtc,
	x.io43 AS mil,
	x.io32 AS coolant,
	x.io58 AS oil,
	x.io53 AS ambient,
	x.io15 / 100 AS eco`;

/** Newest non-null value of a column, ordered by fixtime. */
const last = (col: string) =>
	`(array_agg(${col} ORDER BY fixtime DESC) FILTER (WHERE ${col} IS NOT NULL))[1]`;

const ms = (col: string) => `(EXTRACT(EPOCH FROM ${col}) * 1000)::float8`;

/** fixtime (epoch ms) of the newest row where a column is not null. */
const lastAt = (col: string) =>
	`(array_agg(${ms('fixtime')} ORDER BY fixtime DESC) FILTER (WHERE ${col} IS NOT NULL))[1]`;

/** $1 server, $2 device, $3 zone, [$4, $5) window. Every figure that is absent stays NULL. */
const vehicleSql = () => `
	WITH p AS MATERIALIZED (
		SELECT ${ROW},
		       ((k.fixtime AT TIME ZONE 'UTC') AT TIME ZONE $3)::date AS day,
		       lag(x.ignition) OVER w AS prev_ign,
		       EXTRACT(EPOCH FROM k.fixtime - lag(k.fixtime) OVER w) AS dt
		FROM ${SOURCE}
		WHERE k.server_id = $1 AND k.deviceid = $2
		  AND k.fixtime >= $4::timestamptz AND k.fixtime < $5::timestamptz
		WINDOW w AS (ORDER BY k.fixtime)
	), d AS (
		-- Engine hours: the gap before a row counts when the engine was on at the
		-- row before it, and the day is the later row's.
		SELECT to_char(day, 'YYYY-MM-DD') AS day,
		       min(volts) FILTER (WHERE ign = false) AS "parkedMin",
		       percentile_cont(0.5) WITHIN GROUP (ORDER BY volts) FILTER (WHERE ign = false) AS "parkedMedian",
		       max(volts) FILTER (WHERE ign = false) AS "parkedMax",
		       min(volts) FILTER (WHERE ign) AS "runningMin",
		       max(volts) FILTER (WHERE ign) AS "runningMax",
		       ${last('fuel_l')} AS "fuelL",
		       ${last('fuel_pct')} AS "fuelPct",
		       min(fuel_l) AS "fuelLMin",
		       max(fuel_l) AS "fuelLMax",
		       min(odo) AS "odoMin",
		       max(odo) AS "odoMax",
		       min(service) AS "service",
		       max(dtc) AS "dtc",
		       max(mil) AS "milKm",
		       max(coolant) AS "coolantMax",
		       max(oil) AS "oilMax",
		       min(ambient) AS "ambientMin",
		       max(ambient) AS "ambientMax",
		       round((avg(eco) FILTER (WHERE ign))::numeric, 2)::float8 AS "eco",
		       round((sum(dt) FILTER (WHERE prev_ign AND dt < ${TRIP_GAP_S}) / 3600)::numeric, 3)::float8 AS "engineH"
		FROM p
		GROUP BY p.day
	), u AS (
		SELECT bool_or(fuel_l IS NOT NULL) AS has_l,
		       bool_or(fuel_pct IS NOT NULL) AS has_pct,
		       percentile_cont(0.5) WITHIN GROUP (ORDER BY fuel_l / fuel_pct)
		         FILTER (WHERE fuel_pct >= ${RATIO_MIN_PCT}) AS l_per_pct
		FROM p
	), f AS (
		SELECT fixtime, lvl, odo, has_l, est,
		       lag(lvl) OVER w AS prev_lvl,
		       lag(est) OVER w AS prev_est,
		       lag(fixtime) OVER w AS prev_t,
		       lag(odo) OVER w AS prev_odo
		FROM (
			SELECT p.fixtime, p.odo, u.has_l,
			       CASE WHEN u.has_l THEN COALESCE(p.fuel_l, p.fuel_pct * u.l_per_pct) ELSE p.fuel_pct END AS lvl,
			       u.has_l AND p.fuel_l IS NULL AS est
			FROM p CROSS JOIN u
		) s
		WHERE lvl IS NOT NULL
		WINDOW w AS (ORDER BY fixtime)
	), r AS (
		SELECT ${ms('fixtime')} AS "t",
		       prev_lvl AS "before",
		       lvl AS "after",
		       (est OR prev_est) AS "estimated",
		       COALESCE(odo, prev_odo) AS "odo"
		FROM f
		WHERE lvl - prev_lvl >= CASE WHEN has_l THEN ${REFUEL_MIN_L} ELSE ${REFUEL_MIN_PCT} END
		  AND fixtime - prev_t <= interval '${REFUEL_GAP}'
	), n AS (
		SELECT ${ROW} FROM ${SOURCE}
		WHERE k.server_id = $1 AND k.deviceid = $2
		ORDER BY k.fixtime DESC LIMIT 1
	), c AS (
		SELECT ${ROW} FROM ${SOURCE}
		WHERE k.server_id = $1 AND k.deviceid = $2
		  AND k.fixtime >= (SELECT fixtime FROM n) - interval '90 days'
		  AND k.attributes LIKE '%"io389"%'
		ORDER BY k.fixtime DESC LIMIT ${LATEST_ROWS}
	), l AS (
		SELECT ${ms('n.fixtime')} AS "at",
		       n.ign AS "ignition",
		       n.volts AS "volts",
		       q.*
		FROM n CROSS JOIN (
			SELECT ${ms('max(fixtime)')} AS "canAt",
			       ${last('odo')} AS "odo",
			       ${last('service')} AS "service",
			       ${last('dtc')} AS "dtc",
			       ${last('mil')} AS "milKm",
			       ${last('fuel_l')} AS "fuelL",
			       ${last('fuel_pct')} AS "fuelPct",
			       ${last('coolant')} AS "coolant",
			       ${last('oil')} AS "oil",
			       ${last('ambient')} AS "ambient",
			       json_build_object(
			         'odo', ${lastAt('odo')}, 'service', ${lastAt('service')}, 'dtc', ${lastAt('dtc')},
			         'fuel', ${lastAt('COALESCE(fuel_l, fuel_pct)')}, 'coolant', ${lastAt('coolant')},
			         'oil', ${lastAt('oil')}, 'ambient', ${lastAt('ambient')}) AS "times"
			FROM c
		) q
	)
	SELECT (SELECT CASE WHEN has_l THEN 'L' WHEN has_pct THEN '%' END FROM u) AS unit,
	       (SELECT json_agg(d ORDER BY d.day) FROM d) AS days,
	       (SELECT json_agg(r ORDER BY r."t") FROM r) AS refuels,
	       (SELECT row_to_json(l) FROM l) AS latest`;

/** Days are the zone's local days; [from, to) are instants. */
export async function queryVehicle(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<VehicleData> {
	if (!(await hasObd(serverId, deviceId))) {
		return { obd: false, unit: null, days: [], refuels: [], latest: null };
	}
	const r = await kmQueryLong<{
		unit: VehicleData['unit'];
		days: VehicleDay[] | null;
		refuels: Refuel[] | null;
		latest: VehicleLatest | null;
	}>(vehicleSql(), [serverId, deviceId, timeZone, from.toISOString(), to.toISOString()]);
	const row = r.rows[0];
	return {
		obd: true,
		unit: row.unit,
		days: row.days ?? [],
		refuels: row.refuels ?? [],
		latest: row.latest
	};
}
