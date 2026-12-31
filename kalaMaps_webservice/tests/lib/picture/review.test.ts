import { describe, it, expect } from 'vitest';
import {
	boundsOf,
	frameZoom,
	waysOf,
	framesOf,
	countWays,
	countWaysBy,
	waysByDay,
	LEVELS,
	namedSpots,
	type Way
} from '$lib/picture/reviewTrack';
import { dayShare, monthsOf } from '$lib/picture/calendar';
import { buildReview, onView } from '$lib/picture/model';
import { dayAt, dayTimeline, GROW_S } from '$lib/picture/timeline';
import {
	dayAfter,
	daysBetween,
	kindOf,
	monthPeriod,
	parseReviewPeriod,
	periodKey,
	yearPeriod,
	periodTitle,
	shiftPeriod,
	type ReviewData
} from '$lib/shared/review';
import { LAT_M } from './fixes';

/** Metres east and north of an invented spot. */
const p = (e: number, n: number): [number, number] => [
	8 + (e * LAT_M) / Math.cos((47 * Math.PI) / 180),
	47 + n * LAT_M
];
const line = (from: number, to: number, step = 100): Way =>
	Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => p(from + i * step, 0));
const metres = (a: [number, number], b: [number, number]) =>
	Math.hypot((b[0] - a[0]) * 111_320 * Math.cos((47 * Math.PI) / 180), (b[1] - a[1]) * 110_540);

describe('a period', () => {
	const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	const read = (raw: string | null) => parseReviewPeriod(raw, dayOf);

	it('reads the app’s range form and two days, and nothing else', () => {
		expect(read('2026-12-01T00:00:00.000Z/2026-12-09T23:59:59.999Z')).toEqual({
			first: '2026-12-01',
			last: '2026-12-09'
		});
		expect(periodKey(read('2026-12-01/2026-12-09')!)).toBe('2026-12-01/2026-12-09');
		const bad = ['2026-12', '2026', 'all', '', null, '2026-02-30/2026-03-02', '2026-12-09/2026-12-01'];
		for (const raw of bad) expect(read(raw), String(raw)).toBeNull();
	});

	it('knows a month and a year, and steps each by its kind', () => {
		expect(kindOf(monthPeriod(2028, 2))).toBe('month');
		expect(monthPeriod(2028, 2).last).toBe('2028-02-29');
		expect(shiftPeriod(monthPeriod(2026, 1), -1)).toEqual(monthPeriod(2025, 12));
		expect(shiftPeriod(monthPeriod(2026, 2), 1).last).toBe('2026-03-31');
		expect(shiftPeriod(yearPeriod(2026), -1)).toEqual(yearPeriod(2025));
		const nine = { first: '2026-12-22', last: '2026-12-30' };
		expect(kindOf(nine)).toBe('days');
		expect(shiftPeriod(nine, -1)).toEqual({ first: '2026-12-13', last: '2026-12-21' });
		expect(daysBetween('2028-02-28', dayAfter('2028-02-29'))).toEqual(['2028-02-28', '2028-02-29']);
	});

	it.each([
		['2026-12-01', '2026-12-31', 'December 2026'],
		['2026-01-01', '2026-12-31', '2026'],
		['2026-12-24', '2026-12-30', '24.12. to 30.12.2026'],
		['2025-12-24', '2026-01-02', '24.12.2025 to 02.01.2026'],
		['2026-12-24', '2026-12-24', '24.12.2026'],
		['2010-01-01', '2026-12-30', 'All']
	])('is named from %s to %s', (first, last, title) => {
		expect(periodTitle({ first, last })).toBe(title);
	});
});

