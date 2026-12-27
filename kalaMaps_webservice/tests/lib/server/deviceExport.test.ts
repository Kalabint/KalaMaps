import { describe, it, expect, vi, beforeEach } from 'vitest';

// The stream is driven over a fake transaction client (the osmand.test.ts pattern):
// DECLARE, then FETCH batches answered from a script. The formatters are pure and
// asserted directly: time order, GPX 1.1 shape, CSV header + rows.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmTransaction: vi.fn() }));

import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import {
	exportRow,
	isoUtc,
	gpxOpen,
	gpxPoint,
	gpxClose,
	csvHead,
	csvLine,
	streamPrunedExport
} from '../../../src/lib/server/deviceExport';

const txMock = vi.mocked(kmTransaction);

type Reply = { rows: Record<string, unknown>[]; rowCount?: number };
let calls: { sql: string; params: unknown[] | undefined }[];

function script(...replies: Reply[]) {
	calls = [];
	const queue = [...replies];
	txMock.mockImplementation(async (fn) => {
		const client = {
			query: async (sql: string, params?: unknown[]) => {
				calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
				return queue.shift() ?? { rows: [], rowCount: 0 };
			}
		};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return fn(client as any);
	});
}

/** A km_pruned row as SQL would return it: fixtime text, numerics as strings. */
const row = (fixtime: string, over: Record<string, unknown> = {}) => ({
	fixtime,
	lat: '47.37',
	lon: '8.54',
	speed: '5',
	course: '90',
	altitude: '412.5',
	accuracy: '3',
	...over
});

beforeEach(() => {
	txMock.mockReset();
});

describe('row formatting', () => {
	it('isoUtc reads the naive UTC text as UTC', () => {
		expect(isoUtc('2026-08-03 12:34:56.789')).toBe('2026-08-03T12:34:56.789Z');
	});

	it('exportRow converts the SQL text and numerics, keeps nulls null', () => {
		expect(exportRow(row('2026-08-03 12:00:00.000'))).toEqual({
			fixtime: '2026-08-03 12:00:00.000',
			lat: 47.37,
			lon: 8.54,
			speed: 5,
			course: 90,
			altitude: 412.5,
			accuracy: 3
		});
		expect(exportRow(row('x', { speed: null, course: null, altitude: null, accuracy: null }))).toEqual(
			{
				fixtime: 'x',
				lat: 47.37,
				lon: 8.54,
				speed: null,
				course: null,
				altitude: null,
				accuracy: null
			}
		);
	});

	it('GPX: a valid 1.1 document, one trkpt per fix, speed in km/h', () => {
		const gpx =
			gpxOpen('srv', 7) +
			gpxPoint(exportRow(row('2026-08-03 12:00:00.000'))) +
			gpxPoint(exportRow(row('2026-08-03 12:01:00.000', { altitude: null }))) +
			gpxClose();
		expect(gpx.startsWith('<?xml version="1.0"')).toBe(true);
		expect(gpx).toContain('<gpx version="1.1"');
		expect(gpx).toContain('<trkpt lat="47.37" lon="8.54">');
		expect(gpx).toContain('<time>2026-08-03T12:00:00.000Z</time>');
		// 5 knots -> 9.26 km/h, the unit the app shows
		expect(gpx).toContain('<speed unit="km/h">9.26</speed>');
		expect(gpx).toContain('<course>90</course>');
		expect(gpx).toContain('<ele>412.5</ele>');
		// the row without altitude carries no <ele>
		expect(gpx.split('<ele>')).toHaveLength(2);
		expect(gpx.trimEnd().endsWith('</gpx>')).toBe(true);
	});

	it('GPX: the track name is XML-escaped', () => {
		expect(gpxOpen('a&b', 1)).toContain('<name>a&amp;b:1</name>');
	});

	it('CSV: header then one row per fix, empty fields for nulls', () => {
		expect(csvHead()).toBe('fixtime,lat,lon,speed_kmh,course,altitude_m,accuracy_m\n');
		expect(csvLine(exportRow(row('2026-08-03 12:00:00.000')))).toBe(
			'2026-08-03T12:00:00.000Z,47.37,8.54,9.26,90,412.5,3'
		);
		expect(
			csvLine(exportRow(row('2026-08-03 12:00:00.000', { speed: null, course: null })))
		).toBe('2026-08-03T12:00:00.000Z,47.37,8.54,,,412.5,3');
	});
});

