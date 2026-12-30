import { describe, it, expect } from 'vitest';
import { cellToBoundary, latLngToCell } from 'h3-js';
import type { FoundPlace, PlaceStay } from '$lib/shared/foundPlaces';
import {
	clockFn,
	cutDays,
	cutTrack,
	fmtHours,
	isMonday,
	lineStyle,
	localDays,
	newGround,
	newGroundKm2,
	rangePlaces,
	roads,
	touches
} from '$lib/utils/pulsePlaces';

const H = 3_600_000;
const TZ = 'Europe/Zurich';
const at = (iso: string) => Date.parse(iso);
const clock = clockFn(TZ);
const cut = (first: string, n: number, from: number, to: number) =>
	cutDays([{ from, to }], localDays(TZ, first, n), clock).map((d) => d.map((p) => [p.x0, p.x1]));

describe('cutDays', () => {
	it('cuts a stay over midnight into the two local days', () => {
		// 22:00 to 06:30 local, winter (UTC+1).
		const got = cut('2026-01-05', 2, at('2026-01-05T21:00Z'), at('2026-01-06T05:30Z'));
		expect(got).toEqual([[[22, 24]], [[0, 6.5]]]);
	});

	it('gives a whole line to each day a stay covers', () => {
		const got = cut('2026-01-05', 4, at('2026-01-05T11:00Z'), at('2026-01-08T11:00Z'));
		expect(got).toEqual([[[12, 24]], [[0, 24]], [[0, 24]], [[0, 12]]]);
	});

	it('ends at midnight without a piece in the next day', () => {
		expect(cut('2026-01-05', 2, at('2026-01-05T09:00Z'), at('2026-01-05T23:00Z'))).toEqual([
			[[10, 24]],
			[]
		]);
	});

	it('keeps the wall clock on the 23-hour day of spring', () => {
		const [day] = localDays(TZ, '2026-03-29', 1);
		expect(day.to - day.from).toBe(23 * H);
		// 01:00 local to 04:00 local is two hours, drawn from 1 to 4.
		const got = cut('2026-03-29', 1, at('2026-03-29T00:00Z'), at('2026-03-29T02:00Z'));
		expect(got).toEqual([[[1, 4]]]);
	});

	it('keeps the wall clock on the 25-hour day of autumn', () => {
		const [day] = localDays(TZ, '2026-10-25', 1);
		expect(day.to - day.from).toBe(25 * H);
		expect(cut('2026-10-25', 1, at('2026-10-24T20:00Z'), at('2026-10-26T01:00Z'))).toEqual([
			[[0, 24]]
		]);
		expect(cut('2026-10-25', 1, at('2026-10-25T11:00Z'), at('2026-10-25T12:00Z'))).toEqual([
			[[12, 13]]
		]);
	});

	it('never gives a negative width within the repeated hour', () => {
		// 02:40 summer time to 02:10 winter time.
		const [[[x0, x1]]] = cut('2026-10-25', 1, at('2026-10-25T00:40Z'), at('2026-10-25T01:10Z'));
		expect(x0).toBeCloseTo(2 + 1 / 6);
		expect(x1).toBeCloseTo(2 + 2 / 3);
	});
});

// Invented spots, kilometres apart.
const stay = (arrived: number | null, left: number | null, until = left): PlaceStay => ({
	device: 's:1',
	at: [8, 47],
	arrived,
	left,
	insideS: null,
	drive: null,
	until
});
const place = (key: string, stays: PlaceStay[], more: Partial<FoundPlace> = {}): FoundPlace => ({
	key,
	place: null,
	dismissed: false,
	lat: 47,
	lon: 8,
	radiusM: 100,
	stays,
	...more
});

