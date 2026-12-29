import { describe, it, expect } from 'vitest';
import {
	boundsOf,
	countWays,
	decodeTrack,
	namedSpots,
	reachesFurther,
	type Way
} from '$lib/picture/reviewTrack';
import { dayShare } from '$lib/picture/calendar';
import { buildReview } from '$lib/picture/model';
import {
	dayAfter,
	daysBetween,
	parseReviewPeriod,
	periodKey,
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
	it('reads a month or a year and nothing else', () => {
		expect(periodKey(parseReviewPeriod('2026-12')!)).toBe('2026-12');
		expect(parseReviewPeriod('2026')!.kind).toBe('year');
		for (const bad of ['2026-13', '2026-1', '', 'x', '2026-01-01', null])
			expect(parseReviewPeriod(bad)).toBeNull();
	});
	it('steps over the year', () => {
		expect(periodKey(shiftPeriod(parseReviewPeriod('2026-01')!, -1))).toBe('2025-12');
		expect(daysBetween('2028-02-28', dayAfter('2028-02-29'))).toEqual(['2028-02-28', '2028-02-29']);
	});
});

describe('the ways of a review', () => {
	it('decodes the steps', () => {
		const [way] = decodeTrack({ tier: 7, runs: [[800_000, 4_700_000, 100, -50]] });
		expect(way).toEqual([
			[8, 47],
			[8.001, 46.9995]
		]);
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

	it('fits to where the device mostly was, and knows when the rest is far off', () => {
		const ways = [...Array.from({ length: 100 }, () => line(0, 2000)), line(2000, 9000)];
		const mostly = boundsOf(ways, 0.04)!;
		expect(mostly[1][0]).toBeLessThan(p(2500, 0)[0]);
		expect(reachesFurther(mostly, boundsOf(ways)!)).toBe(true);
		expect(boundsOf([])).toBeNull();
	});
});

const drive = { startedAt: 0, endedAt: 1, distanceM: 1000 };
const data: ReviewData = {
	period: '2026-11',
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
const picture = { data, ways, bounds: boundsOf(ways) };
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
