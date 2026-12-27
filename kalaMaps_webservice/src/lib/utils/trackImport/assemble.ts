/**
 * The fixes of all chosen files as one track: in time order, one per instant, with a
 * speed for the fixes that came without one, and what each file holds for the preview.
 */
import { IMPORT_BATCH, type ImportRow, type SkipReason } from '$lib/shared/trackImport';
import { ImportFileError } from './errors';
import { parseTrack, type RawFix } from './parse';

const MS_TO_KNOTS = 1.943844;
/**
 * How far apart two fixes may be and still say how fast the one between them went. Wide,
 * because Google's Timeline has fixes many minutes apart, and a fix left without a speed
 * reads as standing: the despiker would take a moving one for a jump.
 */
export const DERIVE_GAP_MS = 3_600_000;

/** Columns of one stored fix in the buffer. */
const COLS = 8;
const enum Col {
	ms,
	lat,
	lon,
	speed,
	course,
	altitude,
	accuracy,
	file
}

export interface FileSummary {
	name: string;
	/** null: not told, the file was refused */
	format: string | null;
	error: string | null;
	points: number;
	first: number | null;
	last: number | null;
	km: number;
	skipped: Partial<Record<SkipReason, number>>;
}

export interface Summary {
	files: FileSummary[];
	points: number;
	first: number | null;
	last: number | null;
	km: number;
	/** [west, south, east, north] */
	bounds: [number, number, number, number] | null;
	/** fixes whose speed is worked out from their neighbours */
	derived: number;
	/** names these fixes, so an interrupted import is continued with the same files */
	key: string;
}

export interface Track {
	summary: Summary;
	/** The batch from fix `from` on. */
	batch(from: number): ImportRow[];
}

export interface NamedText {
	name: string;
	chunks: () => AsyncIterable<string>;
}

/** Great-circle distance in metres. */
export function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const rad = Math.PI / 180;
	const a =
		Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
		Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
	return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** A growing table of doubles: millions of fixes without an object for each. */
class Buffer {
	data = new Float64Array(COLS * 4096);
	length = 0;

	push(f: RawFix, file: number): void {
		const at = this.length * COLS;
		if (at === this.data.length) {
			const bigger = new Float64Array(this.data.length * 2);
			bigger.set(this.data);
			this.data = bigger;
		}
		this.data.set(
			[f.ms, f.lat, f.lon, f.speed, f.course, f.altitude, f.accuracy, file],
			this.length * COLS
		);
		this.length++;
	}

	get(row: number, col: Col): number {
		return this.data[row * COLS + col];
	}
}

/** Two 32-bit FNV-1a hashes over times and places, as 16 hex digits. */
function hasher() {
	let a = 0x811c9dc5;
	let b = 0xcbf29ce4;
	const view = new DataView(new ArrayBuffer(24));
	return {
		add(ms: number, lat: number, lon: number) {
			view.setFloat64(0, ms);
			view.setFloat64(8, lat);
			view.setFloat64(16, lon);
			for (let i = 0; i < 24; i++) {
				a = Math.imul(a ^ view.getUint8(i), 0x01000193);
				b = Math.imul(b ^ view.getUint8(23 - i), 0x01000193);
			}
		},
		hex: () => [a, b].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('')
	};
}

