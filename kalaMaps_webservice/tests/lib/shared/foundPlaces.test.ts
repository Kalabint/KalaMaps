import { describe, expect, it } from 'vitest';
import {
	clusterStays,
	figuresOf,
	findPlaces,
	homeAndWork,
	roomRadii,
	sleptAt,
	worthListing,
	type PlaceStay
} from '$lib/shared/foundPlaces';
import type { NamedPlace } from '$lib/utils/places';

// Invented, around (10, 20): metres north of it.
const M = 111_195;
const lat = (north: number) => 10 + north / M;
/** Monday, 5 January 2026, local. */
const at = (day: number, hour: number) => new Date(2026, 0, 5 + day, hour).getTime();
const stay = (north: number, from: number, to: number, device = 's:1'): PlaceStay => ({
	device,
	at: [20, lat(north)],
	arrived: from,
	left: to,
	insideS: (to - from) / 1000,
	until: to,
	drive: from - 600_000
});

/** Three weeks: nights at `home`, weekdays 8 to 17 at `work`. */
const weeks = (home: number, work: number, device = 's:1') =>
	Array.from({ length: 21 }, (_, d) => d).flatMap((d) => [
		stay(home, at(d, 18), at(d + 1, 7), device),
		...(d % 7 < 5 ? [stay(work, at(d, 8), at(d, 17), device)] : [])
	]);

describe('a stay clipped to the range', () => {
	it('counts only the nights inside it', () => {
		// Arrived five days before the range, which holds two of its nights.
		const clipped = { ...stay(0, at(0, 12), at(7, 12)), insideS: 2 * 86_400 };
		expect(sleptAt([clipped])).toBe(false);
		expect(sleptAt([{ ...clipped, insideS: 3 * 86_400 }])).toBe(true);
	});
});

describe('clusterStays', () => {
	it('keeps a station and the flat a street away apart', () => {
		const stays = [0, 10, 20, 15, 160, 170, 155].map((m, i) => stay(m, at(i, 1), at(i, 2)));
		const spots = clusterStays(stays);
		expect(spots.map((s) => s.stays.length).sort()).toEqual([3, 4]);
	});

	it('puts a spot at the median of its ends, the radius holding them all', () => {
		const [spot] = clusterStays([0, 4, 8, 60].map((m, i) => stay(m, at(i, 1), at(i, 2))));
		expect((spot.lat - 10) * M).toBeCloseTo(6, 0);
		expect(spot.radiusM).toBeGreaterThanOrEqual(54);
		expect(spot.radiusM).toBeLessThanOrEqual(120);
	});

	it('has no radius under the smallest one', () => {
		expect(clusterStays([stay(0, at(0, 1), at(0, 2))])[0].radiusM).toBe(50);
	});
});

describe('findPlaces', () => {
	const home: NamedPlace = {
		id: 7,
		name: 'Home',
		icon: 'home',
		lat: lat(0),
		lon: 20,
		radiusM: 100
	};

	it('gives the user’s places their stays first, also one without any', () => {
		const far = { ...home, id: 8, lat: lat(5000) };
		const found = findPlaces(
			[stay(10, at(0, 1), at(0, 2)), stay(900, at(1, 1), at(1, 2))],
			[home, far]
		);
		expect(found.map((p) => [p.place?.id ?? null, p.stays.length])).toEqual([
			[7, 1],
			[8, 0],
			[null, 1]
		]);
	});

	it('adds up visits and time, leaving an unknown length out', () => {
		const half: PlaceStay = {
			...stay(0, at(2, 1), at(2, 2)),
			left: null,
			until: null,
			insideS: null
		};
		expect(figuresOf([stay(0, at(0, 1), at(0, 3)), half])).toEqual({
			visits: 2,
			totalS: 7200,
			last: at(2, 1)
		});
		expect(figuresOf([half]).totalS).toBeNull();
	});
});

