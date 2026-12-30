import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { futurePathData, futurePathForecast } from '$lib/stores/shared';
import {
	asksAgain,
	clearFuturePath,
	joined,
	mapLine,
	updateFuturePath
} from '$lib/utils/future_path.js';

const KY = 111320;
const KX = KY * Math.cos((47 * Math.PI) / 180);
/** Metres east and north of 8, 47. */
const at = (e: number, n: number): [number, number] => [8 + e / KX, 47 + n / KY];
const hop = (n: number) => ({ path: [at(0, n), at(0, n + 25)], speed_kmh: 45 });

/** 60 hops of 25 m north, 2 s each. */
const held = (over = {}) => ({
	source: 'driven' as const,
	hops: Array.from({ length: 60 }, (_, i) => hop(i * 25)),
	eta_s: new Array(60).fill(2),
	branches: [],
	...over
});

describe('asksAgain', () => {
	it('holds a driven way while the car is on it', () => {
		expect(asksAgain(held(), at(5, 400), 400)).toBe(false);
	});
	it('asks when the car has left the way', () => {
		expect(asksAgain(held(), at(60, 400), 400)).toBe(true);
	});
	it('asks when less than half of the time is left', () => {
		expect(asksAgain(held(), at(0, 740), 740)).toBe(false);
		expect(asksAgain(held(), at(0, 780), 780)).toBe(true);
	});
	it('asks when a fork is decided, not while it is ahead', () => {
		const fork = held({ branches: [{ at: 10, hops: [hop(250)] }] });
		expect(asksAgain(fork, at(0, 200), 200)).toBe(false);
		expect(asksAgain(fork, at(0, 360), 360)).toBe(true);
	});
	it('asks the statistics every 50 m, and nobody sooner than that', () => {
		expect(asksAgain(held({ source: 'statistics' }), at(0, 60), 60)).toBe(true);
		expect(asksAgain(held({ source: 'statistics' }), at(0, 40), 40)).toBe(false);
		expect(asksAgain(held(), at(60, 40), 40)).toBe(false);
	});
	it('asks when nothing is held', () => {
		expect(asksAgain(null, at(0, 0), Infinity)).toBe(true);
		expect(asksAgain(held({ hops: [], eta_s: [] }), at(0, 60), 60)).toBe(true);
	});
});

