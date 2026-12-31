/**
 * The stored observations as they are, for programs: NDJSON, one line per observation,
 * behind GET /api/observations and the MCP tools that read it. Nothing is thinned, rounded,
 * joined or left out unless asked for. PostgreSQL writes the values into the lines, so
 * none passes through a JavaScript number. What charts do to the data stays in their own
 * reads.
 */
import { timeWindows } from '$lib/server/positionWindows';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { WINDOW_ROWS_ATTRIBUTES } from '$lib/server/deviceExport';

/** The last line of an observation in the order: its table tells two copies apart. */
export interface Cursor {
	/** Naive UTC to the microsecond. */
	at: string;
	id: string;
	/** 0: the line of km_positions (alone or for both tables), 1: that of km_pruned. */
	src: 0 | 1;
}

export interface ObservationQuery {
	serverId: string;
	deviceId: number;
	/** Naive UTC text, both inclusive; null: the whole history. */
	from: string | null;
	to: string | null;
	after: Cursor | null;
	/** Observation lines of one page; null: all. */
	limit: number | null;
	/** One table's rows only. */
	table: 'raw' | 'pruned' | null;
	/** The archive's value notes too. */
	reconstructed: boolean;
	/** Every n-th observation; 1: all of them. */
	every: number;
}

const TIME = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,6}))?)?(Z|[+-]\d\d:?\d\d)$/i;

/**
 * An ISO 8601 time with offset as the naive UTC text the tables hold, microseconds kept;
 * null when it is none.
 */
export function naiveUtcOf(text: string): string | null {
	const m = TIME.exec(text);
	if (!m) return null;
	const [, day, minute, second = '00', fraction = '', offset] = m;
	const wall = `${day}T${minute}:${second}`;
	// 30 February and hour 24 would roll over into another time.
	const read = new Date(`${wall}Z`);
	if (isNaN(read.getTime()) || !read.toISOString().startsWith(wall)) return null;
	const at = new Date(wall + (/^z$/i.test(offset) ? 'Z' : offset.replace(/^(.{3}):?/, '$1:')));
	if (isNaN(at.getTime())) return null;
	return `${at.toISOString().slice(0, 19).replace('T', ' ')}.${fraction.padEnd(6, '0')}`;
}

export const cursorText = ({ at, id, src }: Cursor): string =>
	`${at.replace(' ', 'T')}Z~${id}~${src}`;

export function parseCursor(text: string): Cursor | null {
	const m = /^(.{26})Z~(-?\d{1,18})~([01])$/.exec(text);
	const at = m && naiveUtcOf(`${m[1]}Z`);
	return m && at ? { at, id: m[2], src: m[3] === '1' ? 1 : 0 } : null;
}

// ── The lines, written by the database ────────────────────────────────────────

/** `"name":value` as SQL text; SQL null is JSON null. */
const field = (name: string, expr: string) =>
	`'"${name}":' || coalesce(to_json(${expr})::text, 'null')`;

