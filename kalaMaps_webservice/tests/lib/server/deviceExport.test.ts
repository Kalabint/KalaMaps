import { describe, it, expect, vi, beforeEach } from 'vitest';

// The reads are driven over a fake kmQuery: each window is a boundary query and a row
// query, answered from a script. The formatters are pure and asserted directly. The SQL
// against a database is measured by hand, not here.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));
vi.mock('$lib/server/devicePoints', () => ({ devicePoints: vi.fn() }));

import { readFileSync } from 'node:fs';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { devicePoints } from '$lib/server/devicePoints';
import {
	exportFigures,
	exportRow,
	fileStream,
	isoUtc,
	gpxOpen,
	gpxPoint,
	gpxClose,
	readPositions,
	streamDeviceGpx,
	streamDriveGpx,
	WINDOW_ROWS,
	WINDOW_ROWS_ATTRIBUTES
} from '../../../src/lib/server/deviceExport';

const queryMock = vi.mocked(kmQuery);

type Reply = { rows: Record<string, unknown>[] };
let calls: { sql: string; params: unknown[] | undefined }[];

function script(...replies: Reply[]) {
	calls = [];
	const queue = [...replies];
	queryMock.mockImplementation((async (sql: string, params?: unknown[]) => {
		calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
		return queue.shift() ?? { rows: [] };
	}) as never);
}

/** A window's boundary: where the next one starts, null for the last. */
const next = (at: string | null): Reply => ({ rows: [{ next: at }] });
/** No pruned row at all: nothing is missing. */
const NOTHING_MISSING: Reply = { rows: [{ raw: null, first: null, last: null }] };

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
	queryMock.mockReset();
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

	it('GPX: a valid 1.1 document, one trkpt per fix, speed in m/s', () => {
		const gpx =
			gpxOpen('srv:7') +
			gpxPoint(exportRow(row('2026-08-03 12:00:00.000'))) +
			gpxPoint(exportRow(row('2026-08-03 12:01:00.000', { altitude: null }))) +
			gpxClose();
		expect(gpx.startsWith('<?xml version="1.0"')).toBe(true);
		expect(gpx).toContain('<gpx version="1.1"');
		expect(gpx).toContain('<trkpt lat="47.37" lon="8.54">');
		expect(gpx).toContain('<time>2026-08-03T12:00:00.000Z</time>');
		// 5 knots in m/s, what OsmAnd and Garmin's extension read
		expect(gpx).toContain('<speed>2.5722</speed>');
		expect(gpx).toContain('<course>90</course>');
		expect(gpx).toContain('<ele>412.5</ele>');
		// the row without altitude carries no <ele>
		expect(gpx.split('<ele>')).toHaveLength(2);
		expect(gpx.trimEnd().endsWith('</gpx>')).toBe(true);
	});

	it('GPX: the track name is XML-escaped', () => {
		expect(gpxOpen('a<&>"\u0001b')).toContain('<name>a&lt;&amp;&gt;&quot;b</name>');
		expect(gpxOpen(null)).not.toContain('<name>');
	});

	it.each([
		['times', '<time>'],
		['speed', '<speed>'],
		['speed', '<course>'],
		['speed', '<accuracy'],
		['height', '<ele>']
	])('GPX: without %s there is no %s, the rest stays', (part, tag) => {
		const all = { times: true, speed: true, height: true, other: false };
		const r = exportRow(row('2026-08-03 12:00:00.000'));
		const without = gpxPoint(r, { ...all, [part]: false });
		expect(gpxPoint(r)).toContain(tag);
		expect(without).not.toContain(tag);
		expect(without).toContain('<trkpt lat="47.37" lon="8.54">');
		expect(without.match(/<(time|speed|ele)>/g)).toHaveLength(2);
	});

	it('GPX: a missing value is left out, never written as 0', () => {
		const bare = { speed: null, course: null, altitude: null, accuracy: null };
		expect(gpxPoint(exportRow(row('2026-08-03 12:00:00.000', bare)))).toBe(
			'<trkpt lat="47.37" lon="8.54"><time>2026-08-03T12:00:00.000Z</time></trkpt>\n'
		);
	});

	const other = (attributes: string | null) =>
		gpxPoint(
			{ ...exportRow(row('2026-08-03 12:00:00.000')), attributes },
			{ times: false, speed: false, height: false, other: true }
		);
	const BARE = '<trkpt lat="47.37" lon="8.54"></trkpt>\n';
	const holding = (inner: string) =>
		`<trkpt lat="47.37" lon="8.54"><extensions>${inner}</extensions></trkpt>\n`;

	it('GPX: other values, the engine channels first and under one name each', () => {
		expect(other('{"power":12.6,"rpm":900,"io36":1800,"coolantTemp":80,"io32":null}')).toBe(
			holding('<rpm>1800</rpm><coolant>80</coolant><power>12.6</power>')
		);
	});

	it('GPX: other values are made fit for XML, and take no element’s place', () => {
		const stored = {
			'a b:c': '<&>',
			'1st': false,
			speed: 1,
			time: 2,
			ele: 3,
			trkpt: 4,
			list: [1],
			map: {},
			gone: null
		};
		expect(other(JSON.stringify(stored))).toBe(
			holding('<a_b_c type="string">&lt;&amp;&gt;</a_b_c><_1st>false</_1st>')
		);
		expect(other('{"iButton":12345678901234567890}')).toBe(
			holding('<iButton type="string">12345678901234567890</iButton>')
		);
	});

	it.each([null, '', '{"rpm":', '[1]', '7'])('GPX: attributes %s add nothing', (text) => {
		expect(other(text)).toBe(BARE);
	});
});

