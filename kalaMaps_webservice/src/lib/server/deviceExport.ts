import { ENGINE_ATTRS } from '$lib/shared/engineAttrs';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { devicePoints } from '$lib/server/devicePoints';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import { thinnedOnlyText, type ExportFigures, type ThinnedOnly } from '$lib/utils/exportFigures';
import { dateText } from '$lib/utils/dateLabels';

/**
 * A device's stored positions as GPX: one drive (streamDriveGpx) or all of them
 * (streamDeviceGpx, what one takes before deleting a device). Both are one read
 * (readPositions): the time is walked in windows of a bounded number of rows, each a
 * statement of its own, so nothing sorts the whole set, no transaction is held while the
 * client downloads, and the file is never built in memory.
 *
 * The time column is a naive UTC timestamp; node-pg would read it as local time, so it
 * is cast to text in SQL and the formatter treats it as UTC.
 */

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

/** Rows of each table in one window: bounds every statement, its sort and its chunk. */
export const WINDOW_ROWS = 5_000;
/** With the attributes a row is several times as large. */
export const WINDOW_ROWS_ATTRIBUTES = 2_000;

/** Row as SQL returns it -> ExportRow, with the numeric columns as numbers. */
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
 * as stored. A text is marked type="string": the import keeps it as one.
 * Objects, arrays and nulls are left out.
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
	return out
		.map(([name, v]) => {
			const type = typeof v === 'string' ? ' type="string"' : '';
			return `<${name}${type}>${xmlEscape(String(v))}</${name}>`;
		})
		.join('');
}