describe('rangePlaces', () => {
	const from = at('2026-01-05T00:00Z');
	const to = from + 7 * 24 * H;

	it('clips to the range, orders by time and draws only stays with both ends', () => {
		const long = place('a', [stay(from - 5 * H, from + 10 * H)]);
		const open = place('b', [stay(from + 20 * H, null, null), stay(null, from + 30 * H)]);
		// Still standing there: no departure, counted to the newest position.
		const running = place('c', [stay(from + 40 * H, null, from + 42 * H)]);
		const before = place('d', [stay(from - 9 * H, from - 8 * H)]);
		const got = rangePlaces([open, running, long, before], new Map(), from, to);
		expect(got.places.map((r) => [r.p.key, r.ms, r.visits])).toEqual([
			['a', 10 * H, 1],
			['c', 2 * H, 1],
			['b', null, 2]
		]);
		expect(got.stays.map((s) => [s.p.key, s.from, s.to])).toEqual([
			['c', from + 40 * H, from + 42 * H],
			['a', from, from + 10 * H]
		]);
	});

	it('takes the kind from the own icon, else from the offered word', () => {
		const s = [stay(from + H, from + 2 * H)];
		const own = place('o', s, {
			place: { id: 1, name: 'x', icon: 'work', lat: 47, lon: 8, radiusM: 100 }
		});
		const got = rangePlaces(
			[own, place('h', s), place('n', s)],
			new Map([
				['h', { name: 'Home', icon: 'home' }],
				['o', { name: 'Home', icon: 'home' }]
			]),
			from,
			to
		);
		expect(Object.fromEntries(got.places.map((r) => [r.p.key, r.kind]))).toEqual({
			h: 'home',
			n: 'other',
			o: 'work'
		});
	});

	it('draws a dismissed spot without listing it', () => {
		const gone = place('g', [stay(from + H, from + 2 * H)], { dismissed: true });
		const got = rangePlaces([gone], new Map(), from, to);
		expect(got.places).toEqual([]);
		expect(got.stays).toHaveLength(1);
	});

	it('knows a stay with one end by that end alone', () => {
		expect(touches(stay(from - H, null, null), from, to)).toBe(false);
		expect(touches(stay(null, from + H), from, to)).toBe(true);
	});

	it('writes no zero for a missing time', () => {
		expect(fmtHours(null)).toBe('–');
		expect(fmtHours(0.8 * H)).toBe('0.8');
		expect(fmtHours(126.2 * H)).toBe('126');
	});
});

describe('lines per range', () => {
	it('7 days tall, 14 lower, 30 the calendar', () => {
		expect([7, 14, 30].map(lineStyle)).toEqual(['tall', 'low', 'calendar']);
	});

	it('gives one day per local day of the range, newest last', () => {
		const days = localDays(TZ, '2026-12-25', 30);
		expect(days).toHaveLength(30);
		expect(days.at(-1)!.day).toBe('2027-01-23');
		for (let i = 1; i < days.length; i++) expect(days[i].from).toBe(days[i - 1].to);
		expect(isMonday('2026-01-05')).toBe(true);
		expect(isMonday('2026-01-04')).toBe(false);
	});
});

const drive = (startedAt: number, endedAt: number) => ({
	startedAt,
	endedAt,
	startLon: 8,
	startLat: 47,
	endLon: 8.01,
	endLat: 47
});
const fix = (ts: number, lng: number) => ({ ts, lng, lat: 47 });

describe('cutTrack', () => {
	it('cuts by the drives, newest first as the list sends them, and leaves the gaps out', () => {
		const positions = [
			fix(1_000, 8.001),
			fix(2_000, 8.002),
			// Parked, between the drives.
			fix(50_000, 8.5),
			fix(100_000, 8.003)
		];
		const got = cutTrack(positions, [drive(100_000, 110_000), drive(1_000, 2_000)]);
		expect(got.map((l) => l.points.map((p) => p[0]))).toEqual([
			[8, 8.001, 8.002, 8.01],
			[8, 8.003, 8.01]
		]);
	});

	it('draws no line for a drive without a fix', () => {
		expect(cutTrack([fix(50_000, 8)], [drive(1_000, 2_000)])).toEqual([]);
	});
});

describe('roads', () => {
	const east = (from: number, to: number, lat = 47): [number, number][] => [
		[from, lat],
		[to, lat]
	];

	it('is wider where more drives share the stretch', () => {
		const got = roads([east(8, 8.04), east(8, 8.02), east(8, 8.02)]);
		const shared = got.filter((r) => r.n === 3);
		const alone = got.filter((r) => r.n === 1);
		expect(shared.length).toBeGreaterThan(0);
		expect(alone.length).toBeGreaterThan(0);
		expect(shared[0].w).toBeGreaterThan(alone[0].w);
		expect(Math.min(...alone.flatMap((r) => r.points.map((p) => p[0])))).toBeGreaterThan(8.018);
	});

	it('keeps two roads apart', () => {
		const got = roads([east(8, 8.02), east(8, 8.02, 47.01)]);
		expect(got.map((r) => r.n)).toEqual([1, 1]);
		// The samples between the ends are not sent to the map.
		expect(got[0].points).toEqual(east(8, 8.02));
	});

	it('bounds the width of a road driven very often', () => {
		const got = roads(Array.from({ length: 60 }, () => east(8, 8.01)));
		expect(Math.max(...got.map((r) => r.w))).toBeCloseTo(6.2);
	});

	it('has nothing without a line', () => {
		expect(roads([])).toEqual([]);
	});
});

describe('newGround', () => {
	const cell = latLngToCell(47, 8, 9);

	it('labels the area and puts the figure for ever in the title', () => {
		const got = newGround([cell], 1000)!;
		expect(got.label).toBe(`new, ${newGroundKm2([cell]).toFixed(1)} km²`);
		expect(got.title).toBe('105 km² ever');
		expect(got.at[1]).toBeCloseTo(Math.max(...cellToBoundary(cell, true).map((p) => p[1])));
	});

	it('is nothing without new cells', () => {
		expect(newGround([], 1000)).toBeNull();
	});
});
