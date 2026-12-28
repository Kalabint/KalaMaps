import { describe, it, expect } from 'vitest';
import { isValidCell, latLngToCell } from 'h3-js';
import {
	computePlaces,
	newGroundKm2,
	placesHeader,
	RES9_KM2,
	type PulseCell
} from '$lib/utils/pulsePlaces';
import {
	usualCells,
	usualPlaces,
	buildShare,
	nearestPlace,
	DAY_MS,
	type HourRow,
	type RoutineTrip
} from '$lib/utils/pulseRoutine';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 1);
const W: [number, number] = [T0 + 56 * DAY_MS, T0 + 63 * DAY_MS];
const B: [number, number] = [T0, W[0]];
const hourUtc = (t: number) => new Date(t).getUTCHours();

const HOME = { lon: 8.0, lat: 47.0 };
const WORK = { lon: 8.1, lat: 47.0 };
// ~110 m from HOME: inside the 300 m radius.
const NEAR_HOME = { lon: 8.0, lat: 47.001 };
const FAR = { lon: 9.5, lat: 46.0 };

const trip = (day: number, hour: number, s: typeof HOME, e: typeof HOME): RoutineTrip => ({
	startedAt: T0 + day * DAY_MS + hour * H,
	distanceM: 1000,
	startLon: s.lon,
	startLat: s.lat,
	endLon: e.lon,
	endLat: e.lat
});

describe('computePlaces', () => {
	const trips = [
		trip(1, 8, HOME, WORK),
		trip(1, 17, WORK, NEAR_HOME),
		trip(2, 8, NEAR_HOME, WORK),
		trip(2, 17, WORK, HOME),
		trip(57, 8, HOME, WORK),
		trip(57, 20, WORK, FAR),
		trip(58, 9, HOME, FAR),
		trip(59, 9, FAR, HOME)
	];
	const r = computePlaces([], trips, W, B, hourUtc);

	it('keeps known places only, most ends first', () => {
		// FAR has 3 point hits (>= 2) and is known too; HOME 6 ends, WORK 5.
		expect(r.places.map((p) => p.ends)).toEqual([...r.places.map((p) => p.ends)].sort((a, b) => b - a));
		expect(r.places[0].lon).toBeCloseTo(8.0, 5);
		expect(r.places[1].lon).toBeCloseTo(8.1, 5);
		expect(r.places.length).toBe(3);
	});

	it('assigns a start 110 m away to the same place', () => {
		const home = r.places[0];
		expect(home.b[8]).toBe(2);
	});

	it('splits departures per local hour into W and B', () => {
		const home = r.places[0];
		expect(home.b[8]).toBe(2);
		expect(home.w[8]).toBe(1);
		expect(home.w[9]).toBe(1);
		expect(home.w.reduce((a, b) => a + b, 0)).toBe(2);
		const work = r.places[1];
		expect(work.b[17]).toBe(2);
		expect(work.w[20]).toBe(1);
	});

	it('counts destinations by place index', () => {
		const home = r.places[0];
		// HOME -> WORK x3, HOME -> FAR x1.
		expect(home.to).toEqual([
			[1, 3],
			[2, 1]
		]);
		expect(home.elsewhere).toBe(0);
	});

	it('counts an end outside every known place as elsewhere', () => {
		const lone = computePlaces(
			[],
			[trip(1, 8, HOME, WORK), trip(2, 8, HOME, WORK), trip(3, 8, HOME, FAR)],
			W,
			B,
			hourUtc
		);
		expect(lone.places.length).toBe(2);
		const home = lone.places[0];
		expect(home.elsewhere).toBe(1);
		expect(home.to).toEqual([[1, 2]]);
	});

	it('ignores trips outside both windows and trips starting elsewhere', () => {
		const late = computePlaces(
			[],
			[trip(1, 8, HOME, WORK), trip(1, 9, HOME, WORK), trip(70, 8, HOME, WORK)],
			W,
			B,
			hourUtc
		);
		expect(late.places[0].b.reduce((a, b) => a + b, 0)).toBe(2);
		expect(late.places[0].w.reduce((a, b) => a + b, 0)).toBe(0);
	});

	it('rounds coordinates to 5 decimals', () => {
		const odd = computePlaces(
			[],
			[
				trip(1, 8, { lon: 8.123456789, lat: 47.987654321 }, WORK),
				trip(2, 8, { lon: 8.123456789, lat: 47.987654321 }, WORK)
			],
			W,
			B,
			hourUtc
		);
		expect(odd.places.map((p) => p.lon)).toContain(8.12346);
	});

	it('gives no cells when the baseline is thin', () => {
		expect(r.cells).toBeNull();
	});
});