const timeText = (expr: string) => `to_char(${expr}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The stored JSON text itself; line breaks between its tokens would split the line. */
const attributes = (t: string) => `CASE
	WHEN ${t}.attributes IS NULL THEN '"attributes":null'
	WHEN ${t}.attributes IS JSON THEN '"attributes":' || translate(${t}.attributes, E'\\r\\n', '  ')
	ELSE ${field('attributes_text', `${t}.attributes`)} END`;

/** What both tables hold, of `t`; `lon` and `lat` as that table has them. */
const shared = (t: string, lon: string, lat: string, storedIn: string) =>
	[
		`'"record":"position"'`,
		field('server_id', `${t}.server_id`),
		field('deviceid', `${t}.deviceid::text`),
		field('id', `${t}.id::text`),
		`'"stored_in":${storedIn}'`,
		field('fixtime', timeText(`${t}.fixtime`)),
		field('lon', lon),
		field('lat', lat),
		field('altitude', `${t}.altitude`),
		field('accuracy', `${t}.accuracy`),
		field('course', `${t}.course`),
		field('speed_kn', `${t}.speed`),
		attributes(t)
	].join(', ');

const rawOnly = [
	field('gps_error', 'r.is_spike'),
	field('ingested_at', timeText("r.ingested_at AT TIME ZONE 'UTC'"))
].join(', ');
const prunedOnly = [
	field('d_log2', 'p.d_log2'),
	field('t_log2', 'p.t_log2'),
	field('skipped_points', 'p.skipped_points')
].join(', ');

/** A km_pruned row is its raw row's copy: one line only where every value agrees. */
const SAME = `r.server_id = p.server_id AND r.deviceid = p.deviceid AND r.id = p.id
	AND r.fixtime = p.fixtime AND r.lon = ST_X(p.geom) AND r.lat = ST_Y(p.geom)
	AND r.speed IS NOT DISTINCT FROM p.speed AND r.course IS NOT DISTINCT FROM p.course
	AND r.altitude IS NOT DISTINCT FROM p.altitude AND r.accuracy IS NOT DISTINCT FROM p.accuracy
	AND r.attributes IS NOT DISTINCT FROM p.attributes`;

const RAW = '["km_positions"]';
const PRUNED = '["km_pruned"]';
const BOTH = '["km_positions","km_pruned"]';
const line = (...parts: string[]) => `'{' || concat_ws(',', ${parts.join(', ')}) || '}'`;

/** The value notes of the host row `p`, one line each, oldest first. */
const NOTES = `(SELECT string_agg(${line(
	`'"record":"reconstructed"'`,
	field('server_id', 'p.server_id'),
	field('deviceid', 'p.deviceid::text'),
	field('host_id', 'p.id::text'),
	field('host_fixtime', timeText('p.fixtime')),
	field('fixtime', timeText('p.fixtime - make_interval(secs => (v.note->>1)::float8)')),
	field('key', "rtrim(n.key, '<>=')"),
	field(
		'extreme',
		"CASE right(n.key, 1) WHEN '<' THEN 'min' WHEN '>' THEN 'max' WHEN '=' THEN 'code' ELSE 'min_and_max' END"
	),
	field('value', 'v.note->0'),
	field('ignition', 'v.note->2'),
	// the notes' speed is not in the unit of the positions'
	`CASE WHEN rtrim(n.key, '<>') = 'speed' THEN '"unit":"km/h"' END`
)}, E'\\n' ORDER BY (v.note->>1)::float8 DESC, n.key, v.i)
	FROM jsonb_each(p.att_compressed) n
	CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN right(n.key, 1) = '='
		THEN n.value ELSE jsonb_build_array(n.value) END) WITH ORDINALITY v(note, i))`;

interface Row {
	at: string;
	id: string;
	src: 0 | 1;
	line: string;
	notes: string | null;
}

/** The statement of one window; a cursor adds its two parameters behind the window's. */
function windowSql(q: ObservationQuery, where: string, n: number, notes: boolean): string {
	const past = (src: 0 | 1) =>
		q.after === null
			? ''
			: ` AND (fixtime, id) ${src > q.after.src ? '>=' : '>'} ($${n + 1}::timestamp, $${n + 2}::bigint)`;
	const noted = notes ? NOTES : 'NULL::text';

	// The joined table is bounded by the window too: the planner otherwise reads the device's
	// whole history once for every row. No cursor there, the copy of a row may lie before it.
	const raw = `SELECT r.fixtime, r.id, 0 AS src, CASE WHEN p.id IS NULL
			THEN ${line(shared('r', 'r.lon', 'r.lat', RAW), rawOnly)}
			ELSE ${line(shared('r', 'r.lon', 'r.lat', BOTH), rawOnly, prunedOnly)} END AS line,
			${noted} AS notes
		FROM (SELECT * FROM km_positions WHERE ${where}${past(0)}) r
		LEFT JOIN (SELECT * FROM km_pruned WHERE ${where}) p ON ${SAME}`;

	const archived = (storedIn: string) => shared('p', 'ST_X(p.geom)', 'ST_Y(p.geom)', storedIn);
	const pruned = `SELECT p.fixtime, p.id, 1 AS src, CASE WHEN r.id IS NULL
			THEN ${line(archived(PRUNED), prunedOnly)}
			ELSE ${line(archived(BOTH), rawOnly, prunedOnly)} END AS line,
			${noted} AS notes
		FROM (SELECT * FROM km_pruned WHERE ${where}${past(1)}) p
		LEFT JOIN (SELECT * FROM km_positions WHERE ${where}) r ON ${SAME}`;

	// Together, the raw branch has the line of a row both tables hold alike.
	const from =
		q.table === 'raw'
			? raw
			: q.table === 'pruned'
				? pruned
				: `${raw} UNION ALL ${pruned} WHERE r.id IS NULL`;
	return `SELECT ${timeText('w.fixtime')} AS at, w.id::text AS id, w.src, w.line, w.notes
		FROM (${from}) w ORDER BY w.fixtime, w.id, w.src`;
}

/**
 * The answer in pieces of one window each, the next window read only when the next piece is
 * asked for. Ends with a record that says whether there is more; an answer without it was
 * broken off.
 */
export async function* observationChunks(
	q: ObservationQuery,
	signal?: AbortSignal
): AsyncGenerator<string> {
	const tables =
		q.table === 'raw'
			? ['km_positions']
			: q.table === 'pruned'
				? ['km_pruned']
				: ['km_positions', 'km_pruned'];
	const notes = q.reconstructed && q.table !== 'raw';
	// A short page reads no more than it needs, and one row further to know if that was all.
	const size =
		q.limit === null
			? WINDOW_ROWS_ATTRIBUTES
			: Math.min(WINDOW_ROWS_ATTRIBUTES, (q.limit + 1) * q.every);
	const from = q.after && (q.from === null || q.after.at > q.from) ? q.after.at : q.from;

	let sent = 0;
	// Observations passed over or sent, and how many of them up to the last one sent.
	let seen = 0;
	let seenAtLast = 0;
	// A cursor names a sent line: the next one is `every` further on.
	let skip = q.after ? q.every - 1 : 0;
	let last: Row | null = null;
	let more = false;

	for await (const w of timeWindows(tables, q.serverId, q.deviceId, size, from, q.to)) {
		if (signal?.aborted) return;
		const params = q.after ? [...w.params, q.after.at, q.after.id] : w.params;
		const r = await kmQuery<Row>(windowSql(q, w.where, w.params.length, notes), params);
		let out = '';
		for (const row of r.rows) {
			if (skip > 0) {
				skip--;
				seen++;
				continue;
			}
			if (sent === q.limit) {
				more = true;
				break;
			}
			out += `${row.line}\n`;
			if (row.notes) out += `${row.notes}\n`;
			sent++;
			seenAtLast = ++seen;
			skip = q.every - 1;
			last = row;
		}
		if (out) yield out;
		if (more) break;
	}

	const end = {
		record: 'end',
		more,
		...(more && {
			after: cursorText({
				at: last!.at.slice(0, -1).replace('T', ' '),
				id: last!.id,
				src: last!.src
			})
		}),
		observations: sent,
		...(q.every > 1 && {
			sampled: {
				method: 'every_nth',
				every: q.every,
				observations_before_sampling: more ? seenAtLast : seen
			}
		})
	};
	yield `${JSON.stringify(end)}\n`;
}

/** Seconds a key is told to wait while its other answer is open: its end is not known. */
export const STREAM_RETRY_S = 5;

const open = new Set<number>();

/** The one open answer of a key: what frees it, or null while another is open. */
export function holdStream(keyId: number): (() => void) | null {
	if (open.has(keyId)) return null;
	open.add(keyId);
	let held = true;
	return () => {
		// A second call must not free a later answer's hold.
		if (held) open.delete(keyId);
		held = false;
	};
}

/**
 * The chunks as a body that reads nothing ahead: the next chunk is made when the client
 * has taken the last. `done` runs once, however the answer ends.
 */
export function pulledStream(
	chunks: AsyncGenerator<string>,
	signal: AbortSignal,
	done: () => void
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let ended = false;
	const end = () => {
		if (ended) return;
		ended = true;
		done();
	};
	signal.addEventListener('abort', end, { once: true });
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					const next = signal.aborted ? null : await chunks.next();
					if (next && !next.done) {
						controller.enqueue(encoder.encode(next.value));
						return;
					}
					end();
					controller.close();
				} catch (e) {
					end();
					controller.error(e);
				}
			},
			async cancel() {
				end();
				await chunks.return(undefined);
			}
		},
		{ highWaterMark: 0 }
	);
}
