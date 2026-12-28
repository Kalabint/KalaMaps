import { describe, it, expect } from 'vitest';
import { latLngToCell } from 'h3-js';
import { findPlaces, type PlaceStay } from '$lib/shared/foundPlaces';
import { cardPlaces, newGroundKm2, placesHeader, RES9_KM2 } from '$lib/utils/pulsePlaces';
import { DAY_MS } from '$lib/utils/pulseRoutine';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 1);
const W: [number, number] = [T0 + 56 * DAY_MS, T0 + 63 * DAY_MS];
const B: [number, number] = [T0, W[0]];
const hourUtc = (t: number) => new Date(t).getUTCHours();
const at = (day: number, hour: number) => T0 + day * DAY_MS + hour * H;

// Invented spots, kilometres apart.
const HOME: [number, number] = [8.0, 47.0];
const WORK: [number, number] = [8.1, 47.0];
const SHOP: [number, number] = [8.2, 47.0];

const stay = (
	spot: [number, number],
	arrived: number | null,
	left: number | null
): PlaceStay => ({
	device: 's:1',
	at: spot,
	arrived,
	left,
	insideS: arrived !== null && left !== null ? (left - arrived) / 1000 : null,
	drive: null,
	until: left
});

const cards = (stays: PlaceStay[], ...rest: [Parameters<typeof findPlaces>[1]?, Parameters<typeof findPlaces>[2]?]) =>
	cardPlaces(findPlaces(stays, rest[0] ?? [], rest[1] ?? []), W, B, hourUtc);
/** A spot by name, so that a single drive gives it a circle. */
const named = ([lon, lat]: [number, number], id: number, name: string) => ({
	id,
	name,
	icon: 'place' as const,
	radiusM: 100,
	lon,
	lat
});
const lonOf = (c: { p: { lon: number } }) => c.p.lon;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('cardPlaces', () => {
	const days = [
		stay(HOME, at(54, 18), at(55, 8)),
		stay(WORK, at(55, 9), at(55, 17)),
		stay(HOME, at(55, 18), at(57, 9)),
		stay(WORK, at(57, 10), at(57, 17)),
		stay(SHOP, at(57, 18), at(57, 19)),
		stay(HOME, at(57, 20), null)
	];

	it('counts each drive from its place at its local hour, W apart from B', () => {
		const [home, work, shop] = cards(days);
		expect([home, work, shop].map(lonOf)).toEqual([8.0, 8.1, 8.2]);
		expect(home.b[8]).toBe(1);
		expect(home.w[9]).toBe(1);
		expect(home.from).toBe(2);
		// Two drives from it and two to it.
		expect(home.ends).toBe(4);
		expect(home.to).toEqual([[1, 2]]);
		expect(work.b[17]).toBe(1);
		expect(work.w[17]).toBe(1);
		expect(work.to).toEqual([
			[0, 1],
			[2, 1]
		]);
		expect(shop.to).toEqual([[0, 1]]);
	});

	it('takes no drive that left outside both windows', () => {
		const stays = [
			stay(HOME, at(-2, 18), at(-1, 8)),
			stay(WORK, at(-1, 9), at(2, 17)),
			stay(HOME, at(2, 18), at(70, 8)),
			stay(WORK, at(70, 9), null)
		];
		const out = cards(stays, [named(HOME, 1, 'Home'), named(WORK, 2, 'Work')]);
		expect(out.map((c) => [lonOf(c), sum(c.w) + sum(c.b)])).toEqual([
			[8.1, 1],
			[8.0, 0]
		]);
	});

	it('gives no destination where the next stay has no arrival', () => {
		// Left home, then moved without a record: next heard of leaving the shop.
		const stays = [
			stay(HOME, at(0, 18), at(1, 8)),
			stay(SHOP, null, at(1, 12)),
			stay(WORK, at(1, 13), null)
		];
		const out = cards(stays, [named(HOME, 1, 'Home')]);
		const home = out.find((c) => lonOf(c) === 8.0)!;
		expect(home.to).toEqual([]);
		expect(home.other).toBe(1);
	});

	it('counts a dismissed destination as another place and gives it no circle', () => {
		const out = cards(days, [], [{ id: 1, lon: SHOP[0], lat: SHOP[1], radiusM: 75 }]);
		expect(out.map(lonOf)).toEqual([8.0, 8.1]);
		expect(out[1].other).toBe(1);
		expect(out[1].to).toEqual([[0, 1]]);
	});

	it('gives a spot a circle from two drives on, a named place from one', () => {
		// One arrival at the shop, which was not left again.
		const once = [...days.slice(0, 4), stay(SHOP, at(57, 18), null)];
		expect(cards(once).map(lonOf).sort()).toEqual([8.0, 8.1]);
		const own = cards(once, [named(SHOP, 3, 'Shop')]);
		expect(own.map((c) => c.p.place?.name)).toContain('Shop');
		// There and away again, for a moment against days elsewhere.
		const brief = days.map((s) =>
			s.at === SHOP ? { ...s, left: s.arrived! + 1000, insideS: 1, until: s.left } : s
		);
		expect(cards(brief).map(lonOf)).toContain(8.2);
	});

	it('shows no named place without a drive in the windows', () => {
		const far = named([9, 46], 4, 'Far');
		expect(cards(days, [far]).map((c) => c.p.place?.name)).not.toContain('Far');
	});
});

describe('newGroundKm2 and placesHeader', () => {
	const ids = [latLngToCell(46.95, 7.44, 9), latLngToCell(46.96, 7.45, 9)];
	it('sums each cell at its own latitude, near the res-9 average', () => {
		const km2 = newGroundKm2(ids);
		expect(km2).toBeGreaterThan(0.18);
		expect(km2).toBeLessThan(0.24);
		expect(newGroundKm2([])).toBe(0);
	});
	it('joins new ground and ground ever', () => {
		expect(placesHeader(ids, 100_000)).toMatch(/^0\.\d km² new ground · 10,500 km² ever$/);
		expect(100_000 * RES9_KM2).toBe(10_500);
	});
	it('says so when nothing is new', () => {
		expect(placesHeader([], 1000)).toBe('no new ground · 105 km² ever');
	});
});