describe('readPositions', () => {
	const collect = async (opts?: Parameters<typeof readPositions>[2]) => {
		const times: string[] = [];
		for await (const rows of readPositions('srv', 7, opts)) {
			times.push(...rows.map((r) => r.fixtime));
		}
		return times;
	};

	it('walks the time window by window, each starting where the one before ends', async () => {
		script(
			next('2026-08-03 12:00:00'),
			{ rows: [row('2026-08-01 00:00:00')] },
			next('2026-08-05 00:00:00'),
			{ rows: [] },
			next(null),
			{ rows: [row('2026-08-06 00:00:00')] }
		);
		expect(await collect()).toEqual(['2026-08-01 00:00:00', '2026-08-06 00:00:00']);
		expect(calls).toHaveLength(6);
		expect(calls[0].params).toEqual(['srv', 7, '-infinity']);
		// a window is half open: its end is the next one's start
		expect(calls[1].sql).toContain('AND fixtime < $4');
		expect(calls[1].params).toEqual(['srv', 7, '-infinity', '2026-08-03 12:00:00']);
		expect(calls[2].params).toEqual(['srv', 7, '2026-08-03 12:00:00']);
		expect(calls[5].sql).not.toContain('fixtime <');
		expect(calls[0].sql.match(new RegExp(`OFFSET ${WINDOW_ROWS} `, 'g'))).toHaveLength(2);
	});

	it('takes both tables, without GPS errors and nothing twice', async () => {
		script(next(null), { rows: [] });
		await collect();
		const { sql } = calls[1];
		expect(sql).toContain('FROM km_positions WHERE server_id = $1 AND deviceid = $2');
		expect(sql).toContain('is_spike IS NOT TRUE');
		expect(sql).toContain('FROM km_pruned p');
		// the kept rows are matched by one read of the window's raw ids, not row by row
		expect(sql).toContain('p.id NOT IN (SELECT r.id FROM km_positions r WHERE server_id = $1');
		expect(sql).not.toContain('r.id = p.id');
		expect(sql).toContain('ORDER BY w.fixtime, w.error, w.id');
	});

	it('thinned: km_pruned alone', async () => {
		script(next(null), { rows: [] });
		await collect({ thinned: true });
		expect(calls.map((c) => c.sql).join(' ')).not.toContain('km_positions');
	});
});

