import { describe, it, expect } from 'vitest';
import {
	fmtStay,
	groupStays,
	middleOfDay,
	staysOf,
	usualTimes,
	type Stay,
	type StayDrive
} from '$lib/shared/stays';
import type { NamedPlace } from '$lib/utils/places';

const at = (iso: string) => Date.parse(iso);
const HOME: [number, number] = [8, 47];
const WORK: [number, number] = [8.2, 47.1];
const HUT: [number, number] = [8.5, 46.6];
/** About 150 m from HOME, and about 750 m. */
const NEXT_DOOR: [number, number] = [8.002, 47];
const DOWN_THE_ROAD: [number, number] = [8.01, 47];

const drive = (start: string, end: string, a = HOME, b = WORK): StayDrive => ({
	startedAt: at(start),
	endedAt: at(end),
	ends: [a, b]
});
const GAP = 15 * 60_000;
/** `seen`: the newest position; a device heard from to the end has it at now. */
const stays = (
	drives: StayDrive[],
	from: string,
	end: string,
	now = '2027-03-01T00:00:00Z',
	seen = now
) => staysOf(drives, { from: at(from), end: at(end), now: at(now), seen: at(seen) }, GAP);

const DECEMBER = ['2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'] as const;
const JANUARY = ['2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z'] as const;
const H = 3600;

describe('staysOf', () => {
	it('stands from the end of a drive to the start of the next', () => {
		const s = stays(
			[
				drive('2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z'),
				drive('2026-12-02T17:00:00Z', '2026-12-02T18:00:00Z', WORK, HOME)
			],
			...DECEMBER,
			'2026-12-02T20:00:00Z'
		);
		expect(s.map((x) => [x.at, x.arrived, x.left, x.insideS])).toEqual([
			// Before the first drive on record: a departure with no arrival.
			[HOME, null, at('2026-12-02T07:00:00Z'), null],
			[WORK, at('2026-12-02T08:00:00Z'), at('2026-12-02T17:00:00Z'), 9 * H],
			[HOME, at('2026-12-02T18:00:00Z'), null, 2 * H]
		]);
		expect(s[1].drive).toBe(at('2026-12-02T07:00:00Z'));
		expect(s[2].running).toBe(true);
		expect(s[0].lengthS).toBeNull();
	});

	it('counts the part inside a period, with the real times, on both sides', () => {
		// Three weeks over New Year.
		const drives = [
			drive('2026-12-20T09:00:00Z', '2026-12-20T12:00:00Z', HOME, HUT),
			drive('2027-01-10T12:00:00Z', '2027-01-10T15:00:00Z', HUT, HOME)
		];
		const [dec] = stays(drives, ...DECEMBER).filter((s) => s.insideS !== null);
		const [jan] = stays(drives, ...JANUARY).filter((s) => s.insideS !== null);
		expect(dec).toMatchObject({ arrived: at('2026-12-20T12:00:00Z'), insideS: 11.5 * 86_400 });
		expect(jan).toMatchObject({ left: at('2027-01-10T12:00:00Z'), insideS: 9.5 * 86_400 });
		expect(dec.lengthS).toBe(21 * 86_400);
		expect(jan.lengthS).toBe(21 * 86_400);
	});

	it('fills a period that holds no drive at all', () => {
		const s = stays(
			[
				drive('2026-10-30T09:00:00Z', '2026-10-30T12:00:00Z', HOME, HUT),
				drive('2027-01-10T12:00:00Z', '2027-01-10T15:00:00Z', HUT, HOME)
			],
			...DECEMBER
		);
		expect(s).toHaveLength(1);
		expect(s[0].insideS).toBe(31 * 86_400);
	});

	it('gives no end, and no time, to a stay the device was moved from unrecorded', () => {
		const s = stays(
			[
				drive('2026-12-01T07:00:00Z', '2026-12-01T08:00:00Z', HOME, WORK),
				drive('2026-12-03T07:00:00Z', '2026-12-03T08:00:00Z', HUT, HOME)
			],
			...DECEMBER
		).slice(1, 3);
		expect(s).toEqual([
			expect.objectContaining({
				at: WORK,
				arrived: at('2026-12-01T08:00:00Z'),
				left: null,
				lengthS: null,
				insideS: null
			}),
			expect.objectContaining({
				at: HUT,
				arrived: null,
				left: at('2026-12-03T07:00:00Z'),
				insideS: null
			})
		]);
		expect(s[0].running).toBeUndefined();
	});

	it('takes ends within 300 m as one spot', () => {
		const pair = (b: [number, number]) =>
			stays(
				[
					drive('2026-12-01T07:00:00Z', '2026-12-01T08:00:00Z', WORK, HOME),
					drive('2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z', b, WORK)
				],
				...DECEMBER
			)[1];
		expect(pair(NEXT_DOOR).insideS).toBe(H);
		expect(pair(DOWN_THE_ROAD).insideS).toBeNull();
	});

	it('has one drive only, and no drive', () => {
		const one = stays([drive('2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z')], ...DECEMBER);
		expect(one.map((s) => [s.arrived === null, !!s.running])).toEqual([
			[true, false],
			[false, true]
		]);
		// Running into the next year: counted to the end of the period.
		expect(one[1].insideS).toBe((at(DECEMBER[1]) - at('2026-12-02T08:00:00Z')) / 1000);
		expect(stays([], ...DECEMBER)).toEqual([]);
	});

	it('has no running stay while the last drive may still go on', () => {
		const s = stays(
			[drive('2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z')],
			...DECEMBER,
			'2026-12-02T08:05:00Z'
		);
		expect(s.map((x) => x.running)).toEqual([undefined]);
	});

	it('counts the running stay to the newest position only', () => {
		const one = [drive('2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z')];
		const heard = (seen: string, [from, end]: readonly [string, string] = DECEMBER) =>
			stays(one, from, end, '2027-03-01T00:00:00Z', seen).find((s) => s.running);
		const arrived = at('2026-12-02T08:00:00Z');
		expect(heard('2026-12-02T18:00:00Z')).toMatchObject({
			until: arrived + 10 * H * 1000,
			lengthS: 10 * H,
			insideS: 10 * H,
			left: null
		});
		// Nothing after the arrival: a visit of unknown length.
		for (const seen of ['2026-12-02T08:00:00Z', '2026-12-02T07:59:00Z'])
			expect(heard(seen)).toMatchObject({ arrived, until: null, lengthS: null, insideS: null });
		// Silent before January began.
		expect(heard('2026-12-05T00:00:00Z', JANUARY)).toBeUndefined();
	});
});