/** `name` is the track's; null leaves the track unnamed. `desc` says what the file holds. */
export function gpxOpen(name: string | null, desc?: string): string {
	return (
		`<?xml version="1.0" encoding="UTF-8"?>\n` +
		`<gpx version="1.1" creator="KalaMaps" xmlns="http://www.topografix.com/GPX/1/1">` +
		(desc ? `<metadata><desc>${xmlEscape(desc)}</desc></metadata>` : '') +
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
			(r.course !== null ? `<course>${r.course}</course>` : '') +
			(r.accuracy !== null ? `<accuracy unit="m">${r.accuracy}</accuracy>` : '')
		: '';
	const ext = motion + (parts.other ? otherValues(r.attributes) : '');
	return (
		`<trkpt lat="${r.lat}" lon="${r.lon}">` +
		(parts.height && r.altitude !== null ? `<ele>${r.altitude}</ele>` : '') +
		(parts.times ? `<time>${isoUtc(r.fixtime)}</time>` : '') +
		(ext ? `<extensions>${ext}</extensions>` : '') +
		`</trkpt>\n`
	);
}

export function gpxClose(): string {
	return '</trkseg></trk></gpx>\n';
}

interface ReadOptions {
	/** Both inclusive; absent: the device's whole time. */
	from?: Date;
	to?: Date;
	/** km_pruned alone. */
	thinned?: boolean;
	/** The raw rows marked as GPS errors too. */
	errors?: boolean;
	attributes?: boolean;
}

const naiveUtc = (d: Date): string => d.toISOString().replace('T', ' ').replace('Z', '');

const DEVICE = 'server_id = $1 AND deviceid = $2';
const RAW_POINT = 'NOT (lat = 0 AND lon = 0)';
const PRUNED_POINT = 'NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)';

/**
 * The device's positions, oldest first, a window at a time: every km_positions row that
 * is not marked as a GPS error (all of them with `errors`), and a km_pruned row only where
 * its own raw row is gone, so a buffer that has rolled, wholly or in patches, leaves no
 * hole and nothing twice.
 *
 * A window ends at the time of the row WINDOW_ROWS further on in whichever table gets
 * there first, found by the (server_id, deviceid, fixtime) indexes: empty stretches cost
 * nothing, and a window never holds much more than that many rows.
 */
export async function* readPositions(
	serverId: string,
	deviceId: number,
	opts: ReadOptions = {}
): AsyncGenerator<ExportRow[]> {
	const size = opts.attributes ? WINDOW_ROWS_ATTRIBUTES : WINDOW_ROWS;
	const attributes = opts.attributes ? ', attributes' : '';
	const columns = `speed, course, altitude, accuracy${attributes}`;
	const tables = opts.thinned ? ['km_pruned'] : ['km_positions', 'km_pruned'];
	const raw = opts.errors ? RAW_POINT : `${RAW_POINT} AND is_spike IS NOT TRUE`;
	const to = opts.to ? [naiveUtc(opts.to)] : [];
	let start: string | null = opts.from ? naiveUtc(opts.from) : '-infinity';

	while (start !== null) {
		const rest = `${DEVICE} AND fixtime >= $3::timestamp` + (to.length ? ' AND fixtime <= $4' : '');
		const ends = tables.map(
			(t) => `(SELECT fixtime FROM ${t} WHERE ${rest} ORDER BY fixtime OFFSET ${size} LIMIT 1)`
		);
		const found: { rows: { next: string | null }[] } = await kmQuery<{ next: string | null }>(
			// more rows at one instant than a window holds: the window is that instant
			`SELECT CASE WHEN n IS NOT NULL
			   THEN greatest(n, $3::timestamp + interval '1 microsecond') END::text AS next
			 FROM (SELECT least(${ends.join(', ')}) AS n) e`,
			[serverId, deviceId, start, ...to]
		);
		const next: string | null = found.rows[0]?.next ?? null;

		const params = [serverId, deviceId, start, ...to, ...(next === null ? [] : [next])];
		const window = rest + (next === null ? '' : ` AND fixtime < $${params.length}`);
		const pruned = `SELECT id, false AS error, fixtime, ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lon, ${columns}
			FROM km_pruned p WHERE ${window} AND ${PRUNED_POINT}`;
		const both = `SELECT id, is_spike IS TRUE AS error, fixtime, lat, lon, ${columns}
			FROM km_positions WHERE ${window} AND ${raw}
			UNION ALL
			${pruned} AND NOT EXISTS (SELECT 1 FROM km_positions r
			  WHERE r.server_id = p.server_id AND r.deviceid = p.deviceid AND r.id = p.id)`;
		const r = await kmQuery(
			`SELECT w.fixtime::text AS fixtime, lat, lon, ${columns}
			 FROM (${opts.thinned ? pruned : both}) w
			 ORDER BY w.fixtime, w.error, w.id`,
			params
		);
		if (r.rows.length) {
			yield r.rows.map((row) => exportRow(row as Parameters<typeof exportRow>[0]));
		}
		start = next;
	}
}

/** Takes one piece of the file; resolves when the next one is wanted. */
type Write = (chunk: string) => void | Promise<void>;

/**
 * A body written only as fast as the client reads it. When the client goes away, the next
 * write throws, which ends the read of the database.
 */
export function fileStream(run: (write: Write) => Promise<void>): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let gone = false;
	let wanted = () => {};
	return new ReadableStream<Uint8Array>({
		start(controller) {
			const write = async (chunk: string) => {
				if (!gone) {
					controller.enqueue(encoder.encode(chunk));
					if ((controller.desiredSize ?? 0) <= 0) {
						await new Promise<void>((resolve) => (wanted = resolve));
					}
				}
				if (gone) throw new Error('the client has gone away');
			};
			// not returned: pull() is only called once start() is done
			run(write).then(
				() => {
					if (!gone) controller.close();
				},
				(err: unknown) => {
					if (!gone) controller.error(err instanceof Error ? err : new Error(String(err)));
				}
			);
		},
		pull() {
			wanted();
		},
		cancel() {
			gone = true;
			wanted();
		}
	});
}

/** How many rows of km_pruned are counted where raw positions are missing. */
const MISSING_BOUND = 200_000;
/** Places of the device's time that are looked at for missing raw positions. */
const PROBES = 200;

interface Stretch {
	/** The raw fixes on either side, naive UTC; null: there is none on that side. */
	after: string | null;
	before: string | null;
}

/**
 * The stretches that only km_pruned holds, found by index: the pruned row at each of
 * PROBES evenly spaced times, both ends among them, is asked for its raw row. A patch in
 * the middle that is shorter than the space between two of them can go unnoticed. Oldest
 * first; empty where nothing is missing.
 */