describe('the whole record', () => {
	const all = { first: '2010-01-01', last: '2026-12-30' };

	it.each([
		['2017-10-01', '2026-12-30', '2017 to 2026'],
		['2026-03-09', '2026-12-30', 'Mar to Dec 2026'],
		['2026-03-09', '2026-03-30', 'March 2026']
	])('is named by its span from %s to %s', (since, today, title) => {
		expect(periodTitle(all, { since, today })).toBe(title);
	});

	const record: ReviewData = {
		...data,
		period: '2010-01-01/2026-02-10',
		from: '2025-01-20',
		since: '2025-01-20',
		to: '2026-02-10',
		days: [
			['2025-11-20', 400_000, drive],
			['2025-11-21', 100_000, drive],
			['2026-01-05', 0, null]
		]
	};

	it('sums the days per month, in whole years', () => {
		const months = monthsOf(record.days, record.from, record.to);
		expect(months).toHaveLength(24);
		expect(months[10]).toEqual({ month: '2025-11', m: 500_000, rec: true, drove: true });
		expect(months[12]).toEqual({ month: '2026-01', m: 0, rec: true, drove: false });
		expect(months[0].rec).toBe(false);
	});

	it('draws a row per year and a cell per month', () => {
		const m = buildReview({ ...picture, data: record }, off);
		expect(m.calendar).toHaveLength(24);
		expect(m.calendar![12].x).toBe(m.calendar![0].x);
		expect(m.calendar![12].y).toBeGreaterThan(m.calendar![0].y);
		expect(m.calendar![11].y).toBe(m.calendar![0].y);
		expect(m.calendar![10].t).toBe(1);
		expect(m.calendar![12].t).toBeNull();
		expect(m.calendar![0].t).toBeUndefined();
		expect(said(m)).toContain('2025 to 2026');
	});

	it('gives a way to the month it starts in', () => {
		const s = (iso: string) => Date.parse(iso) / 1000;
		const [a, b] = [line(0, 100), line(100, 200)];
		const starts = [s('2026-01-31T23:50:00'), s('2026-02-01T00:10:00')];
		expect(waysByDay([a, b], starts, ['2026-01', '2026-02'])).toEqual([[a], [b]]);
	});
});

describe('the ways of a review', () => {
	it('breaks a track between drives, not where a coarse tier spaces its points', () => {
		const at = (ts: number, e: number) => {
			const [lng, lat] = p(e, 0);
			return { ts: ts * 1000, lat, lng, speed: 0, course: 0, alt: 0 };
		};
		const { ways, starts } = waysOf(
			[
				at(0, 0),
				at(100, 1000),
				// A stand, then the next drive from the same spot.
				at(5000, 1000),
				at(5100, 2000),
				// Twenty silent minutes on the road: 20 km at 2 km between points is driven.
				at(6300, 22_000),
				// A flight of 900 km is no way.
				at(16_300, 922_000),
				at(16_400, 923_000)
			],
			2048
		);
		expect(ways.map((w) => w.length)).toEqual([2, 3, 2]);
		expect(starts).toEqual([0, 5000, 16_300]);
	});

	it('names spots of the drawn ways only', () => {
		const home = p(0, 0);
		const [near, far] = namedSpots([line(400, 5000)], home)!;
		expect(metres([near.lng, near.lat], p(400, 0))).toBeLessThan(1);
		expect(metres([far.lng, far.lat], p(5000, 0))).toBeLessThan(1);
	});

	it('ranks a way driven often above one driven once', () => {
		const often = Array.from({ length: 10 }, () => line(0, 2000));
		const once: Way = [p(0, 1000), p(2000, 1000)];
		const levels = countWays([...often, once], 150);
		const north = (w: Way) => w[0][1] > 47.001;
		expect(levels[0].every(north)).toBe(true);
		expect(levels[3].length).toBeGreaterThan(0);
		expect(levels[3].some(north)).toBe(false);
		// The same stretch ten times is drawn once.
		expect(levels[3].flat().length).toBeLessThan(30);
	});

	/** Per stretch drawn, the highest class it is given over all the days. */
	const classes = (days: Way[][][]) => {
		const out = new Map<string, number>();
		for (const levels of days)
			levels.forEach((ways, level) => {
				for (const way of ways)
					for (let i = 1; i < way.length; i++) {
						const key = [way[i - 1], way[i]].map(String).sort().join(';');
						out.set(key, Math.max(level, out.get(key) ?? 0));
					}
			});
		return out;
	};

	it('ends the days on the classes of everything counted at once', () => {
		const north: Way = [p(0, 1000), p(2000, 1000)];
		const days = [
			...Array.from({ length: 10 }, () => [line(0, 2000)]),
			[],
			[north, line(0, 1000)]
		];
		const byDay = countWaysBy(days, 150);
		expect(byDay).toHaveLength(12);
		expect(classes(byDay)).toEqual(classes([countWays(days.flat(), 150)]));
		// A day is drawn as far as its places have got: the first drive is a single one.
		expect(byDay[0][0].length).toBeGreaterThan(0);
		expect(byDay[0].slice(1).flat()).toEqual([]);
		expect(byDay[11][LEVELS - 1].length).toBeGreaterThan(0);
		expect(byDay[10].flat()).toEqual([]);
	});

	it('gives a way to the local day it starts on, over midnight too', () => {
		const s = (iso: string) => Date.parse(iso) / 1000;
		const [a, b, c] = [line(0, 100), line(100, 200), line(200, 300)];
		const starts = [s('2026-11-01T23:50:00'), s('2026-11-02T00:10:00'), s('2026-10-31T23:59:00')];
		expect(waysByDay([a, b, c], starts, ['2026-11-01', '2026-11-02'])).toEqual([[a], [b]]);
	});

	it('projects onto a picture as the picture was laid out', () => {
		const m = buildReview(picture, off);
		const at = onView(m.view!, m.width, m.height);
		const drawn = countWays(ways, picture.cell).flat(2);
		m.web!.flat(2).forEach((q, i) => {
			expect(at(drawn[i]).x).toBeCloseTo(q.x, 3);
			expect(at(drawn[i]).y).toBeCloseTo(q.y, 3);
		});
	});

	it('knows the bounds of everything', () => {
		expect(boundsOf([line(0, 2000), line(2000, 9000)])![1][0]).toBeCloseTo(p(9000, 0)[0]);
		expect(boundsOf([])).toBeNull();
	});
});