const stay = (
	spot: [number, number],
	arrived: string | null,
	left: string | null,
	inside?: number
): Stay => {
	const whole = arrived !== null && left !== null;
	const length = whole ? (at(left) - at(arrived)) / 1000 : null;
	return {
		at: spot,
		arrived: arrived ? at(arrived) : null,
		left: left ? at(left) : null,
		drive: null,
		until: left ? at(left) : null,
		lengthS: length,
		insideS: whole ? (inside ?? length) : null
	};
};
const UTC = { from: '2026-12-01', to: '2026-12-31', tz: 'UTC' };
const home: NamedPlace = { id: 1, name: 'Home', icon: 'home', lat: 47, lon: 8, radiusM: 300 };

describe('groupStays', () => {
	const night = (d: number) =>
		stay(HOME, `2026-12-0${d}T18:00:00Z`, `2026-12-0${d + 1}T07:00:00Z`);
	const work = (d: number, spot = WORK) =>
		stay(spot, `2026-12-0${d}T08:00:00Z`, `2026-12-0${d}T17:00:00Z`);
	const rare = stay(HUT, '2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z');

	it('names by the place, groups spots, and puts the rare ones last', () => {
		const rows = groupStays(
			[work(1), night(1), work(2, [8.2015, 47.1]), night(2), work(3), rare],
			[home],
			UTC
		);
		expect(rows.map((r) => [r.kind, r.count, r.totalS])).toEqual([
			['spot', 3, 27 * H],
			['place', 2, 26 * H],
			['other', 1, H]
		]);
		expect(rows[1].place?.name).toBe('Home');
		// Two nights touch three days.
		expect(rows[1].days).toBe(3);
		expect(rows[0].avgS).toBe(9 * H);
		expect(rows[0].stays[0].arrived).toBe(at('2026-12-03T08:00:00Z'));
	});

	it('lists places of one name with overlapping circles once', () => {
		// 220 m apart: each night is nearest to one of the two.
		const other = { ...home, id: 2, lat: 47.00198 };
		const north = stay([8, 47.0019], '2026-12-08T18:00:00Z', '2026-12-09T07:00:00Z');
		const rows = groupStays([night(1), night(2), north], [other, home], UTC);
		expect(rows.map((r) => [r.key, r.count])).toEqual([['place:1', 3]]);
		const work = { ...other, name: 'Work' };
		expect(groupStays([night(1), north], [work, home], UTC)).toHaveLength(2);
		const far = { ...other, lat: 47.01 };
		const there = stay([8, 47.01], '2026-12-10T18:00:00Z', '2026-12-11T07:00:00Z');
		expect(groupStays([night(1), there], [far, home], UTC)).toHaveLength(2);
	});

	it('gives a long stay at a spot a row of its own, and no time where none is known', () => {
		const holiday = stay(HUT, '2026-12-10T10:00:00Z', '2026-12-20T10:00:00Z');
		const lost = stay(HOME, '2026-12-02T10:00:00Z', null);
		const rows = groupStays([holiday, lost], [home], UTC);
		expect(rows.map((r) => [r.kind, r.count, r.totalS, r.days])).toEqual([
			['spot', 1, 240 * H, 11],
			['place', 0, null, 0]
		]);
		expect(rows[1].stays).toHaveLength(1);
		expect(rows[1].avgS).toBeNull();
	});

	it('counts days of the period only, and none for leaving at midnight', () => {
		const over = stay(HOME, '2026-11-20T10:00:00Z', '2026-12-03T00:00:00Z', 2 * 86_400);
		expect(groupStays([over], [home], UTC)[0].days).toBe(2);
	});
});