describe('streamDeviceGpx', () => {
	const run = async (thinned: boolean, ...replies: Reply[]) => {
		script(...replies);
		let file = '';
		await streamDeviceGpx('srv', 7, 'A device', thinned, (c) => {
			file += c;
		});
		return file;
	};

	it("reads the probes' raw rows in one go", async () => {
		const ends = { raw: '2026-08-01', first: '2026-08-01', last: '2026-08-02' };
		await run(true, { rows: [ends] }, { rows: [] }, next(null), { rows: [] });
		expect(calls[1].sql).toContain('a.id NOT IN (SELECT r.id FROM km_positions r');
		expect(calls[1].sql).toContain('r.id = ANY(ARRAY(SELECT id FROM a))');
		expect(calls[1].sql).not.toContain('r.id = a.id');
	});

	it('says what it holds, and carries the other values', async () => {
		const file = await run(false, NOTHING_MISSING, next(null), {
			rows: [row('2026-08-03 12:00:00', { attributes: '{"odometer":5}' })]
		});
		expect(file).toContain(
			'<metadata><desc>All stored positions, GPS errors included.</desc></metadata><trk>'
		);
		expect(file).toContain('<name>A device</name>');
		expect(file).toContain('<odometer>5</odometer>');
		expect(calls[1].sql).toContain(`OFFSET ${WINDOW_ROWS_ATTRIBUTES} `);
		expect(file.endsWith(gpxClose())).toBe(true);
	});

	it('a row marked as GPS error is in "All positions" and in no other export', async () => {
		const replies = () => [next(null), { rows: [] }];
		const marked = () => calls.filter((c) => c.sql.includes('is_spike IS NOT TRUE'));
		const read = () => calls.find((c) => c.sql.includes('ORDER BY w.fixtime'))!.sql;

		await run(false, NOTHING_MISSING, ...replies());
		expect(read()).toContain('FROM km_positions WHERE');
		expect(marked()).toEqual([]);
		// (0, 0) is no position in any export
		expect(read()).toContain('NOT (lat = 0 AND lon = 0)');

		await run(true, NOTHING_MISSING, ...replies());
		expect(read()).not.toContain('km_positions WHERE');

		script(...replies());
		await streamDriveGpx(
			'srv',
			7,
			new Date(0),
			new Date(1),
			null,
			{ times: true, speed: true, height: true, other: false },
			() => {}
		);
		expect(read()).toContain('is_spike IS NOT TRUE');
	});

	it('names the time without raw positions', async () => {
		const file = await run(
			true,
			{ rows: [{ raw: 'x', first: 'a', last: 'b' }] },
			{ rows: [{ after: null, before: '2024-03-12 08:00:00' }] },
			next(null),
			{ rows: [] }
		);
		expect(file).toContain(
			'<desc>Thinned positions. Before 12.03.2024 only thinned positions are stored: ' +
				'there the points lie further apart.</desc>'
		);
	});
});

describe('exportFigures', () => {
	const ref = { serverId: 'srv', deviceId: 7 };
	const points = () =>
		vi.mocked(devicePoints).mockResolvedValue(
			new Map([
				[
					'srv:7',
					{ raw: { n: 1000, kind: 'estimate' }, kept: { n: 90, kind: 'exact' } }
				]
			])
		);

	it('everything there: the raw rows are all positions, no gap', async () => {
		points();
		script({ rows: [{ raw: 'x', first: 'x', last: 'x' }] }, { rows: [] });
		expect(await exportFigures(ref, [ref])).toEqual({
			all: { n: 1000, kind: 'estimate' },
			thinned: { n: 90, kind: 'exact' },
			gaps: []
		});
		expect(calls).toHaveLength(2);
	});

	it('adds the thinned rows that stand in, stretch by stretch', async () => {
		points();
		script(
			{ rows: [{ raw: 'x', first: 'x', last: 'x' }] },
			{
				rows: [
					{ after: null, before: '2024-03-12 00:00:00' },
					{ after: '2025-01-02 00:00:00', before: '2025-02-01 00:00:00' }
				]
			},
			{ rows: [{ n: '40' }] }
		);
		expect(await exportFigures(ref, [ref])).toMatchObject({
			all: { n: 1040, kind: 'estimate' },
			gaps: [
				{ from: null, to: '2024-03-12T00:00:00Z' },
				{ from: '2025-01-02T00:00:00Z', to: '2025-02-01T00:00:00Z' }
			]
		});
		expect(calls[2].params?.slice(2)).toEqual([
			['-infinity', '2025-01-02 00:00:00'],
			['2024-03-12 00:00:00', '2025-02-01 00:00:00']
		]);
	});

	it('no raw row left: only thinned positions', async () => {
		points();
		script({ rows: [{ raw: null, first: 'a', last: 'b' }] }, { rows: [{ n: '90' }] });
		expect((await exportFigures(ref, [ref])).gaps).toEqual([{ from: null, to: null }]);
	});
});