describe('the main area', () => {
	/** A way per day, noon by noon, from the first of January. */
	const noon = (day: number) => new Date(2026, 0, day, 12).getTime() / 1000;
	const daily = (ways: Way[], usual: [number, number] | null = null) =>
		framesOf(
			ways,
			ways.map((_, i) => noon(1 + i)),
			usual
		)!;
	const east = (b: NonNullable<ReturnType<typeof boundsOf>>) => metres(p(0, 0), [b[1][0], 47]);
	const times = (n: number, way: Way) => Array.from({ length: n }, () => way);
	const near = line(0, 20_000);
	const far = line(0, 800_000, 10_000);

	it('leaves out a far trip of a few days, however long it is', () => {
		const f = daily([...times(100, near), ...times(5, far)]);
		expect(east(f.main!)).toBeCloseTo(20_000, -3);
		expect(f.all).toEqual(boundsOf([near, far]));
	});

	it('shows both of two regions, and has nothing else to offer then', () => {
		const ways = [...times(15, line(0, 5000)), ...times(15, line(200_000, 205_000))];
		expect(daily(ways)).toEqual({ all: boundsOf(ways), main: null });
	});

	it('shows a single long journey whole, and one day alone', () => {
		const legs = Array.from({ length: 10 }, (_, i) => line(i * 100_000, (i + 1) * 100_000, 10_000));
		expect(daily(legs).main).toBeNull();
		expect(daily([line(0, 3000)])).toEqual({ all: boundsOf([line(0, 3000)]), main: null });
		expect(framesOf([], [], null)).toBeNull();
	});

	it('counts the ways of one day as one day, and holds the usual place', () => {
		const ways = [...times(40, line(0, 2000)), ...times(10, line(0, 90_000, 1000))];
		// Ten runs on one day of forty-one are one rare day.
		const starts = ways.map((_, i) => noon(i < 40 ? 1 + i : 41));
		expect(east(framesOf(ways, starts, null)!.main!)).toBeCloseTo(2000, -2);
		expect(east(framesOf(ways, starts, p(7000, 0))!.main!)).toBeCloseTo(7000, -2);
	});
});

