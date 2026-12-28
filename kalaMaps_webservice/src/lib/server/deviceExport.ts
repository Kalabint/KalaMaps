import { ENGINE_ATTRS } from '$lib/shared/engineAttrs';
import { kmTransaction } from '$lib/server/storage/kalamapsDb';

/**
 * Streaming export of a device's thinned positions (km_pruned), ordered by fix time:
 * what the delete dialog offers as a download before the archive goes. Rows are read
 * through a cursor and handed to `write` a batch at a time, so a device with millions
 * of rows never builds the file in memory.
 *
 * One drive as GPX (streamDriveGpx) is read the same way, from every stored position.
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
	/** The JSON text as stored; read only where the other values are asked for. */
	attributes?: string | null;
}

/** Rows per FETCH of the cursor: bounded per statement and per chunk. */
const FETCH_BATCH = 10_000;
/** With the attributes a row is several times as large. */
const FETCH_BATCH_ATTRIBUTES = 2_000;

/** km_pruned row -> ExportRow, with the numeric columns as numbers. */
export function exportRow(r: {
	fixtime: string;
	lat: unknown;
	lon: unknown;
	speed: unknown;
	course: unknown;
	altitude: unknown;
	accuracy: unknown;
	attributes?: string | null;
}): ExportRow {
	const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
	return {
		fixtime: r.fixtime,
		lat: Number(r.lat),
		lon: Number(r.lon),
		speed: num(r.speed),
		course: num(r.course),
		altitude: num(r.altitude),
		accuracy: num(r.accuracy),
		attributes: r.attributes
	};
}

/** 'YYYY-MM-DD HH:MM:SS.fff' (naive UTC) -> ISO 8601 with an explicit Z. */
export function isoUtc(naive: string): string {
	return naive.replace(' ', 'T') + 'Z';
}

/** knots -> m/s, the unit of a GPX speed: fine enough that the knots come back. */
function metresPerSecond(knots: number): number {
	return Math.round(((knots * 1852) / 3600) * 10_000) / 10_000;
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
	// Control characters are not XML in any spelling; one would break the whole file.
	return (
		s
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
	);
}

// ── GPX 1.1 ───────────────────────────────────────────────────────────────────

/** What a point carries besides its position. */
export interface GpxParts {
	times: boolean;
	/** Speed, with course and accuracy. */
	speed: boolean;
	height: boolean;
	/** Every other attribute stored with the position. */
	other: boolean;
}

const DEFAULT_PARTS: GpxParts = { times: true, speed: true, height: true, other: false };

/** Names the import reads as the point itself: an attribute must not take their place. */
const TAKEN = new Set(['time', 'ele', 'speed', 'course', 'accuracy', 'trk', 'trkpt', 'rtept']);

/** A stored name as an XML element name; no colon, which would claim a namespace. */
function elementName(name: string): string {
	const safe = name.replace(/[^A-Za-z0-9_.-]/g, '_');
	return /^[A-Za-z_]/.test(safe) ? safe : `_${safe}`;
}