describe('fileStream', () => {
	const settled = () => new Promise((r) => setTimeout(r, 0));

	it('writes only as fast as the client reads', async () => {
		let written = 0;
		const reader = fileStream(async (write) => {
			for (let i = 0; i < 5; i++) {
				await write(`${i}`);
				written++;
			}
		}).getReader();
		await settled();
		expect(written).toBe(0);
		let file = '';
		for (let i = 0; ; i++) {
			const { done, value } = await reader.read();
			if (done) break;
			file += new TextDecoder().decode(value);
			await settled();
			// at most one piece waits in the stream
			expect(written).toBeLessThanOrEqual(i + 1);
		}
		expect(file).toBe('01234');
	});

	it('stops reading when the client goes away', async () => {
		let written = 0;
		let ended: unknown;
		const reader = fileStream(async (write) => {
			try {
				for (;;) {
					await write('x');
					written++;
				}
			} catch (e) {
				ended = e;
				throw e;
			}
		}).getReader();
		await reader.read();
		await reader.cancel();
		await settled();
		expect(ended).toBeInstanceOf(Error);
		expect(written).toBeLessThanOrEqual(2);
	});

	it('a failed read fails the download', async () => {
		const body = fileStream(async () => {
			throw new Error('gone wrong');
		});
		await expect(new Response(body).text()).rejects.toThrow('gone wrong');
	});
});

describe('streamDriveGpx', () => {
	const ALL = { times: true, speed: true, height: true, other: true };
	const from = new Date('2026-08-03T12:00:00Z');
	const to = new Date('2026-08-03T13:00:00Z');
	/** The file loader/tests/test_track_parse.py reads back; the two tests hold one contract. */
	it('writes the file the import reads back', async () => {
		script(
			next(null),
			{
				rows: [
					row('2026-08-03 12:00:00'),
					row('2026-08-03 12:00:01.289', {
						lat: '47.3712345',
						lon: '8.5412345',
						speed: '27.5',
						course: '271.5',
						altitude: '-3.25'
					}),
					row('2026-08-03 12:00:02.5', {
						speed: null,
						course: null,
						altitude: null,
						accuracy: null
					}),
					row('2026-08-03 12:00:03', { speed: '0', course: '0', altitude: '0' }),
					row('2026-08-03 12:00:04', {
						attributes: '{"io36":1800,"odometer":123456,"ignition":true,"speed":99,"time":1,"driverUniqueId":"0042"}'
					})
				]
			}
		);
		let file = '';
		await streamDriveGpx('srv', 7, from, to, 'Trial <cart> & co', ALL, (c) => {
			file += c;
		});
		expect(file).toBe(readFileSync('tests/lib/server/drive.gpx', 'utf8'));
	});

	it('reads the window, both ends included', async () => {
		script(next(null), { rows: [] });
		let file = '';
		await streamDriveGpx('srv', 7, from, to, null, ALL, (c) => {
			file += c;
		});
		expect(calls[1].sql).toContain('fixtime >= $3::timestamp AND fixtime <= $4');
		expect(calls[1].params).toEqual([
			'srv',
			7,
			'2026-08-03 12:00:00.000',
			'2026-08-03 13:00:00.000'
		]);
		expect(file).toBe(gpxOpen(null) + gpxClose());
	});
});
