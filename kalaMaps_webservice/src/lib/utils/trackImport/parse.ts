/**
 * One file of tracks -> fixes. The format is told from the content, never from the name.
 * Speeds leave here in knots (as KalaMaps stores them), NaN where the file has none; a
 * time without a zone is UTC.
 */
import { rejectFix, type SkipReason } from '$lib/shared/trackImport';
import { CUT_OFF, ImportFileError, UNKNOWN_FILE } from './errors';
import { scanJson } from './jsonScan';
import { scanXml } from './xmlScan';

const MS_TO_KNOTS = 1.943844;
const KMH_TO_KNOTS = 1 / 1.852;

/** A fix as a file holds it; NaN = the file does not say. */
export interface RawFix {
	ms: number;
	lat: number;
	lon: number;
	speed: number;
	course: number;
	altitude: number;
	accuracy: number;
}

export interface Parsed {
	format: string;
	skipped: Partial<Record<SkipReason, number>>;
}

type Sink = (fix: RawFix) => void;

/** A number from a number or a decimal string, else NaN. */
function num(v: unknown): number {
	if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
	if (typeof v !== 'string' || !v.trim()) return NaN;
	const n = Number(v);
	return Number.isFinite(n) ? n : NaN;
}

const atLeastZero = (v: number): number => (v >= 0 ? v : NaN);

const TIME_RE =
	/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/** ISO 8601 (naive = UTC), or epoch seconds or milliseconds; NaN otherwise. */
export function timeMs(v: unknown): number {
	const n = num(v);
	if (!Number.isNaN(n)) return Math.round(Math.abs(n) < 1e11 ? n * 1000 : n);
	if (typeof v !== 'string') return NaN;
	const m = TIME_RE.exec(v.trim());
	if (!m) return NaN;
	let zone = (m[3] ?? 'Z').toUpperCase();
	if (zone.length === 3) zone += ':00';
	else if (zone.length === 5) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
	return Date.parse(`${m[1]}T${m[2]}${zone}`);
}

function fix(ms: number, lat: number, lon: number, extra: Partial<RawFix> = {}): RawFix {
	return { ms, lat, lon, speed: NaN, course: NaN, altitude: NaN, accuracy: NaN, ...extra };
}

// ── GPX 1.0 / 1.1 ─────────────────────────────────────────────────────────────

async function parseGpx(chunks: AsyncIterable<string>, sink: Sink): Promise<string> {
	let root = '';
	let version = '';
	let point: RawFix | null = null;
	let isRoute = false;
	let routePoints = 0;
	let timedRoutePoints = 0;
	let trackPoints = 0;
	let tag = '';
	let speedUnit = '';
	let text = '';
	await scanXml(chunks, {
		open(name, attrs) {
			if (!root) {
				root = name;
				version = attrs.version ?? '';
				if (name !== 'gpx') throw new ImportFileError(UNKNOWN_FILE);
			}
			if (name === 'trkpt' || name === 'rtept') {
				isRoute = name === 'rtept';
				point = fix(NaN, num(attrs.lat), num(attrs.lon));
			}
			tag = name;
			speedUnit = attrs.unit ?? '';
			text = '';
		},
		text(t) {
			if (point) text += t;
		},
		close(name) {
			if (!point) return;
			if (name === tag) {
				const v = text.trim();
				if (name === 'time') point.ms = timeMs(v);
				else if (name === 'ele') point.altitude = num(v);
				// GPX 1.0 and Garmin give m/s; KalaMaps' own export says km/h
				else if (name === 'speed')
					point.speed = atLeastZero(num(v)) * (speedUnit === 'km/h' ? KMH_TO_KNOTS : MS_TO_KNOTS);
				else if (name === 'course') point.course = num(v);
				else if (name === 'accuracy') point.accuracy = atLeastZero(num(v));
				tag = '';
			}
			if (name === 'trkpt' || name === 'rtept') {
				if (!isRoute) {
					trackPoints++;
					sink(point);
				} else {
					routePoints++;
					if (!Number.isNaN(point.ms)) {
						timedRoutePoints++;
						sink(point);
					}
				}
				point = null;
			}
		}
	});
	if (routePoints && !timedRoutePoints && !trackPoints)
		throw new ImportFileError('This file holds a planned route without times, not a recorded one.');
	return version ? `GPX ${version}` : 'GPX';
}

// ── KalaMaps CSV ──────────────────────────────────────────────────────────────

