import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { long, plain } = vi.hoisted(() => ({ long: vi.fn(), plain: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: long, kmQuery: plain }));

import { queryKeptTrips, queryTripRows } from '$lib/server/storage/keptTrips';
import { PULSE_TRIPS_SQL } from '$lib/server/storage/pulse';
import { KEEP_BYTES, forgetKept, keep } from '$lib/server/cache/closedHistory';

const at = (iso: string) => Date.parse(iso);
const text = (iso: string) => iso.replace('T', ' ').replace('Z', '');
const drive = (start: string, end: string) => ({
	day: start.slice(0, 10),
	started_at: at(start),
	ended_at: at(end),
	duration_s: (at(end) - at(start)) / 1000,
	distance_m: 1000,
	max_kmh: 50,
	start_lat: 1,
	start_lon: 2,
	end_lat: 3,
	end_lon: 4
});
/** The second one runs over midnight, so the day after it is cut where the next run starts. */
const DRIVES = [
	drive('2026-03-01T08:00:00Z', '2026-03-01T09:00:00Z'),
	drive('2026-03-01T23:50:00Z', '2026-03-02T00:30:00Z'),
	drive('2026-03-02T07:00:00Z', '2026-03-02T07:30:00Z'),
	drive('2026-03-03T07:00:00Z', '2026-03-03T07:30:00Z')
];
/** The window's start and the first run of each later day, with the row before it. */
const PARTS = [
	{ at: '2026-03-01 00:00:00', ms: at('2026-03-01T00:00:00Z'), prev: null, prev_ms: null },
	...[
		['2026-03-02T07:00:00Z', '2026-03-02T00:30:00Z'],
		['2026-03-03T07:00:00Z', '2026-03-02T07:30:00Z']
	].map(([cut, prev]) => ({ at: text(cut), ms: at(cut), prev: text(prev), prev_ms: at(prev) }))
];
const CUTS = PARTS.slice(1);
/** How many rows each part holds, as the database would count them. */
let counts: number[];
const FROM = new Date('2026-03-01T00:00:00Z');
const TO = new Date('2026-03-04T00:00:00Z');
const ms = (s: string) => at(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);

/** The windows of the drive statements run so far. */
const reads = () =>
	long.mock.calls
		.filter(([sql]) => sql === PULSE_TRIPS_SQL)
		.map(([, p]) => [p[3], p[4]] as [string, string]);
const starts = async () => (await queryTripRows('s', 1, FROM, TO)).map((t) => t.started_at);

beforeEach(() => {
	forgetKept();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-04-01T00:00:00Z'));
	plain.mockReset().mockResolvedValue({ rows: [] });
	counts = [10, 10, 0];
	long.mockReset().mockImplementation(async (sql: string, p: unknown[]) => {
		if (sql !== PULSE_TRIPS_SQL)
			return { rows: PARTS.map((part, i) => ({ ...part, n: String(counts[i]), h: '1' })) };
		return {
			rows: DRIVES.filter(
				(t) => t.started_at >= ms(p[3] as string) && t.started_at < ms(p[4] as string)
			)
		};
	});
});
afterEach(() => vi.useRealTimers());

describe('queryTripRows', () => {
	const all = DRIVES.map((d) => d.started_at);

	it('reads once, then only what ends at no cut, from the row before the cut', async () => {
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[FROM.toISOString(), TO.toISOString()]]);
		long.mockClear();
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
	});

	it('has a drive over a day edge whole and once, however the parts are held', async () => {
		// Holds the middle part only, so that the one before it is read on its own.
		await queryTripRows('s', 1, new Date('2026-03-02T01:00:00Z'), TO);
		const rows = await queryTripRows('s', 1, FROM, TO);
		expect(rows.map((t) => t.started_at)).toEqual(all);
		expect(rows[1].ended_at).toBe(at('2026-03-02T00:30:00Z'));
	});

	it('reads a part again at once when its rows are others', async () => {
		await starts();
		counts[1]++;
		long.mockClear();
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[CUTS[0].prev, TO.toISOString()]]);
	});

	it('drops the parts a job rewrote and keeps the others', async () => {
		await starts();
		vi.setSystemTime(Date.now() + 20_000);
		plain.mockResolvedValue({
			rows: [
				{
					params: {
						server_id: 's',
						device_id: 1,
						from: at('2026-03-01T08:00:00Z') / 1000,
						to: at('2026-03-01T09:00:00Z') / 1000
					},
					at: Date.now()
				}
			]
		});
		long.mockClear();
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([
			[FROM.toISOString(), CUTS[0].at],
			[CUTS[1].prev, TO.toISOString()]
		]);
	});

	it('reads again after an hour', async () => {
		await starts();
		vi.setSystemTime(Date.now() + 61 * 60_000);
		long.mockClear();
		await starts();
		expect(reads()).toEqual([[FROM.toISOString(), TO.toISOString()]]);
	});

	it('keeps each device to itself', async () => {
		await starts();
		long.mockClear();
		await queryTripRows('s', 2, FROM, TO);
		expect(reads()).toEqual([[FROM.toISOString(), TO.toISOString()]]);
	});

	it('gives each viewer the day in their own zone from the same kept drives', async () => {
		const days = async (tz: string) =>
			(await queryKeptTrips(tz, 's', 1, FROM, TO)).map((t) => t.day);
		expect(await days('UTC')).toContain('2026-03-01');
		long.mockClear();
		expect((await days('Pacific/Auckland'))[1]).toBe('2026-03-02');
		expect(reads()).toHaveLength(1);
	});
});

describe('the bound of what is kept', () => {
	it('lets the longest unused value go', async () => {
		let made = 0;
		const get = (key: string) =>
			keep(key, 's:1', 0, 1, async () => ++made, { bytes: () => KEEP_BYTES * 0.4 });
		await get('a');
		await get('b');
		await get('a');
		await get('c');
		expect(made).toBe(3);
		await get('a');
		expect(made).toBe(3);
		await get('b');
		expect(made).toBe(4);
	});
});
