import { describe, it, expect } from 'vitest';
import { fileText, parseTrack, timeMs, type RawFix } from '../../../src/lib/utils/trackImport/parse';
import { assemble, DERIVE_GAP_MS } from '../../../src/lib/utils/trackImport/assemble';
import { scanJson } from '../../../src/lib/utils/trackImport/jsonScan';
import { importMapLink } from '../../../src/lib/utils/trackImport/mapLink';
import {
	csvHead,
	csvLine,
	gpxClose,
	gpxOpen,
	gpxPoint,
	type ExportRow
} from '../../../src/lib/server/deviceExport';

const NOW = Date.UTC(2026, 0, 1);
const T0 = Date.UTC(2024, 4, 1, 8, 0, 0);
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

/** The text in pieces of `size`, so every boundary inside a token is met. */
const pieces = (text: string, size = 7) =>
	async function* () {
		for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
	};

async function parse(text: string, size = 7) {
	const fixes: RawFix[] = [];
	const r = await parseTrack(pieces(text, size)(), (f) => fixes.push(f), NOW);
	return { ...r, fixes };
}

const gpx = (body: string, version = '1.1') =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="${version}" creator="t">${body}</gpx>\n`;
const pt = (s: number, lat: number, lon: number, inner = '') =>
	`<trkpt lat="${lat}" lon="${lon}"><time>${iso(s)}</time>${inner}</trkpt>`;

describe('times', () => {
	it('takes a time without a zone as UTC', () => {
		expect(timeMs('2024-05-01T08:00:00')).toBe(T0);
		expect(timeMs('2024-05-01 08:00:00')).toBe(T0);
		expect(timeMs('2024-05-01T10:00:00.000+02:00')).toBe(T0);
		expect(timeMs('2024-05-01T06:00:00-0200')).toBe(T0);
		expect(timeMs(T0 / 1000)).toBe(T0);
		expect(timeMs(String(T0))).toBe(T0);
		expect(timeMs('yesterday')).toBeNaN();
		expect(timeMs(undefined)).toBeNaN();
	});
});

describe('GPX', () => {
	it('reads tracks, segments and the Garmin extensions (m/s)', async () => {
		const r = await parse(
			gpx(
				`<metadata><time>2000-01-01T00:00:00Z</time></metadata><wpt lat="1" lon="1"/>` +
					`<trk><name><![CDATA[a <b> & c]]></name><trkseg>` +
					pt(
						0,
						10,
						20,
						`<ele>400</ele><extensions><gpxtpx:TrackPointExtension>` +
							`<gpxtpx:speed>10</gpxtpx:speed><gpxtpx:course>90</gpxtpx:course>` +
							`</gpxtpx:TrackPointExtension></extensions>`
					) +
					`</trkseg><!-- a > b --><trkseg>${pt(10, 10.001, 20)}</trkseg></trk>`
			)
		);
		expect(r.format).toBe('GPX 1.1');
		expect(r.fixes).toHaveLength(2);
		expect(r.fixes[0]).toMatchObject({ ms: T0, lat: 10, lon: 20, altitude: 400, course: 90 });
		expect(r.fixes[0].speed).toBeCloseTo(19.43844, 4);
		expect(r.fixes[1].speed).toBeNaN();
	});

	it('reads GPX 1.0 speed and course', async () => {
		const r = await parse(
			gpx(`<trk><trkseg>${pt(0, 1, 2, '<speed>1</speed><course>5</course>')}</trkseg></trk>`, '1.0')
		);
		expect(r.format).toBe('GPX 1.0');
		expect(r.fixes[0].course).toBe(5);
		expect(r.fixes[0].speed).toBeCloseTo(1.943844, 5);
	});

	it('counts points without a time and refuses a route without times', async () => {
		const r = await parse(
			gpx(`<trk><trkseg><trkpt lat="1" lon="2"/>${pt(0, 1, 2)}</trkseg></trk>`)
		);
		expect(r.skipped).toEqual({ noTime: 1 });
		await expect(parse(gpx('<rte><rtept lat="1" lon="2"></rtept></rte>'))).rejects.toThrow(
			'route without times'
		);
	});

	it('refuses a DOCTYPE', async () => {
		const bomb = '<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx></gpx>';
		await expect(parse(bomb)).rejects.toThrow('DOCTYPE');
	});

	it('refuses a file cut off anywhere', async () => {
		const whole = gpx(`<trk><trkseg>${pt(0, 1, 2)}${pt(5, 1, 2)}</trkseg></trk>`);
		for (const at of [30, 80, whole.length - 30, whole.length - 4])
			await expect(parse(whole.slice(0, at))).rejects.toThrow('cut off');
	});

	it('refuses other files', async () => {
		await expect(parse('')).rejects.toThrow('empty');
		await expect(parse('<kml></kml>')).rejects.toThrow('Not a GPX');
		await expect(parse('PK\u0003\u0004 something')).rejects.toThrow('Not a GPX');
		await expect(parse('time,lat\n1,2\n')).rejects.toThrow('Not a GPX');
	});
});

describe('values that cannot be', () => {
	it('are skipped and counted', async () => {
		const rows = [
			`${iso(0)},1,2`,
			`${iso(1)},91,2`,
			`${iso(2)},1,181`,
			`${iso(3)},0,0`,
			`1989-12-31T23:59:59Z,1,2`,
			`2027-01-01T00:00:00Z,1,2`,
			`,1,2`
		].map((r) => `${r},,,,`);
		const r = await parse(csvHead() + rows.join('\n') + '\n');
		expect(r.fixes).toHaveLength(1);
		expect(r.skipped).toEqual({ place: 2, zero: 1, time: 2, noTime: 1 });
	});

	it('refuses a CSV cut off in its last line', async () => {
		await expect(parse(`${csvHead()}${iso(0)},1,2,,,,\n${iso(1)},1`)).rejects.toThrow('cut off');
	});
});

describe('GeoJSON', () => {
	const line = {
		type: 'Feature',
		properties: { coordTimes: [iso(0), iso(5)] },
		geometry: {
			type: 'LineString',
			coordinates: [
				[20, 10, 400],
				[20.001, 10]
			]
		}
	};

	it('reads a line with coordTimes, alone or in a collection', async () => {
		for (const doc of [line, { type: 'FeatureCollection', features: [line] }]) {
			const r = await parse(JSON.stringify(doc));
			expect(r.format).toBe('GeoJSON');
			expect(r.fixes.map((f) => [f.ms, f.lat, f.lon])).toEqual([
				[T0, 10, 20],
				[T0 + 5000, 10, 20.001]
			]);
			expect(r.fixes[0].altitude).toBe(400);
		}
	});

	it('reads points with a time property', async () => {
		const features = [{ time: iso(0) }, { timestamp: T0 / 1000 + 1 }, {}].map((properties) => ({
			type: 'Feature',
			properties,
			geometry: { type: 'Point', coordinates: [20, 10] }
		}));
		const r = await parse(JSON.stringify({ type: 'FeatureCollection', features }, null, 2));
		expect(r.fixes).toHaveLength(2);
		expect(r.skipped).toEqual({ noTime: 1 });
	});

	it('refuses lines without times and damaged files', async () => {
		const bare = { ...line, properties: {} };
		await expect(parse(JSON.stringify(bare))).rejects.toThrow('no times');
		const whole = JSON.stringify({ type: 'FeatureCollection', features: [line] });
		for (const at of [5, 40, whole.length - 1])
			await expect(parse(whole.slice(0, at))).rejects.toThrow('cut off');
		await expect(parse('{"a": 1}')).rejects.toThrow('Not a GPX');
	});
});

describe('Google', () => {
	it('reads Records.json, with either kind of timestamp', async () => {
		const r = await parse(
			JSON.stringify({
				locations: [
					{
						latitudeE7: 100000000,
						longitudeE7: 200000000,
						timestamp: iso(0),
						velocity: 10,
						heading: 45,
						accuracy: 12,
						activity: [{ note: 'brackets ] } in "text"' }]
					},
					{ latitudeE7: 100000100, longitudeE7: 200000000, timestampMs: String(T0 + 1000) }
				]
			})
		);
		expect(r.format).toBe('Google Records');
		expect(r.fixes).toHaveLength(2);
		expect(r.fixes[0]).toMatchObject({ ms: T0, lat: 10, lon: 20, course: 45, accuracy: 12 });
		expect(r.fixes[0].speed).toBeCloseTo(19.43844, 4);
		expect(r.fixes[1].ms).toBe(T0 + 1000);
	});

	it('reads the phone Timeline: paths and raw positions', async () => {
		const r = await parse(
			JSON.stringify({
				semanticSegments: [
					{ startTime: iso(0), timelinePath: [{ point: '10.5°, 20.5°', time: iso(0) }] },
					{ startTime: iso(60), visit: {} }
				],
				rawSignals: [
					{ wifiScan: {} },
					{
						position: {
							LatLng: '10.6°, 20.6°',
							timestamp: iso(30),
							accuracyMeters: 8,
							altitudeMeters: 300,
							speedMetersPerSecond: 0
						}
					}
				],
				userLocationProfile: { frequentPlaces: [] }
			})
		);
		expect(r.format).toBe('Google Timeline');
		expect(r.fixes.map((f) => [f.lat, f.lon])).toEqual([
			[10.5, 20.5],
			[10.6, 20.6]
		]);
		expect(r.fixes[1]).toMatchObject({ speed: 0, accuracy: 8, altitude: 300 });
	});

	it('reads the iPhone list with minute offsets', async () => {
		const r = await parse(
			JSON.stringify([
				{
					startTime: iso(0),
					timelinePath: [{ point: 'geo:10.5,20.5', durationMinutesOffsetFromStartTime: '2' }]
				}
			])
		);
		expect(r.fixes[0]).toMatchObject({ ms: T0 + 120_000, lat: 10.5, lon: 20.5 });
	});

	it('streams the named arrays and returns the rest, whatever the chunks', async () => {
		const doc = { type: 'x', features: [{ a: 'q"]\\' }, 2, [3]], n: { features: [9] } };
		for (const size of [1, 3, 1000]) {
			const items: unknown[] = [];
			const rest = await scanJson(pieces(JSON.stringify(doc), size)(), ['features'], (_k, v) =>
				items.push(v)
			);
			expect(items).toEqual(doc.features);
			expect(rest).toEqual({ type: 'x', n: doc.n });
		}
	});
});

describe('encodings', () => {
	const read = async (bytes: Uint8Array) => {
		let out = '';
		const stream = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(bytes);
				c.close();
			}
		});
		for await (const t of fileText(stream)) out += t;
		return out;
	};

	it('reads UTF-16 and a declared Latin-1, refuses anything else that is not UTF-8', async () => {
		const utf16 = new Uint8Array([0xff, 0xfe, 0x7b, 0, 0x7d, 0]);
		expect(await read(utf16)).toBe('{}');
		const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>ü</a>', 'latin1');
		expect(await read(new Uint8Array(latin))).toContain('<a>ü</a>');
		await expect(read(new Uint8Array([0x7b, 0xfc, 0x7d]))).rejects.toThrow('Not a GPX');
	});
});

describe('all files together', () => {
	const file = (name: string, text: string) => ({ name, chunks: pieces(text, 100) });
	const track = (points: [number, number, number][]) =>
		gpx(`<trk><trkseg>${points.map((p) => pt(...p)).join('')}</trkseg></trk>`);

	it('sorts by time, keeps one fix per instant and counts the rest per file', async () => {
		const t = await assemble(
			[
				file('b', track([[20, 10.002, 20], [0, 10, 20]])),
				file(
					'a',
					track([
						[10, 10.001, 20],
						[20, 10.002, 20],
						[0, 11, 20]
					])
				),
				file('broken', '<gpx><trk>')
			],
			NOW
		);
		const [b, a, broken] = t.summary.files;
		expect(t.summary.points).toBe(3);
		expect(t.batch(0).map((r) => r[0])).toEqual([T0, T0 + 10_000, T0 + 20_000]);
		expect([b.points, a.points]).toEqual([2, 1]);
		expect(a.skipped).toEqual({ duplicate: 1, sameTime: 1 });
		expect(broken.error).toContain('cut off');
		expect(t.summary.km).toBeCloseTo(0.222, 2);
		expect(t.summary.bounds).toEqual([20, 10, 20, 10.002]);
	});

	it('works out a missing speed from the neighbours and says so', async () => {
		// 0.001 degrees of latitude = 111.2 m in 10 s = 21.6 kn
		const t = await assemble(
			[
				file(
					'a',
					track([
						[0, 10, 20],
						[10, 10.001, 20],
						[20, 10.002, 20]
					])
				)
			],
			NOW
		);
		expect(t.batch(0).map((r) => r[7])).toEqual([1, 1, 1]);
		for (const r of t.batch(0)) expect(r[3]).toBeCloseTo(21.6, 1);
		expect(t.summary.derived).toBe(3);
	});

	it('leaves the speed empty without a neighbour near enough', async () => {
		const gap = DERIVE_GAP_MS / 1000 + 1;
		const t = await assemble([file('a', track([[0, 10, 20], [gap, 11, 20]]))], NOW);
		expect(t.batch(0).map((r) => [r[3], r[7]])).toEqual([
			[null, 0],
			[null, 0]
		]);
		expect(t.summary.derived).toBe(0);
	});

	it('reads a single jump out and back as standing, which the despiker then sees', async () => {
		const t = await assemble(
			[
				file(
					'a',
					track([
						[0, 10, 20],
						[10, 10.05, 20],
						[20, 10, 20]
					])
				)
			],
			NOW
		);
		expect(t.batch(0)[1][3]).toBeCloseTo(0, 5);
	});

	it('names the same files the same way', async () => {
		const one = track([[0, 10, 20]]);
		const key = async (text: string) => (await assemble([file('x', text)], NOW)).summary.key;
		expect(await key(one)).toBe(await key(one));
		expect(await key(one)).toMatch(/^[0-9a-f]{16}$/);
		expect(await key(track([[1, 10, 20]]))).not.toBe(await key(one));
	});

	it('takes nothing from a damaged file, not even its good start', async () => {
		const whole = track([[0, 10, 20], [5, 10, 20]]);
		const t = await assemble([file('a', whole.slice(0, -20))], NOW);
		expect(t.summary.points).toBe(0);
		expect(t.summary.bounds).toBeNull();
	});
});

describe('round trip with the export', () => {
	const rows: ExportRow[] = [
		{
			fixtime: '2024-05-01 08:00:00',
			lat: 10.1234567,
			lon: 20.7654321,
			speed: 12.5,
			course: 271.5,
			altitude: -3.5,
			accuracy: 4
		},
		{
			fixtime: '2024-05-01 08:00:07.25',
			lat: -10,
			lon: -20,
			speed: 0,
			course: 0,
			altitude: null,
			accuracy: null
		}
	];
	const files = {
		gpx: gpxOpen('s', 1) + rows.map(gpxPoint).join('') + gpxClose(),
		csv: csvHead() + rows.map((r) => csvLine(r) + '\n').join('')
	};

	it.each(Object.entries(files))('gives the same fixes from %s', async (_format, text) => {
		const t = await assemble([{ name: 'x', chunks: pieces(text, 11) }], NOW);
		const back = t.batch(0);
		expect(back).toHaveLength(rows.length);
		rows.forEach((r, i) => {
			const [ms, lat, lon, speed, course, altitude, accuracy, derived] = back[i];
			expect(ms).toBe(timeMs(r.fixtime));
			expect([lat, lon, course, altitude, accuracy, derived]).toEqual([
				r.lat,
				r.lon,
				r.course,
				r.altitude,
				r.accuracy,
				0
			]);
			// the export rounds km/h to two decimals
			expect(Math.abs((speed as number) - (r.speed as number))).toBeLessThan(0.003);
		});
	});
});

describe('map link', () => {
	it('frames the extent over the whole time span', () => {
		const url = new URL(
			importMapLink(
				{ serverId: 'osmand', deviceId: 7 },
				{ first: T0, last: T0 + 60_000, bounds: [20, 10, 21, 10.5] },
				{ width: 390, height: 780 }
			),
			'http://x'
		);
		expect(url.pathname).toBe('/map');
		expect(url.searchParams.get('device')).toBe('osmand:7');
		expect(url.searchParams.get('period')).toBe(
			'2024-05-01T07:59:59.000Z/2024-05-01T08:01:01.000Z'
		);
		expect(Number(url.searchParams.get('longitude'))).toBe(20.5);
		expect(Number(url.searchParams.get('zoom'))).toBeGreaterThan(7);
		expect(Number(url.searchParams.get('zoom'))).toBeLessThan(9);
	});
});