describe('streamPrunedExport', () => {
	it('streams in fixtime order: one header, the batches in order, the footer', async () => {
		// A full batch, then a short one (the loop stops after a short batch).
		const full = Array.from({ length: 10000 }, (_, i) =>
			row(`2026-08-03 ${String(Math.floor(i / 3600)).padStart(2, '0')}:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000`)
		);
		script(
			{ rows: [], rowCount: 0 }, // DECLARE
			{ rows: full },
			{
				rows: [
					row('2026-08-04 03:00:00.000'),
					row('2026-08-04 04:00:00.000')
				] // short batch: stop after it
			}
		);
		const chunks: string[] = [];
		await streamPrunedExport('srv', 7, 'gpx', (c) => {
			chunks.push(c);
		});

		// The read: a cursor over km_pruned ordered by fixtime, (0,0) excluded.
		expect(calls[0].sql).toContain('DECLARE ex CURSOR FOR');
		expect(calls[0].sql).toContain('FROM km_pruned');
		expect(calls[0].sql).toContain('ORDER BY fixtime');
		expect(calls[0].sql).toContain('AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)');
		expect(calls[0].params).toEqual(['srv', 7]);

		// The file: header first, batches in the cursor's order (the times ascend),
		// the last batch's rows last, footer last.
		const times = (chunks.join('').match(/<time>[^<]+<\/time>/g) ?? []).map((m) =>
			m.replace(/<time>|<\/time>/g, '')
		);
		expect(times).toHaveLength(10002);
		expect(times.slice(-2)).toEqual(['2026-08-04T03:00:00.000Z', '2026-08-04T04:00:00.000Z']);
		expect([...times].sort()).toEqual(times); // ascending: time order preserved
		expect(chunks[0].startsWith('<?xml')).toBe(true);
		expect(chunks[chunks.length - 1]).toBe(gpxClose());
		expect(txMock).toHaveBeenCalledTimes(1);
	});

	it('CSV: header chunk, row chunks, no footer', async () => {
		script({ rows: [], rowCount: 0 }, { rows: [row('2026-08-03 12:00:00.000')] });
		const chunks: string[] = [];
		await streamPrunedExport('srv', 7, 'csv', (c) => {
			chunks.push(c);
		});
		expect(chunks[0]).toBe(csvHead());
		expect(chunks[1]).toContain('2026-08-03T12:00:00.000Z,47.37,8.54,9.26,90,412.5,3');
	});

	it('CSV: every row ends its line, across batches too', async () => {
		const two = [row('2026-08-03 12:00:00.000'), row('2026-08-03 12:00:01.000')];
		script({ rows: [], rowCount: 0 }, { rows: two });
		let file = '';
		await streamPrunedExport('srv', 7, 'csv', (c) => {
			file += c;
		});
		expect(file.split('\n')).toHaveLength(4); // header, two rows, the end
	});

	it('streams in batches: never one chunk per row, and the loop stops at a short batch', async () => {
		// A full batch (10000) keeps the loop going; the next short one ends it.
		const big = Array.from({ length: 10000 }, (_, i) => row(`2026-08-03 12:00:${String(i).padStart(2, '0')}.000`));
		script({ rows: [], rowCount: 0 }, { rows: big }, { rows: [row('2026-08-03 13:00:00.000')] });
		const chunks: string[] = [];
		await streamPrunedExport('srv', 7, 'csv', (c) => {
			chunks.push(c);
		});
		// header + full batch + short batch: 3 writes, no fourth FETCH after a short batch
		expect(chunks).toHaveLength(3);
		expect(calls.filter((c) => c.sql.startsWith('FETCH'))).toHaveLength(2);
	});
});