const CSV_HEAD = 'fixtime,lat,lon,speed_kmh,course,altitude_m,accuracy_m';

async function parseCsv(chunks: AsyncIterable<string>, sink: Sink): Promise<string> {
	let rest = '';
	let head = false;
	const line = (l: string, last: boolean) => {
		const s = l.replace(/\r$/, '');
		if (!head) {
			if (s.trim() !== CSV_HEAD)
				throw new ImportFileError('Only the CSV that KalaMaps exports can be read.');
			head = true;
			return;
		}
		if (!s.trim()) return;
		const c = s.split(',');
		if (c.length !== 7) {
			// an export ends with a line break, so a short last line is a cut file
			if (last) throw new ImportFileError(CUT_OFF);
			sink(fix(NaN, NaN, NaN));
			return;
		}
		sink(
			fix(timeMs(c[0]), num(c[1]), num(c[2]), {
				speed: atLeastZero(num(c[3])) * KMH_TO_KNOTS,
				course: num(c[4]),
				altitude: num(c[5]),
				accuracy: atLeastZero(num(c[6]))
			})
		);
	};
	for await (const chunk of chunks) {
		const lines = (rest + chunk).split('\n');
		rest = lines.pop() as string;
		for (const l of lines) line(l, false);
		if (rest.length > 1_000_000) throw new ImportFileError(UNKNOWN_FILE);
	}
	if (rest) line(rest, true);
	return 'KalaMaps CSV';
}

// ── GeoJSON and Google's exports ──────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** "47.1°, 8.2°" or "geo:47.1,8.2" -> [lat, lon]. */
function latLng(v: unknown): [number, number] {
	const m =
		typeof v === 'string'
			? /^(?:geo:)?\s*(-?\d+(?:\.\d+)?)°?\s*,\s*(-?\d+(?:\.\d+)?)°?/.exec(v.trim())
			: null;
	return m ? [Number(m[1]), Number(m[2])] : [NaN, NaN];
}

/** Takeout's Records.json: one element of `locations`. */
function record(r: Obj, sink: Sink): void {
	sink(
		fix(timeMs(r.timestamp ?? r.timestampMs), num(r.latitudeE7) / 1e7, num(r.longitudeE7) / 1e7, {
			speed: atLeastZero(num(r.velocity)) * MS_TO_KNOTS,
			course: atLeastZero(num(r.heading)),
			altitude: num(r.altitude),
			accuracy: atLeastZero(num(r.accuracy))
		})
	);
}

/** One element of `semanticSegments` (or of an iPhone's top-level list). */
function segment(s: Obj, sink: Sink): void {
	for (const p of list(s.timelinePath)) {
		if (!isObj(p)) continue;
		const offset = num(p.durationMinutesOffsetFromStartTime);
		const ms = p.time !== undefined ? timeMs(p.time) : timeMs(s.startTime) + offset * 60_000;
		sink(fix(ms, ...latLng(p.point)));
	}
}

function rawSignal(s: Obj, sink: Sink): void {
	const p = s.position;
	if (!isObj(p)) return;
	sink(
		fix(timeMs(p.timestamp), ...latLng(p.LatLng ?? p.latLng), {
			speed: atLeastZero(num(p.speedMetersPerSecond)) * MS_TO_KNOTS,
			altitude: num(p.altitudeMeters),
			accuracy: atLeastZero(num(p.accuracyMeters))
		})
	);
}

/** One GeoJSON feature or bare geometry; returns how many line points came without a time. */
function feature(f: Obj, sink: Sink): number {
	const geometry = f.type === 'Feature' ? f.geometry : f;
	if (!isObj(geometry)) return 0;
	const props = isObj(f.properties) ? f.properties : {};
	const coords = list(geometry.coordinates);
	const at = (c: unknown, ms: number) => {
		const p = list(c);
		sink(fix(ms, num(p[1]), num(p[0]), { altitude: num(p[2]) }));
	};
	if (geometry.type === 'Point') {
		at(coords, timeMs(props.time ?? props.timestamp ?? props.datetime));
		return 0;
	}
	if (geometry.type !== 'LineString' && geometry.type !== 'MultiLineString') return 0;
	const nested = geometry.type === 'MultiLineString';
	const lines = (nested ? coords : [coords]).map(list);
	const cp = isObj(props.coordinateProperties) ? props.coordinateProperties : {};
	const given = list(props.coordTimes ?? cp.times);
	const times = (nested ? given : [given]).map(list);
	let untimed = 0;
	lines.forEach((line, l) => {
		if (!times[l]?.length) untimed += line.length;
		else line.forEach((c, i) => at(c, timeMs(times[l][i])));
	});
	return untimed;
}