describe('usual times', () => {
	it('takes the middle around midnight as midnight, not noon', () => {
		expect(middleOfDay([23 * 60 + 50, 10])).toBe(0);
		expect(middleOfDay([23 * 60 + 40, 23 * 60 + 55, 20])).toBe(23 * 60 + 55);
		expect(middleOfDay([480, 470, 700])).toBe(480);
	});

	it('needs three of a kind, and keeps weekdays and weekends apart', () => {
		const day = (d: string, from = '07:40', to = '17:05') =>
			stay(WORK, `2026-12-${d}T${from}:00Z`, `2026-12-${d}T${to}:00Z`);
		// 1 to 3 December 2026 are Tuesday to Thursday, the 5th and 6th a weekend.
		const u = usualTimes(
			[day('01'), day('02', '07:30', '17:30'), day('03', '07:55', '16:00'), day('05'), day('06')],
			UTC
		);
		expect(u.weekday).toEqual({ arrive: 460, leave: 1025 });
		expect(u.weekend).toEqual({ arrive: null, leave: null });
	});

	it('leaves out what has one end only, and what lies outside the period', () => {
		const s = [
			stay(WORK, '2026-11-30T03:00:00Z', '2026-12-01T17:00:00Z', 17 * H),
			stay(WORK, '2026-12-02T08:00:00Z', '2026-12-02T17:00:00Z'),
			stay(WORK, '2026-12-03T08:00:00Z', '2026-12-03T17:00:00Z'),
			stay(WORK, '2026-12-04T12:00:00Z', null)
		];
		expect(usualTimes(s, UTC).weekday).toEqual({ arrive: null, leave: 1020 });
	});

	it('is the time on the wall clock across a change to summer time', () => {
		// Zurich springs forward on 29 March 2026: 07:40 there is 06:40 UTC before, 05:40 after.
		const s = [
			stay(WORK, '2026-03-26T06:40:00Z', '2026-03-26T16:00:00Z'),
			stay(WORK, '2026-03-27T06:40:00Z', '2026-03-27T16:00:00Z'),
			stay(WORK, '2026-03-30T05:40:00Z', '2026-03-30T15:00:00Z'),
			stay(WORK, '2026-03-31T05:40:00Z', '2026-03-31T15:00:00Z')
		];
		const march = { from: '2026-03-01', to: '2026-03-31', tz: 'Europe/Zurich' };
		expect(usualTimes(s, march).weekday).toEqual({ arrive: 460, leave: 1020 });
	});
});

describe('fmtStay', () => {
	it('drops the minutes from ten hours on', () => {
		expect([20 * 60, 7 * H + 20 * 60, 3 * H, 142 * H + 20 * 60].map(fmtStay)).toEqual([
			'20 min',
			'7 h 20 min',
			'3 h',
			'142 h'
		]);
	});
});