/** A position's attributes; none where the text is not a JSON object. */
function readAttributes(text: string | null | undefined): Record<string, unknown> {
	try {
		// An integer too long for a number keeps its digits.
		const value: unknown = JSON.parse(text ?? 'null', (_key, v, context?: { source: string }) =>
			Number.isInteger(v) && !Number.isSafeInteger(v) ? (context?.source ?? v) : v
		);
		return value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

/**
 * One element for each attribute: the engine channels under their own names, the rest
 * as stored. Objects, arrays and nulls are left out.
 */
function otherValues(text: string | null | undefined): string {
	const attributes = new Map(
		Object.entries(readAttributes(text)).filter(([, v]) => v !== null && typeof v !== 'object')
	);
	const out: [string, unknown][] = [];
	const written = new Set(TAKEN);
	for (const [channel, sources] of Object.entries(ENGINE_ATTRS)) {
		const source = sources.find((s) => attributes.has(s));
		if (source === undefined) continue;
		out.push([channel, attributes.get(source)]);
		written.add(channel);
		attributes.delete(source);
	}
	for (const [name, value] of attributes) {
		const element = elementName(name);
		if (!written.has(element)) out.push([element, value]);
	}
	return out.map(([name, v]) => `<${name}>${xmlEscape(String(v))}</${name}>`).join('');
}

/** `name` is the track's; null leaves the track unnamed. */
export function gpxOpen(name: string | null): string {
	return (
		`<?xml version="1.0" encoding="UTF-8"?>\n` +
		`<gpx version="1.1" creator="KalaMaps" xmlns="http://www.topografix.com/GPX/1/1">` +
		`<trk>${name === null ? '' : `<name>${xmlEscape(name)}</name>`}<trkseg>\n`
	);
}

/**
 * One fix as a trkpt: elevation, time, position; speed, course, accuracy (m) and any
 * other values in extensions. The speed is m/s without a unit attribute: OsmAnd and Garmin's extension
 * read it so, whatever an attribute says.
 */
export function gpxPoint(r: ExportRow, parts: GpxParts = DEFAULT_PARTS): string {
	const motion = parts.speed
		? (r.speed !== null ? `<speed>${metresPerSecond(r.speed)}</speed>` : '') +
			(r.course !== null ? `<course>${n(r.course)}</course>` : '') +
			(r.accuracy !== null ? `<accuracy unit="m">${n(r.accuracy)}</accuracy>` : '')
		: '';
	const ext = motion + (parts.other ? otherValues(r.attributes) : '');
	return (
		`<trkpt lat="${r.lat}" lon="${r.lon}">` +
		(parts.height && r.altitude !== null ? `<ele>${n(r.altitude)}</ele>` : '') +
		(parts.times ? `<time>${isoUtc(r.fixtime)}</time>` : '') +
		(ext ? `<extensions>${ext}</extensions>` : '') +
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
		await write(format === 'gpx' ? gpxOpen(`${serverId}:${deviceId}`) : csvHead());
		await writeCursor(
			db,
			format === 'gpx' ? (row) => gpxPoint(row) : (row) => `${csvLine(row)}\n`,
			write
		);
		if (format === 'gpx') await write(gpxClose());
	});
}

/** The rows of cursor `ex`, formatted and written a batch at a time. */
async function writeCursor(
	db: Parameters<Parameters<typeof kmTransaction>[0]>[0],
	line: (row: ExportRow) => string,
	write: (chunk: string) => void | Promise<void>,
	batch = FETCH_BATCH
): Promise<void> {
	for (;;) {
		const r = await db.query(`FETCH ${batch} FROM ex`, []);
		if (!r.rows.length) return;
		await write(
			r.rows
				.map((row) => line(exportRow(row as unknown as Parameters<typeof exportRow>[0])))
				.join('')
		);
		if (r.rows.length < batch) return;
	}
}

/**
 * Stream one window of a device as GPX: every stored position that is not marked as a
 * jump. km_positions holds them; a km_pruned row stands in only where its own raw row
 * is gone, so a buffer that has rolled, wholly or in patches, leaves no hole and
 * nothing twice. `name` is the track's, null for none.
 */
export async function streamDriveGpx(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	name: string | null,
	parts: GpxParts,
	write: (chunk: string) => void | Promise<void>
): Promise<void> {
	const inWindow = `server_id = $1 AND deviceid = $2
		AND fixtime >= $3::timestamptz AT TIME ZONE 'UTC'
		AND fixtime <= $4::timestamptz AT TIME ZONE 'UTC'`;
	const attributes = parts.other ? ', attributes' : '';
	await kmTransaction(async (db) => {
		await db.query(
			`DECLARE ex CURSOR FOR
			 SELECT w.fixtime::text AS fixtime, lat, lon, speed, course, altitude, accuracy${attributes}
			 FROM (
			   SELECT id, fixtime, lat, lon, speed, course, altitude, accuracy${attributes}
			   FROM km_positions
			   WHERE ${inWindow} AND is_spike IS NOT TRUE AND NOT (lat = 0 AND lon = 0)
			   UNION ALL
			   SELECT id, fixtime, ST_Y(geom)::float8, ST_X(geom)::float8,
			          speed, course, altitude, accuracy${attributes}
			   FROM km_pruned p
			   WHERE ${inWindow} AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			     AND NOT EXISTS (SELECT 1 FROM km_positions r
			       WHERE r.server_id = p.server_id AND r.deviceid = p.deviceid AND r.id = p.id)
			 ) w
			 ORDER BY w.fixtime, w.id`,
			[serverId, deviceId, from.toISOString(), to.toISOString()]
		);
		await write(gpxOpen(name));
		const batch = parts.other ? FETCH_BATCH_ATTRIBUTES : FETCH_BATCH;
		await writeCursor(db, (row) => gpxPoint(row, parts), write, batch);
		await write(gpxClose());
	});
}