async function parseJsonFile(chunks: AsyncIterable<string>, sink: Sink): Promise<string> {
	let format = '';
	let untimed = 0;
	let timed = 0;
	const counted: Sink = (f) => {
		timed++;
		sink(f);
	};
	const rest = await scanJson(
		chunks,
		['locations', 'semanticSegments', 'rawSignals', 'features'],
		(key, item) => {
			if (!isObj(item)) return;
			if (key === 'locations') {
				format = 'Google Records';
				record(item, counted);
			} else if (key === 'semanticSegments' || (key === null && 'startTime' in item)) {
				format = 'Google Timeline';
				segment(item, counted);
			} else if (key === 'rawSignals') {
				format = 'Google Timeline';
				rawSignal(item, counted);
			} else if (key === 'features') {
				format = 'GeoJSON';
				untimed += feature(item, counted);
			}
		}
	);
	if (['Feature', 'LineString', 'MultiLineString', 'Point'].includes(String(rest.type))) {
		format = 'GeoJSON';
		untimed += feature(rest, counted);
	}
	if (!format) throw new ImportFileError(UNKNOWN_FILE);
	if (untimed && !timed)
		throw new ImportFileError('The lines in this file have no times (coordTimes).');
	for (let i = 0; i < untimed; i++) sink(fix(NaN, NaN, NaN));
	return format;
}

// ── detection ─────────────────────────────────────────────────────────────────

/** Reads one file's text; `onFix` gets the fixes worth keeping. */
export async function parseTrack(
	chunks: AsyncIterable<string>,
	onFix: (fix: RawFix) => void,
	now: number = Date.now()
): Promise<Parsed> {
	const skipped: Parsed['skipped'] = {};
	const sink: Sink = (f) => {
		const why = rejectFix(f.ms, f.lat, f.lon, now);
		if (why) skipped[why] = (skipped[why] ?? 0) + 1;
		else onFix(f);
	};

	const it = chunks[Symbol.asyncIterator]();
	let head = '';
	while (head.length < 64) {
		const next = await it.next();
		if (next.done) break;
		head += next.value;
	}
	head = head.replace(/^\uFEFF/, '');
	const all = async function* () {
		yield head;
		for (let next = await it.next(); !next.done; next = await it.next()) yield next.value;
	};

	const start = head.trimStart();
	if (!start) throw new ImportFileError('The file is empty.');
	const format = start.startsWith('<')
		? await parseGpx(all(), sink)
		: start.startsWith('{') || start.startsWith('[')
			? await parseJsonFile(all(), sink)
			: start.startsWith('fixtime,')
				? await parseCsv(all(), sink)
				: null;
	if (format === null) throw new ImportFileError(UNKNOWN_FILE);
	return { format, skipped };
}

/**
 * The text of a file, chunk by chunk. UTF-16 is told by its byte order mark, a GPX may
 * name another encoding in its first line; anything else must be UTF-8.
 */
export async function* fileText(
	stream: ReadableStream<Uint8Array>,
	onBytes: (read: number) => void = () => {}
): AsyncGenerator<string> {
	const reader = stream.getReader();
	let decoder: TextDecoder | null = null;
	let read = 0;
	const decode = (bytes?: Uint8Array): string => {
		try {
			return (decoder as TextDecoder).decode(bytes, { stream: !!bytes });
		} catch {
			throw new ImportFileError(UNKNOWN_FILE);
		}
	};
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!decoder) {
				const bom =
					value[0] === 0xff && value[1] === 0xfe
						? 'utf-16le'
						: value[0] === 0xfe && value[1] === 0xff
							? 'utf-16be'
							: null;
				const declared = /^<\?xml[^>]*encoding=["'](iso-8859-1|windows-1252)["']/i.exec(
					new TextDecoder('latin1').decode(value.slice(0, 200))
				)?.[1];
				decoder = new TextDecoder(bom ?? declared ?? 'utf-8', { fatal: true });
			}
			read += value.byteLength;
			onBytes(read);
			yield decode(value);
		}
		if (decoder) yield decode();
	} finally {
		reader.releaseLock();
	}
}