export async function assemble(files: NamedText[], now: number = Date.now()): Promise<Track> {
	const buf = new Buffer();
	const summaries: FileSummary[] = [];

	for (const [index, file] of files.entries()) {
		const before = buf.length;
		const summary: FileSummary = {
			name: file.name,
			format: null,
			error: null,
			points: 0,
			first: null,
			last: null,
			km: 0,
			skipped: {}
		};
		try {
			const parsed = await parseTrack(file.chunks(), (f) => buf.push(f, index), now);
			summary.format = parsed.format;
			summary.skipped = parsed.skipped;
		} catch (e) {
			if (!(e instanceof ImportFileError)) throw e;
			// all of a damaged file stays out, not only its end
			buf.length = before;
			summary.error = e.message;
		}
		summaries.push(summary);
	}

	const order = new Uint32Array(buf.length);
	for (let i = 0; i < order.length; i++) order[i] = i;
	order.sort((a, b) => buf.get(a, Col.ms) - buf.get(b, Col.ms) || a - b);

	// one fix per millisecond: it is the position's id
	let n = 0;
	for (const row of order) {
		if (n && buf.get(row, Col.ms) === buf.get(order[n - 1], Col.ms)) {
			const same =
				buf.get(row, Col.lat) === buf.get(order[n - 1], Col.lat) &&
				buf.get(row, Col.lon) === buf.get(order[n - 1], Col.lon);
			const why = same ? 'duplicate' : 'sameTime';
			const s = summaries[buf.get(row, Col.file)].skipped;
			s[why] = (s[why] ?? 0) + 1;
			continue;
		}
		order[n++] = row;
	}
	const kept = order.subarray(0, n);

	const between = (a: number, b: number) =>
		metres(buf.get(a, Col.lat), buf.get(a, Col.lon), buf.get(b, Col.lat), buf.get(b, Col.lon));

	const hash = hasher();
	const total: Summary = {
		files: summaries,
		points: n,
		first: n ? buf.get(kept[0], Col.ms) : null,
		last: n ? buf.get(kept[n - 1], Col.ms) : null,
		km: 0,
		bounds: null,
		derived: 0,
		key: ''
	};
	/** The previous fix of each file, for the distance the file covers. */
	const prevOf: number[] = [];
	for (let i = 0; i < n; i++) {
		const row = kept[i];
		const ms = buf.get(row, Col.ms);
		const lat = buf.get(row, Col.lat);
		const lon = buf.get(row, Col.lon);
		const file = buf.get(row, Col.file);
		const s = summaries[file];
		s.points++;
		s.first ??= ms;
		s.last = ms;
		if (prevOf[file] !== undefined) s.km += between(prevOf[file], row) / 1000;
		prevOf[file] = row;
		if (i) total.km += between(kept[i - 1], row) / 1000;
		const b = (total.bounds ??= [lon, lat, lon, lat]);
		b[0] = Math.min(b[0], lon);
		b[1] = Math.min(b[1], lat);
		b[2] = Math.max(b[2], lon);
		b[3] = Math.max(b[3], lat);
		hash.add(ms, lat, lon);
	}
	total.key = hash.hex();

	/**
	 * Speed in knots from the straight line between the fixes on both sides (one side at an
	 * end or a long gap), NaN with neither. The straight line, so that a single jump out and
	 * back reads as standing and is still recognised as a jump.
	 */
	const derive = (i: number): number => {
		const ms = buf.get(kept[i], Col.ms);
		const near = (j: number) =>
			j >= 0 && j < n && Math.abs(buf.get(kept[j], Col.ms) - ms) <= DERIVE_GAP_MS;
		const a = kept[near(i - 1) ? i - 1 : i];
		const b = kept[near(i + 1) ? i + 1 : i];
		if (a === b) return NaN;
		return (between(a, b) / ((buf.get(b, Col.ms) - buf.get(a, Col.ms)) / 1000)) * MS_TO_KNOTS;
	};
	for (let i = 0; i < n; i++)
		if (Number.isNaN(buf.get(kept[i], Col.speed)) && !Number.isNaN(derive(i))) total.derived++;

	const value = (v: number): number | null => (Number.isNaN(v) ? null : v);
	return {
		summary: total,
		batch(from) {
			const rows: ImportRow[] = [];
			for (let i = from; i < Math.min(n, from + IMPORT_BATCH); i++) {
				const row = kept[i];
				let speed = buf.get(row, Col.speed);
				let derived: 0 | 1 = 0;
				if (Number.isNaN(speed)) {
					speed = derive(i);
					if (!Number.isNaN(speed)) derived = 1;
				}
				const course = buf.get(row, Col.course);
				rows.push([
					buf.get(row, Col.ms),
					buf.get(row, Col.lat),
					buf.get(row, Col.lon),
					value(speed),
					course >= 0 && course <= 360 ? course : null,
					value(buf.get(row, Col.altitude)),
					value(buf.get(row, Col.accuracy)),
					derived
				]);
			}
			return rows;
		}
	};
}
