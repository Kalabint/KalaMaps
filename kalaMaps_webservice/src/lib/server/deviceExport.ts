import { kmTransaction } from '$lib/server/storage/kalamapsDb';

/**
 * Streaming export of a device's thinned positions (km_pruned), ordered by fix time:
 * what the delete dialog offers as a download before the archive goes. Rows are read
 * through a cursor and handed to `write` a batch at a time, so a device with millions
 * of rows never builds the file in memory.
 *
 * The time column is km_pruned.fixtime, a naive UTC timestamp; node-pg would read it
 * as local time, so it is cast to text in SQL and the formatter treats it as UTC.
 */

export type ExportFormat = 'gpx' | 'csv';

/** One pruned fix in the export shape: `fixtime` is the SQL text 'YYYY-MM-DD HH:MM:SS.fff' (naive UTC). */
export interface ExportRow {
	fixtime: string;
	lat: number;
	lon: number;
	/** knots, verbatim (km_pruned stores knots) */
	speed: number | null;
	course: number | null;
	altitude: number | null;
	accuracy: number | null;
}

/** Rows per FETCH of the cursor: bounded per statement and per chunk. */
const FETCH_BATCH = 10_000;

/** km_pruned row -> ExportRow, with the numeric columns as numbers. */
export function exportRow(r: {
	fixtime: string;
	lat: unknown;
	lon: unknown;
	speed: unknown;
	course: unknown;
	altitude: unknown;
	accuracy: unknown;
}): ExportRow {
	const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
	return {
		fixtime: r.fixtime,
		lat: Number(r.lat),
		lon: Number(r.lon),
		speed: num(r.speed),
		course: num(r.course),
		altitude: num(r.altitude),
		accuracy: num(r.accuracy)
	};
}

/** 'YYYY-MM-DD HH:MM:SS.fff' (naive UTC) -> ISO 8601 with an explicit Z. */
export function isoUtc(naive: string): string {
	return naive.replace(' ', 'T') + 'Z';
}

/** knots -> km/h, the unit the rest of the app shows. */
function kmh(knots: number): number {
	return Math.round(knots * 1.852 * 100) / 100;
}

/** A number for output, or '' when null (CSV keeps the field, GPX drops the element). */
function n(v: number | null): string {
	return v === null ? '' : String(v);
}

function xmlEscape(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

// ── GPX 1.1 ───────────────────────────────────────────────────────────────────

export function gpxOpen(serverId: string, deviceId: number): string {
	return (
		`<?xml version="1.0" encoding="UTF-8"?>\n` +
		`<gpx version="1.1" creator="KalaMaps" xmlns="http://www.topografix.com/GPX/1/1">` +
		`<trk><name>${xmlEscape(`${serverId}:${deviceId}`)}</name><trkseg>\n`
	);
}

/** One fix as a trkpt: time, position, elevation; speed (km/h), course and accuracy (m) in extensions. */
export function gpxPoint(r: ExportRow): string {
	const ext =
		r.speed !== null || r.course !== null || r.accuracy !== null
			? `<extensions>` +
				(r.speed !== null ? `<speed unit="km/h">${kmh(r.speed)}</speed>` : '') +
				(r.course !== null ? `<course>${n(r.course)}</course>` : '') +
				(r.accuracy !== null ? `<accuracy unit="m">${n(r.accuracy)}</accuracy>` : '') +
				`</extensions>`
			: '';
	return (
		`<trkpt lat="${r.lat}" lon="${r.lon}">` +
		(r.altitude !== null ? `<ele>${n(r.altitude)}</ele>` : '') +
		`<time>${isoUtc(r.fixtime)}</time>` +
		ext +
		`</trkpt>\n`
	);
}

export function gpxClose(): string {
	return '</trkseg></trk></gpx>\n';
}

// ── CSV ───────────────────────────────────────────────────────────────────────

export function csvHead(): string {
	return 'fixtime,lat,lon,speed_kmh,course,altitude_m,accuracy_m\n';
}

export function csvLine(r: ExportRow): string {
	return [
		isoUtc(r.fixtime),
		String(r.lat),
		String(r.lon),
		r.speed !== null ? String(kmh(r.speed)) : '',
		n(r.course),
		n(r.altitude),
		n(r.accuracy)
	].join(',');
}

/**
 * Stream the device's km_pruned rows (oldest first) through `write`, in batches.
 * The whole read is one transaction: the cursor lives for its duration, and every
 * statement (DECLARE, each FETCH) stays far below the pool's 5 s statement_timeout.
 */
export async function streamPrunedExport(
	serverId: string,
	deviceId: number,
	format: ExportFormat,
	write: (chunk: string) => void | Promise<void>
): Promise<void> {
	await kmTransaction(async (db) => {
		// All tiers, no (0,0) sentinel: the full thinned archive, the same rows the
		// map and trip reads filter, ordered by the (server_id, deviceid, fixtime) index.
		await db.query(
			`DECLARE ex CURSOR FOR
			 SELECT fixtime::text AS fixtime,
			        ST_Y(geom)::float8 AS lat,
			        ST_X(geom)::float8 AS lon,
			        speed, course, altitude, accuracy
			 FROM km_pruned
			 WHERE server_id = $1 AND deviceid = $2
			   AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			 ORDER BY fixtime`,
			[serverId, deviceId]
		);
		const head = format === 'gpx' ? gpxOpen(serverId, deviceId) : csvHead();
		await write(head);
		for (;;) {
			const r = await db.query(`FETCH ${FETCH_BATCH} FROM ex`, []);
			if (!r.rows.length) break;
			const rows = r.rows.map((row) =>
				exportRow(row as unknown as Parameters<typeof exportRow>[0])
			);
			await write(
				rows.map((row) => (format === 'gpx' ? gpxPoint(row) : `${csvLine(row)}\n`)).join('')
			);
			if (r.rows.length < FETCH_BATCH) break;
		}
		if (format === 'gpx') await write(gpxClose());
	});
}