async function thinnedStretches(serverId: string, deviceId: number): Promise<Stretch[]> {
	const end = (table: string, cond: string, dir: string) =>
		`(SELECT fixtime FROM ${table} WHERE ${DEVICE} AND ${cond} ORDER BY fixtime ${dir} LIMIT 1)::text`;
	const ends = await kmQuery<{ raw: string | null; first: string | null; last: string | null }>(
		`SELECT ${end('km_positions', RAW_POINT, 'ASC')} AS raw,
		        ${end('km_pruned', PRUNED_POINT, 'ASC')} AS first,
		        ${end('km_pruned', PRUNED_POINT, 'DESC')} AS last`,
		[serverId, deviceId]
	);
	const { raw, first, last } = ends.rows[0] ?? {};
	if (!first) return [];
	if (!raw) return [{ after: null, before: null }];

	const beside = (cmp: string, dir: string) =>
		`(SELECT fixtime FROM km_positions WHERE ${DEVICE} AND fixtime ${cmp} a.fixtime
		   ORDER BY fixtime ${dir} LIMIT 1)::text`;
	const r = await kmQuery<{ after: string | null; before: string | null }>(
		`SELECT DISTINCT ${beside('<', 'DESC')} AS after, ${beside('>', 'ASC')} AS before
		 FROM generate_series(0, ${PROBES}) k
		 CROSS JOIN LATERAL (
		   SELECT id, fixtime FROM km_pruned
		   WHERE ${DEVICE} AND ${PRUNED_POINT}
		     AND fixtime >= least($3::timestamp + ($4::timestamp - $3::timestamp) * (k / ${PROBES}.0),
		                          $4::timestamp)
		   ORDER BY fixtime LIMIT 1) a
		 WHERE NOT EXISTS (SELECT 1 FROM km_positions r
		   WHERE r.server_id = $1 AND r.deviceid = $2 AND r.id = a.id)
		 ORDER BY after NULLS FIRST`,
		[serverId, deviceId, first, last]
	);
	return r.rows;
}

const isoStretches = (stretches: Stretch[]): ThinnedOnly[] =>
	stretches.map(({ after, before }) => ({
		from: after === null ? null : isoUtc(after),
		to: before === null ? null : isoUtc(before)
	}));

/**
 * What the two exports of a device hold, without counting its raw rows. `refs` are the
 * devices that share its id, which the planner's statistics cannot tell apart.
 */
export async function exportFigures(ref: DeviceRef, refs: DeviceRef[]): Promise<ExportFigures> {
	const [points, stretches] = await Promise.all([
		devicePoints(refs),
		thinnedStretches(ref.serverId, ref.deviceId)
	]);
	const mine = points.get(deviceRefKey(ref));
	if (!mine) throw new Error('the positions could not be counted');
	const { raw, kept } = mine;

	let missing = 0;
	if (stretches.length) {
		const r = await kmQuery<{ n: string }>(
			`SELECT count(*) AS n FROM (
			   SELECT 1 FROM unnest($3::timestamp[], $4::timestamp[]) s(after, before)
			   CROSS JOIN LATERAL (SELECT 1 FROM km_pruned
			     WHERE ${DEVICE} AND fixtime > s.after AND fixtime < s.before) p
			   LIMIT ${MISSING_BOUND}) bounded`,
			[
				ref.serverId,
				ref.deviceId,
				stretches.map((s) => s.after ?? '-infinity'),
				stretches.map((s) => s.before ?? 'infinity')
			]
		);
		missing = Number(r.rows[0]?.n ?? 0);
	}
	const bounded = raw.kind === 'atLeast' || missing >= MISSING_BOUND;
	return {
		all: { n: raw.n + missing, kind: bounded ? 'atLeast' : 'estimate' },
		thinned: kept,
		gaps: isoStretches(stretches)
	};
}

/**
 * Every position of a device as GPX, GPS errors included, or the thinned ones alone, with
 * the other values.
 */
export async function streamDeviceGpx(
	serverId: string,
	deviceId: number,
	name: string,
	thinned: boolean,
	write: Write
): Promise<void> {
	const gaps = isoStretches(await thinnedStretches(serverId, deviceId));
	const desc = [
		thinned ? 'Thinned positions.' : 'All stored positions, GPS errors included.',
		...(gaps.length ? [thinnedOnlyText(gaps, (iso) => dateText(new Date(iso), 'UTC'))] : [])
	].join(' ');
	const parts = { ...DEFAULT_PARTS, other: true };
	await write(gpxOpen(name, desc));
	const opts = { thinned, errors: true, attributes: true };
	for await (const rows of readPositions(serverId, deviceId, opts)) {
		await write(rows.map((r) => gpxPoint(r, parts)).join(''));
	}
	await write(gpxClose());
}

/**
 * One window of a device as GPX, without the GPS errors. `name` is the track's, null for
 * none.
 */
export async function streamDriveGpx(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	name: string | null,
	parts: GpxParts,
	write: Write
): Promise<void> {
	await write(gpxOpen(name));
	for await (const rows of readPositions(serverId, deviceId, {
		from,
		to,
		attributes: parts.other
	})) {
		await write(rows.map((r) => gpxPoint(r, parts)).join(''));
	}
	await write(gpxClose());
}