describe('a dismissed spot', () => {
	// Stored around the middle one period saw; later stays end 60 m off it.
	const gone = { id: 3, lat: lat(0), lon: 20, radiusM: 75 };
	const names = new Map([['s:1', 'Van']]);
	const shown = (stays: PlaceStay[]) => findPlaces(stays, [], [gone]).filter((p) => !p.dismissed);
	const words = (places: ReturnType<typeof findPlaces>) =>
		[...homeAndWork(places, names).values()].map((w) => w.name);

	it('takes later stays 60 m off its middle, whatever a period’s own middle is', () => {
		const later = [60, 60, -60, 55].map((m, i) => stay(m, at(i, 1), at(i, 2)));
		expect(shown(later)).toEqual([]);
		expect(shown([...later, stay(900, at(9, 1), at(9, 2))])).toHaveLength(1);
		expect(findPlaces(later, [], [gone])[0]).toMatchObject({ dismissed: true, place: null });
	});

	it('passes neither Home nor Work on to another spot', () => {
		// Spots slept at and worked at too, though less than the dismissed ones.
		const nights = Array.from({ length: 5 }, (_, d) => stay(8000, at(30 + d, 18), at(31 + d, 7)));
		expect(words(findPlaces([...weeks(0, 3000), ...nights], [], [gone]))).toEqual(['Work']);
		const days = weeks(0, 6000).filter((s) => s.at[1] === lat(6000) && s.arrived! < at(18, 0));
		const atWork = { ...gone, lat: lat(3000) };
		expect(words(findPlaces([...weeks(0, 3000), ...days], [], [atWork]))).toEqual(['Home']);
	});

	it('still counts in the device’s total', () => {
		const stays = [stay(0, at(-365, 0), at(-1, 0)), stay(3000, at(0, 8), at(0, 9))];
		const rest = (of: PlaceStay[]) =>
			[...worthListing(findPlaces(of, [], [gone]))].filter((p) => !p.dismissed);
		expect(rest(stays)).toEqual([]);
		expect(rest(stays.slice(1))).toHaveLength(1);
	});

	it('gives way to a named place inside it', () => {
		const named: NamedPlace = { ...gone, id: 7, name: 'Back', icon: 'place', radiusM: 100 };
		const found = findPlaces([stay(10, at(0, 1), at(0, 2))], [named], [gone]);
		expect(found.map((p) => [p.place?.id ?? null, p.dismissed, p.stays.length])).toEqual([
			[7, false, 1],
			[null, true, 0]
		]);
	});
});