describe('the ways at any grid', () => {
	/** A region driven again and again, and one trip of 9000 km away from it. */
	const web: Way[] = Array.from({ length: 60 }, (_, i) =>
		Array.from({ length: 40 }, (_, k) =>
			p(k * 500 * Math.cos(i), k * 500 * Math.sin(i) + Math.sin(k / 3) * 300)
		)
	);
	const trip: Way = Array.from({ length: 4001 }, (_, k) => p(k * 2250, 0));
	const ways = [...web, trip];

	/** The share of the ways' metres that lies within `near` of a drawn line. */
	function covered(of: Way[], levels: Way[][], near: number): number {
		const lines = levels.flat();
		const cell = new Set<string>();
		const key = (q: [number, number], dx = 0, dy = 0) =>
			`${Math.floor((q[0] * 111_320 * 0.682) / near) + dx},${Math.floor((q[1] * 110_540) / near) + dy}`;
		const walk = (way: Way, at: (q: [number, number], m: number) => void) => {
			for (let i = 1; i < way.length; i++) {
				const [a, b] = [way[i - 1], way[i]];
				const length = metres(a, b);
				const n = Math.max(1, Math.ceil(length / (near / 2)));
				for (let j = 0; j < n; j++) {
					const f = (j + 0.5) / n;
					at([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], length / n);
				}
			}
		};
		for (const way of lines) walk(way, (q) => cell.add(key(q)));
		let all = 0;
		let seen = 0;
		for (const way of of)
			walk(way, (q, m) => {
				all += m;
				if ([-1, 0, 1].some((x) => [-1, 0, 1].some((y) => cell.has(key(q, x, y))))) seen += m;
			});
		return seen / all;
	}

	/** Metres of line further out than the region reaches, on the trip's way there. */
	const away = (of: Way[]) =>
		of.reduce(
			(sum, way) =>
				sum +
				way.slice(1).reduce((n, b, i) => {
					const from = Math.max(metres(p(0, 0), [way[i][0], 47]), 100_000);
					const to = Math.max(metres(p(0, 0), [b[0], 47]), 100_000);
					return n + Math.abs(to - from);
				}, 0),
			0
		);

	it.each([
		['with everything in view', 37_000],
		['over a country', 3000],
		['over the region', 70],
		['close in', 10]
	])('stay lines %s', (_, grid) => {
		const drawn = countWays(ways, grid).flat();
		// The trip is one straight way of 9000 km: all of it shows, not dashes of it.
		expect(away(drawn) / away([trip])).toBeGreaterThan(0.99);
		expect(covered(ways, [drawn], Math.max(grid, 100))).toBeGreaterThan(0.99);
	});

	it('keeps one class along a road of far-apart points', () => {
		const road: Way = Array.from({ length: 30 }, (_, k) => p(k * 1300, k * 970));
		const drawn = countWays(
			Array.from({ length: 10 }, () => road),
			120
		);
		expect(drawn.slice(0, LEVELS - 1).flat()).toEqual([]);
	});

	it('takes a frame’s zoom from its size', () => {
		const town = boundsOf([[p(0, 0), p(5000, 5000)]])!;
		const land = boundsOf([[p(0, 0), p(500_000, 100_000)]])!;
		expect(frameZoom(town)).toBeGreaterThan(frameZoom(land) + 6);
		expect(frameZoom(land)).toBeCloseTo(6.85, 1);
	});

	it('marks a way that never leaves one cell', () => {
		expect(countWays([[p(0, 0), p(30, 0)]], 5000).flat()).toHaveLength(1);
	});
});