describe('nearestPlace', () => {
	it('picks the nearest within the radius, else -1', () => {
		const ps = [
			{ lon: 8.0, lat: 47.0, ends: 2 },
			{ lon: 8.0, lat: 47.002, ends: 2 }
		];
		expect(nearestPlace(ps, 8.0, 47.0018)).toBe(1);
		expect(nearestPlace(ps, 9, 47)).toBe(-1);
	});
});

describe('usualCells', () => {
	const Bs = new Map([
		['a', 50],
		['b', 30],
		['c', 10],
		['d', 5],
		['e', 5]
	]);
	const Ws = new Map([
		['a', 1],
		['e', 1]
	]);
	it('selects the cells usualPlaces counts', () => {
		const cells = usualCells(Bs, Ws)!;
		const u = usualPlaces(Bs, Ws)!;
		expect(cells.length).toBe(u.size);
		expect(cells.filter((c) => c.visited).length).toBe(u.visited);
		expect(cells.map((c) => c.cell)).toEqual(['a', 'b', 'c']);
		expect(cells[0].share).toBeCloseTo(0.5);
		expect(usualCells(new Map(), Ws)).toBeNull();
	});
	it('feeds computePlaces the same cells when the baseline is not thin', () => {
		const rows: HourRow[] = Array.from({ length: 100 }, (_, i) => ({
			t: B[0] + i * H,
			cells: [i % 4 === 0 ? '617549267814842367' : '617549267814842111']
		}));
		rows.push({ t: W[0] + H, cells: ['617549267814842367'] });
		const bs = buildShare(rows, B[0], B[1]);
		const ws = buildShare(rows, W[0], W[1]);
		const expected = usualCells(bs.share, ws.share)!;
		const got = computePlaces(rows, [], W, B, hourUtc).cells!;
		expect(got.map((c) => c.id)).toEqual(expected.map((c) => BigInt(c.cell).toString(16)));
		expect(got.map((c) => c.visited)).toEqual(expected.map((c) => c.visited));
	});
	it('gives hex H3 ids from the rollup\'s decimal bigint strings', () => {
		const hex = latLngToCell(46.95, 7.44, 9);
		const dec = BigInt('0x' + hex).toString();
		const rows: HourRow[] = Array.from({ length: 100 }, (_, i) => ({
			t: B[0] + i * H,
			cells: [dec]
		}));
		const got = computePlaces(rows, [], W, B, hourUtc).cells!;
		expect(got[0].id).toBe(hex);
		expect(isValidCell(got[0].id)).toBe(true);
	});
});

describe('newGroundKm2 and placesHeader', () => {
	const ids = [latLngToCell(46.95, 7.44, 9), latLngToCell(46.96, 7.45, 9)];
	const cells: PulseCell[] = [
		{ id: ids[0], share: 0.6, visited: true },
		{ id: ids[1], share: 0.4, visited: false }
	];
	it('sums each cell at its own latitude, near the res-9 average', () => {
		const km2 = newGroundKm2(ids);
		expect(km2).toBeGreaterThan(0.18);
		expect(km2).toBeLessThan(0.24);
		expect(newGroundKm2([])).toBe(0);
	});
	it('joins usual places, new ground and ground ever', () => {
		const h = placesHeader(cells, ids, 100_000);
		expect(h).toMatch(/^1 \/ 2 usual places · 0\.\d km² new ground · 10,500 km² ever$/);
		expect(100_000 * RES9_KM2).toBe(10_500);
	});
	it('says so when nothing is new, and drops usual places on a thin baseline', () => {
		expect(placesHeader(null, [], 1000)).toBe('no new ground · 105 km² ever');
	});
});