describe('homeAndWork', () => {
	const names = new Map([
		['s:1', 'Van'],
		['s:2', 'Scooter']
	]);
	const words = (stays: PlaceStay[], named: NamedPlace[] = []) => {
		const places = findPlaces(stays, named);
		return [...homeAndWork(places, names)]
			.map(([key, word]): [string, number] => [
				word.name,
				Math.round((places.find((p) => p.key === key)!.lat - 10) * M)
			])
			.sort((a, b) => a[1] - b[1]);
	};
	const mine = (north: number, icon: 'home' | 'work'): NamedPlace => ({
		id: 1,
		name: 'Mine',
		icon,
		lat: lat(north),
		lon: 20,
		radiusM: 100
	});

	it('offers the most nights as home and the weekday hours as work', () => {
		expect(words(weeks(0, 3000))).toEqual([
			['Home', 0],
			['Work', 3000]
		]);
	});

	it('asks each device by itself and names whose word it is', () => {
		expect(words([...weeks(0, 3000), ...weeks(8000, 9000, 's:2')])).toEqual([
			['Home · Van', 0],
			['Work · Van', 3000],
			['Home · Scooter', 8000],
			['Work · Scooter', 9000]
		]);
	});

	it('keeps one plain Home for two devices that share it, and tells two works apart', () => {
		expect(words([...weeks(0, 3000), ...weeks(0, 9000, 's:2')])).toEqual([
			['Home', 0],
			['Work · Van', 3000],
			['Work · Scooter', 9000]
		]);
	});

	it('gives a shared spot the name of the device with most there', () => {
		const other = weeks(8000, 3000, 's:2').filter((s) => s.arrived! < at(18, 0));
		expect(words([...other, ...weeks(0, 3000)]).find(([, m]) => m === 3000)).toEqual([
			'Work · Van',
			3000
		]);
	});

	it('cuts a word with a long device name to the longest name a place takes', () => {
		const long = new Map([['s:1', 'x'.repeat(60)]]);
		const places = findPlaces(weeks(0, 3000), [mine(20_000, 'home')]);
		expect(
			[...homeAndWork(places, long).values()].map((w) => [...w.name].length)
		).toContain(40);
	});

	it('offers no work at a spot under the list’s share of the device’s time', () => {
		// Most of a year at home leaves three weeks of days under 1 %.
		const stays = [
			stay(0, at(-365, 0), at(-1, 0)),
			...[0, 7, 14].map((d) => stay(3000, at(d, 8), at(d, 13)))
		];
		expect(words(stays)).toEqual([['Home', 0]]);
		expect(words(stays.slice(1))).toEqual([['Work', 3000]]);
	});

	it('does not call visits or two weeks of days work', () => {
		const visits = Array.from({ length: 30 }, (_, d) => stay(3000, at(d, 10), at(d, 11)));
		const short = Array.from({ length: 10 }, (_, d) => stay(6000, at(d, 8), at(d, 17)));
		expect(words([...visits, ...short])).toEqual([]);
	});

	it('offers no second home or work to a device that has its own', () => {
		const flat = weeks(20_000, 3000).filter((s) => s.at[1] === lat(20_000));
		const stays = [...weeks(0, 3000), ...flat.slice(0, 5)];
		expect(words(stays, [mine(20_000, 'home')])).toEqual([['Work', 3000]]);
		expect(words(weeks(0, 3000), [mine(3000, 'work')])).toEqual([['Home', 0]]);
	});

	it('offers home beside the Home of another device', () => {
		const stays = [...weeks(0, 3000), ...weeks(8000, 9000, 's:2')];
		expect(words(stays, [mine(0, 'home')])).toContainEqual(['Home · Scooter', 8000]);
	});

	it('does not call the home of one who is home all day work', () => {
		// At home day and night but for an hour.
		const idle = Array.from({ length: 21 }, (_, d) => stay(8000, at(d, 1), at(d, 23)));
		expect(words(idle)).toEqual([['Home', 8000]]);
	});

	it('counts a running stay’s nights to its newest position: one is no Home', () => {
		const arrived = at(0, 18);
		const silent = (nights: number): PlaceStay => ({
			...stay(0, arrived, at(nights, 7)),
			left: null
		});
		expect(words([silent(1)])).toEqual([]);
		expect(words([silent(3)])).toEqual([['Home', 0]]);
	});

	it('knows a spot that is slept at', () => {
		expect(sleptAt(weeks(0, 3000).filter((s) => s.at[1] === lat(0)))).toBe(true);
		expect(sleptAt(weeks(0, 3000).filter((s) => s.at[1] === lat(3000)))).toBe(false);
	});
});

describe('worthListing', () => {
	const place = (id: string, ...stays: [string, number | null][]) => ({
		id,
		stays: stays.map(([device, insideS]) => ({ ...stay(0, 0, 0, device), insideS }))
	});
	const ids = (places: ReturnType<typeof place>[]) => [...worthListing(places)].map((p) => p.id);

	it('takes what holds 1 % of the time of one device, against that device alone', () => {
		expect(
			ids([
				place('home', ['s:1', 98_000]),
				place('one percent', ['s:1', 1000]),
				place('less', ['s:1', 999], ['s:2', 1]),
				place('rarely driven', ['s:2', 5000])
			])
		).toEqual(['home', 'one percent', 'rarely driven']);
	});

	it('leaves out what has no known time', () => {
		expect(ids([place('a', ['s:1', null]), place('b'), place('c', ['s:1', 0])])).toEqual([]);
	});
});

describe('the map', () => {
	it('gives each circle the room the larger ones leave, never none', () => {
		const dot = (x: number, r: number) => ({ x, y: 0, r });
		expect(roomRadii([dot(20, 10), dot(0, 15), dot(100, 10), dot(1, 6)])).toEqual([5, 15, 10, 3]);
	});
});