describe('updateFuturePath', () => {
	const fetchMock = vi.fn();
	const answer = (over = {}) => ({
		source: 'driven',
		segments: Array.from({ length: 61 }, (_, i) => {
			const [lon, lat] = at(0, i * 25);
			return { lon, lat, speed_kmh: 45, t_s: 2 * i, share: i < 20 ? 0.9 : 0.6 };
		}),
		branches: [
			{
				at: 20,
				share: 0.3,
				segments: [0, 25, 50].map((e) => {
					const [lon, lat] = at(e, 475);
					return { lon, lat, speed_kmh: 30, t_s: 40 + e / 25, share: 0.3 };
				})
			}
		],
		...over
	});
	const drive = async (n: number, e = 0) => {
		const [longitude, latitude] = at(e, n);
		await updateFuturePath({ longitude, latitude, course: 0, speed: 25 });
	};
	const asked = (i: number) => new URL(fetchMock.mock.calls[i][0]).searchParams;

	beforeEach(() => {
		vi.stubGlobal('fetch', fetchMock);
		fetchMock.mockReset();
		fetchMock.mockImplementation(async () => new Response(JSON.stringify(answer())));
		clearFuturePath();
	});
	afterEach(() => vi.unstubAllGlobals());

	it('cuts the line behind the car instead of fetching it again', async () => {
		await drive(0);
		expect(get(futurePathData)).toHaveLength(60);
		expect(get(futurePathForecast)).toMatchObject({ source: 'driven' });
		expect(get(futurePathData)[30].share).toBe(0.6);

		const seen: number[] = [];
		const stop = futurePathData.subscribe((hops) => seen.push(hops.length));
		for (let n = 10; n <= 410; n += 10) await drive(n);
		stop();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(seen.at(-1)).toBe(44);
		// Only ever shorter, and never empty in between.
		for (let i = 1; i < seen.length; i++) expect(seen[i]).toBe(seen[i - 1] - 1);
	});

	it('drops a way that parted behind the car and asks once the fork is decided', async () => {
		await drive(0);
		await drive(490);
		expect(get(futurePathForecast)!.branches).toHaveLength(1);
		await drive(530);
		expect(get(futurePathForecast)!.branches).toHaveLength(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await drive(600);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('sends the way the car came, newest first, and no more than the last stretch', async () => {
		for (let n = -1000; n <= 0; n += 10) await drive(n, 500);
		const last = asked(fetchMock.mock.calls.length - 1)
			.get('trail')!
			.split(';')
			.map((p) => (Number(p.split(',')[1]) - 47) * KY);
		expect(last.length).toBeLessThanOrEqual(18);
		for (let i = 1; i < last.length; i++) expect(last[i]).toBeLessThan(last[i - 1] - 15);
		expect(last[0] - last[last.length - 1]).toBeLessThan(360);
	});

	it('names the car, whose own drives count more, and leaves it out when not known', async () => {
		const [longitude, latitude] = at(0, 0);
		await updateFuturePath({ longitude, latitude, course: 0, speed: 25 }, 'alpha:7');
		expect(asked(0).get('device')).toBe('alpha:7');
		clearFuturePath();
		await drive(0);
		expect(asked(1).has('device')).toBe(false);
	});

	it('an answer for the car that was followed before is not shown', async () => {
		let give = (_: Response) => {};
		fetchMock.mockImplementation(() => new Promise<Response>((r) => (give = r)));
		const pending = drive(0);
		clearFuturePath();
		give(new Response(JSON.stringify(answer())));
		await pending;
		expect(get(futurePathData)).toEqual([]);
		expect(get(futurePathForecast)).toBeNull();
	});

	describe('a car that stands', () => {
		const fix = (n: number, kmh: number, ignition?: boolean) => {
			const [longitude, latitude] = at(0, n);
			return updateFuturePath({
				longitude,
				latitude,
				course: 0,
				speed: kmh / KNOTS_TO_KMH,
				ignition
			});
		};
		afterEach(() => {
			clearFuturePath();
			vi.useRealTimers();
		});

		it('loses the line once it is slow with the ignition off, and is not asked about', async () => {
			await fix(0, 40, true);
			await fix(100, 0, false);
			expect(get(futurePathData)).toEqual([]);
			expect(get(futurePathForecast)).toBeNull();
			await fix(160, 0, false);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('drops the answer under way', async () => {
			let give = (_: Response) => {};
			fetchMock.mockImplementation(() => new Promise<Response>((r) => (give = r)));
			const pending = fix(0, 40, true);
			await fix(10, 0, false);
			give(new Response(JSON.stringify(answer())));
			await pending;
			expect(get(futurePathData)).toEqual([]);
		});

		it('is asked about when it drives with the ignition reported off', async () => {
			await fix(0, 40, false);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(get(futurePathData)).toHaveLength(60);
		});

		it('without an ignition is asked about once it moves, not before', async () => {
			await fix(0, 0);
			await fix(10, 2);
			expect(fetchMock).not.toHaveBeenCalled();
			await fix(20, 20);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('keeps the line at a red light', async () => {
			await fix(0, 40, true);
			await fix(110, 0, true);
			expect(get(futurePathData)).toHaveLength(56);
		});

		it('loses the line after STOP_S at one place, also with no further fix', async () => {
			vi.useFakeTimers();
			await fix(0, 40, true);
			await vi.advanceTimersByTimeAsync(STOP_S * 1000 - 1);
			expect(get(futurePathData)).toHaveLength(60);
			await vi.advanceTimersByTimeAsync(1);
			expect(get(futurePathData)).toEqual([]);
			expect(get(futurePathForecast)).toBeNull();
		});

		it('stays without it through a jitter and gets one past MIN_TRIP_EXTENT_M', async () => {
			vi.useFakeTimers();
			await fix(0, 40, true);
			await vi.advanceTimersByTimeAsync(STOP_S * 1000);
			await fix(100, 20, true);
			await fix(0, 20, true);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			await fix(MIN_TRIP_EXTENT_M + 10, 20, true);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(get(futurePathData).length).toBeGreaterThan(0);
		});

		it('has a line as soon as the engine starts after a long park', async () => {
			vi.useFakeTimers();
			await fix(0, 40, true);
			await fix(5, 0, false);
			await vi.advanceTimersByTimeAsync(STOP_S * 1000 + 1);
			await fix(5, 0, false);
			await fix(5, 0, true);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(get(futurePathData).length).toBeGreaterThan(0);
		});

		it('does not write the stores again on the later fixes of a parked car', async () => {
			await fix(0, 40, true);
			await fix(5, 0, false);
			let writes = 0;
			const stop = futurePathData.subscribe(() => writes++);
			await fix(6, 0, false);
			await fix(5, 0, false);
			stop();
			// The one call a subscription makes itself.
			expect(writes).toBe(1);
		});
	});
});

describe('a way held for a chart that shows it', () => {
	/** Hops of 25 m north from `from`, `e` metres beside the first line, `n` of them. */
	const way = (from: number, n: number, e = 0, kmh = 45) =>
		Array.from({ length: n }, (_, i) => ({
			path: [at(e, from + i * 25), at(e, from + (i + 1) * 25)],
			speed_kmh: kmh,
			share: 1
		}));
	const path = (hops: ReturnType<typeof way>, over = {}) => ({
		source: 'driven' as const,
		hops,
		eta_s: new Array(hops.length).fill(2),
		branches: [],
		reachM: 3000,
		...over
	});

	it('asks for more once less than what is to be held lies ahead, however much time', () => {
		const held = path(way(0, 120), { eta_s: new Array(120).fill(10) });
		expect(asksAgain(held, at(0, 900), 900, 2000)).toBe(false);
		expect(asksAgain(held, at(0, 1100), 1100, 2000)).toBe(true);
		// Without a chart the distance does not count.
		expect(asksAgain(held, at(0, 1100), 1100)).toBe(false);
	});
	it('asks a way that ends short again only once half of it is behind', () => {
		const held = path(way(0, 40), { eta_s: new Array(40).fill(2) });
		expect(asksAgain(held, at(0, 300), 300, 2000)).toBe(false);
		expect(asksAgain(held, at(0, 600), 600, 2000)).toBe(true);
	});
	it('asks at once for an answer that was asked without it', () => {
		expect(asksAgain(path(way(0, 120), { reachM: 0 }), at(0, 60), 60, 2000)).toBe(true);
	});

	it('keeps the shown line and adds to its far end when a later answer runs beside it', () => {
		const held = path(way(0, 60));
		const next = path(way(500, 100, 12, 60), {
			branches: [{ at: 70, hops: way(2250, 3, 40) }]
		});
		const out = joined(held, 20, next);
		// The held geometry from the car's hop to its end, in the new speeds.
		for (let i = 0; i < 40; i++) expect(out.hops[i].path).toEqual(held.hops[20 + i].path);
		expect(out.hops[0].speed_kmh).toBe(60);
		// Then on to the new end without a step back or a gap.
		expect(out.hops.at(-1)!.path[1]).toEqual(next.hops.at(-1)!.path[1]);
		for (let i = 1; i < out.hops.length; i++) {
			expect(out.hops[i].path[0]).toEqual(out.hops[i - 1].path[1]);
			expect(out.hops[i].path[1][1]).toBeGreaterThan(out.hops[i].path[0][1]);
		}
		expect(out.eta_s).toHaveLength(out.hops.length);
		// The fork stays at its place.
		expect(out.hops[out.branches[0].at].path[0][1]).toBeCloseTo(next.hops[70].path[0][1], 3);
	});

	it('takes the new way from where the two part, and whole for another source', () => {
		const held = path(way(0, 60));
		const turns = path([...way(0, 20), ...way(500, 30, 200)]);
		const out = joined(held, 0, turns);
		expect(out.hops[10].path).toEqual(held.hops[10].path);
		expect(out.hops.at(-1)!.path[1]).toEqual(turns.hops.at(-1)!.path[1]);
		expect(out.hops.every((h) => h.path[1][1] <= turns.hops.at(-1)!.path[1][1])).toBe(true);
		expect(joined(held, 0, path(way(0, 10), { source: 'statistics' })).hops).toHaveLength(10);
	});

	it('ends where the later answer ends', () => {
		const out = joined(path(way(0, 100)), 0, path(way(0, 30, 5)));
		expect(out.hops.length).toBeLessThanOrEqual(32);
	});

	it('draws 90 s of it on the map, other ways within the same time', () => {
		// 45 km/h: 2 s a hop.
		const line = mapLine(way(0, 120), [way(250, 80, 40), way(2000, 10, 40)]);
		expect(line.hops.length).toBeGreaterThanOrEqual(44);
		expect(line.hops.length).toBeLessThanOrEqual(45);
		expect(line.branches).toHaveLength(1);
		expect(line.branches[0].length).toBeLessThan(37);
	});
});