const drive = { startedAt: 0, endedAt: 1, distanceM: 1000 };
const data: ReviewData = {
	period: '2026-11-01/2026-11-30',
	whole: false,
	tz: 'UTC',
	from: '2026-11-01',
	to: '2026-11-30',
	today: '2026-12-05',
	running: false,
	since: '2026-01-01',
	figures: {
		distanceM: 12_000,
		drives: 2,
		drivingS: 1800,
		daysDriven: 1,
		longest: drive,
		farthestM: 500,
		newCells: 3,
		busiest: null
	},
	before: null,
	days: [
		['2026-11-02', 12_000, drive],
		['2026-11-03', 0, null]
	],
	hours: { weekday: { days: 21, s: [] }, weekend: { days: 9, s: [] } },
	usualPlace: null,
	stays: []
};
const ways = [line(0, 3000)];
const picture = { data, ways, bounds: boundsOf(ways), cell: 120 };
const off = {
	format: 'story',
	ground: 'night',
	map: false,
	deviceName: false,
	placeNames: false
} as const;
const names = { device: 'Test van', places: 'Around Littleby' };
const said = (m: ReturnType<typeof buildReview>) => m.captions.flatMap((c) => c.parts).join(' | ');

describe('buildReview', () => {
	it('carries no name that is not switched on', () => {
		expect(said(buildReview(picture, off, names))).not.toMatch(/Test van|Littleby/);
		const on = buildReview(picture, { ...off, deviceName: true, placeNames: true }, names);
		expect(said(on)).toContain('Test van');
		expect(said(on)).toContain('Around Littleby');
	});

	it('marks driven days, recorded days and days without data apart', () => {
		const m = buildReview(picture, off);
		expect(m.calendar).toHaveLength(30);
		expect(m.calendar![0].t).toBeUndefined();
		expect(m.calendar![1].t).toBe(1);
		expect(m.calendar![2].t).toBeNull();
	});

	it('shades a shorter day by the calendar’s own scale', () => {
		const days: ReviewData['days'] = [
			['2026-11-02', 100_000, drive],
			['2026-11-03', 10_000, drive]
		];
		const m = buildReview({ ...picture, data: { ...data, days } }, off);
		expect(m.calendar![1].t).toBe(1);
		expect(m.calendar![2].t).toBe(dayShare(10_000, 100_000));
		expect(m.calendar![2].t).toBeGreaterThan(0.2);
	});

	it('fits the ways inside the picture, in every format', () => {
		for (const format of ['story', 'square', 'sticker'] as const) {
			const m = buildReview(picture, { ...off, format });
			const points = m.web!.flat(2);
			expect(points.length).toBeGreaterThan(1);
			for (const q of points) {
				expect(q.x).toBeGreaterThanOrEqual(0);
				expect(q.x).toBeLessThanOrEqual(m.width);
				expect(q.y).toBeLessThanOrEqual(m.height);
			}
			expect(m.figures[0]).toMatchObject({ value: '12.0', unit: 'km', hero: true });
		}
	});
});

describe('the days of a review’s video', () => {
	const days = ['2026-11-01', '2026-11-02', '2026-11-03'];
	const metres = new Map([
		['2026-11-02', 100_000],
		['2026-11-03', 5_000]
	]);
	const steps = dayTimeline(days, metres, 100_000);

	it('share the growing, the longer day the more and a day without a drive the least', () => {
		expect(steps.reduce((s, d) => s + d.dur, 0)).toBeCloseTo(GROW_S);
		expect(steps[1].dur).toBeGreaterThan(steps[2].dur);
		expect(steps[2].dur).toBeGreaterThan(steps[0].dur);
		expect(steps.map((d) => d.before)).toEqual([0, 0, 100_000]);
	});

	it('says which day runs, and how far into it', () => {
		expect(dayAt(steps, 0)).toEqual({ i: 0, f: 0 });
		expect(dayAt(steps, steps[1].at + steps[1].dur / 2)).toEqual({ i: 1, f: expect.closeTo(0.5) });
		expect(dayAt(steps, GROW_S)).toEqual({ i: 2, f: expect.closeTo(1) });
		expect(dayAt(dayTimeline(['2026-11-01'], new Map(), 1000), 5)).toEqual({ i: 0, f: 0.5 });
	});
});
