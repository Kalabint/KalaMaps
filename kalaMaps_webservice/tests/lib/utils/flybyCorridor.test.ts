import { describe, it, expect } from 'vitest';
import {
	cumulativeM,
	decimate,
	haversineM,
	rebuildReason,
	snapForward,
	usablePrediction,
	firstAhead,
	trimTrail,
	mergeByTime,
	buildCorridorState,
	buildFlyByState,
	OFF_CORRIDOR_COOLDOWN_MS,
	MIN_CORRIDOR_KM,
	OFF_CORRIDOR_M,
	REFRESH_M,
	type Fix
} from '$lib/utils/flybyCorridor';

// The corridor is [where the device has been] ++ [where it is going], so these
// cover the joins: cumulative distance, the forward snap that a doubling-back
// route would otherwise break, and the trail window.

/** A line of points heading east at roughly `stepM` spacing. */
function line(n: number, stepM = 20, lon0 = 7.4, lat0 = 47.19): [number, number][] {
	const dLon = stepM / (111320 * Math.cos((lat0 * Math.PI) / 180));
	return Array.from({ length: n }, (_, i) => [lon0 + i * dLon, lat0] as [number, number]);
}

describe('usablePrediction', () => {
	const trail = line(5);

	it('keeps a prediction that starts where the device is', () => {
		const ahead = line(10, 20, 7.4 + 4 * (20 / (111320 * Math.cos((47.19 * Math.PI) / 180))));
		expect(usablePrediction(trail, ahead)).toHaveLength(10);
	});

	it('disowns one belonging to somewhere else entirely', () => {
		// futurePathData carries no device, so switching device in the picker leaves
		// the other device's forward path in the store. Joined to this trail it
		// would make the corridor a chord across everything in between.
		expect(usablePrediction(trail, line(10, 20, 8.5, 47.4))).toEqual([]);
	});

	it('starts at the device when the prediction begins behind it', () => {
		// Computed from a position 50 m back: vertices at 30, 50, 70, 90 ... m east,
		// the device at 80 m. Joined as is, the corridor ran back 50 m and forward.
		const m = 1 / (111320 * Math.cos((47.19 * Math.PI) / 180));
		const ahead = line(10, 20, 7.4 + 30 * m);
		const out = usablePrediction(trail, ahead);
		expect(out).toEqual(ahead.slice(3));
		expect(out[0][0]).toBeGreaterThan(trail[4][0]);
	});

	it('cuts at the nearest segment, whichever way the path bends', () => {
		const path: [number, number][] = [
			[7.4, 47.19],
			[7.401, 47.19],
			[7.401, 47.380],
			[7.4, 47.380]
		];
		expect(firstAhead([7.4012, 47.3796], path)).toBe(2);
		expect(firstAhead([7.3999, 47.19], path)).toBe(0);
		expect(firstAhead([7.3995, 47.3802], path)).toBe(4);
	});

	it('passes an empty prediction through', () => {
		expect(usablePrediction(trail, [])).toEqual([]);
	});

	it('has nothing to judge against without a trail', () => {
		const ahead = line(3);
		expect(usablePrediction([], ahead)).toEqual(ahead);
	});
});

describe('rebuildReason', () => {
	const base = { hasCorridor: true, movedM: 0, offM: 5, sinceForcedMs: 60_000 };

	it('builds the first corridor before anything has moved', () => {
		expect(rebuildReason({ ...base, hasCorridor: false })).toBe('first');
	});

	it('rebuilds on movement', () => {
		expect(rebuildReason({ ...base, movedM: REFRESH_M })).toBe('moved');
		expect(rebuildReason({ ...base, movedM: REFRESH_M - 1 })).toBeNull();
	});

	it('rebuilds when the snap says this is the wrong road', () => {
		// Replayed on a recorded journey the snap is p50 9 m, p90 16-20 m, so past
		// OFF_CORRIDOR_M the corridor ahead is a prediction that forked away.
		expect(rebuildReason({ ...base, offM: OFF_CORRIDOR_M + 1 })).toBe('off-corridor');
		expect(rebuildReason({ ...base, offM: OFF_CORRIDOR_M })).toBeNull();
		expect(rebuildReason({ ...base, offM: 20 })).toBeNull();
	});

	it('will not force a second rebuild inside the cooldown', () => {
		// A device genuinely nowhere near a corridor stays off it after a rebuild;
		// without this it would post one every fix.
		expect(
			rebuildReason({ ...base, offM: 500, sinceForcedMs: OFF_CORRIDOR_COOLDOWN_MS - 1 })
		).toBeNull();
		expect(rebuildReason({ ...base, offM: 500, sinceForcedMs: OFF_CORRIDOR_COOLDOWN_MS })).toBe(
			'off-corridor'
		);
	});

	it('lets movement through even inside the cooldown', () => {
		expect(rebuildReason({ ...base, movedM: 300, offM: 500, sinceForcedMs: 0 })).toBe('moved');
	});

	it('says nothing when there is no snap to judge', () => {
		expect(rebuildReason({ ...base, offM: null })).toBeNull();
	});
});

describe('haversineM', () => {
	it('measures a known short hop', () => {
		// 0.001 degrees of latitude is ~111 m anywhere.
		expect(haversineM(7.4, 47.19, 7.4, 47.191)).toBeCloseTo(111, 0);
	});
});

describe('cumulativeM', () => {
	it('starts at zero and accumulates', () => {
		const c = cumulativeM(line(4, 25));
		expect(c[0]).toBe(0);
		expect(c[3]).toBeCloseTo(75, 0);
	});
});

describe('decimate', () => {
	it('thins to the step while keeping both ends', () => {
		const pts = line(101, 5); // 500 m at 5 m spacing
		const d = decimate(pts, 15);
		expect(d[0]).toEqual(pts[0]);
		expect(d[d.length - 1]).toEqual(pts[pts.length - 1]);
		expect(d.length).toBeLessThan(pts.length / 2);
		// Every kept pair except the final one is at least a step apart, and no
		// pair is more than two steps: nothing is dropped that carried distance.
		for (let i = 1; i < d.length - 1; i++) {
			const gap = haversineM(d[i - 1][0], d[i - 1][1], d[i][0], d[i][1]);
			expect(gap).toBeGreaterThanOrEqual(15);
			expect(gap).toBeLessThanOrEqual(30);
		}
	});

	it('leaves a two-point line alone', () => {
		const pts = line(2, 5);
		expect(decimate(pts, 15)).toEqual(pts);
	});
});

describe('snapForward', () => {
	const coords = line(200, 20);
	const cum = cumulativeM(coords);

	it('finds the position on the corridor', () => {
		const s = snapForward(coords, cum, coords[50][0], coords[50][1], 0);
		expect(s.idx).toBe(50);
		expect(s.km).toBeCloseTo(1.0, 2);
		expect(s.offM).toBeLessThan(1);
	});

	it('does not jump back to an earlier pass of the same place', () => {
		// A corridor that returns to its own start: naive nearest would snap home.
		const there = line(100, 20);
		const back = there.slice().reverse();
		const loop = [...there, ...back];
		const loopCum = cumulativeM(loop);
		const atStartAgain = loop[loop.length - 1];
		const s = snapForward(loop, loopCum, atStartAgain[0], atStartAgain[1], 150);
		expect(s.idx).toBeGreaterThan(150);
		expect(s.km).toBeGreaterThan(3);
	});

	it('reports how far off the corridor the fix is', () => {
		const s = snapForward(coords, cum, coords[10][0], coords[10][1] + 0.002, 0);
		expect(s.offM).toBeGreaterThan(150);
	});
});

describe('trimTrail', () => {
	const fixes: Fix[] = line(500, 20).map(([lon, lat], i) => ({ lon, lat, kmh: 100, t: i }));

	it('keeps only the last trail window', () => {
		const t = trimTrail(fixes, 2); // 2 km of a 10 km track
		const km = cumulativeM(t.map((f) => [f.lon, f.lat]));
		expect(km[km.length - 1] / 1000).toBeLessThanOrEqual(2.05);
		expect(km[km.length - 1] / 1000).toBeGreaterThan(1.9);
		expect(t[t.length - 1]).toEqual(fixes[fixes.length - 1]);
	});

	it('keeps everything when the track is shorter than the window', () => {
		expect(trimTrail(fixes.slice(0, 5), 6).length).toBe(5);
	});
});

describe('mergeByTime', () => {
	const f = (t: number, tag = 'held') => ({ t, tag });

	it('fills a hole in the middle, in time order', () => {
		const held = [f(1), f(2), f(9), f(10)];
		const out = mergeByTime(held, [f(5, 'new'), f(3, 'new'), f(7, 'new')]);
		expect(out.map((x) => x.t)).toEqual([1, 2, 3, 5, 7, 9, 10]);
	});

	it('keeps the held fix on a repeat and counts a repeat inside the batch once', () => {
		const out = mergeByTime([f(1), f(2)], [f(2, 'new'), f(3, 'new'), f(3, 'dup')]);
		expect(out).toEqual([f(1), f(2), f(3, 'new')]);
	});

	it('adds before, after and into an empty list', () => {
		expect(mergeByTime([f(5)], [f(9, 'n'), f(1, 'n')]).map((x) => x.t)).toEqual([1, 5, 9]);
		expect(mergeByTime([], [f(2), f(1)]).map((x) => x.t)).toEqual([1, 2]);
	});

	it('nothing new: same length, a copy', () => {
		const held = [f(1), f(2)];
		const out = mergeByTime(held, [f(1, 'new')]);
		expect(out).toEqual(held);
		expect(out).not.toBe(held);
	});
});

describe('buildFlyByState', () => {
	const trail: Fix[] = line(100, 20).map(([lon, lat], i) => ({ lon, lat, kmh: 90 + i * 0.1, t: i }));
	const ahead = line(100, 20, 7.4 + 0.0265, 47.19); // continues past the trail

	/** One route-stats position per 40 m, all mass in the 100-102 km/h bucket. */
	function stubStats(routeKm: number) {
		const edges = Array.from({ length: 96 }, (_, k) => k * 2);
		const cdf = edges.map((_, k) => (k <= 50 ? 0 : 1));
		const positions = Array.from({ length: Math.round((routeKm * 1000) / 40) }, (_, i) => ({
			pos: i,
			cum_km: (i * 40) / 1000,
			n: 120,
			t: 360,
			cdf
		}));
		return { mode: 'speed', edges, cells_total: positions.length, cells_matched: positions.length, positions };
	}

	const fakeFetch = (async (_url: string, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body ?? '{}'));
		const coords: [number, number][] = body.coords;
		const cum = cumulativeM(coords);
		return {
			ok: true,
			json: async () => stubStats(cum[cum.length - 1] / 1000)
		};
	}) as unknown as typeof fetch;

	it('puts the device at the junction of trail and prediction', async () => {
		const s = await buildFlyByState(trail, ahead, fakeFetch);
		expect(s.error).toBeNull();
		expect(s.corridor).not.toBeNull();
		// The trail is 99 hops of 20 m.
		expect(s.positionKm).toBeCloseTo(1.98, 2);
		expect(s.predictionFromKm).toBeCloseTo(s.positionKm, 6);
		expect(s.corridor!.routeKm).toBeGreaterThan(s.positionKm);
	});

	it('an out-and-back trail keeps each fix on its own leg', async () => {
		// 1 km east, then back west along the same road 3 m to the north: the return
		// leg's vertices are as near the outbound fixes as their own. Snapped to the
		// nearest vertex, an outbound fix landed on the return leg, km ahead.
		// Fixes every 5 m, thinned to 15 m; the return leg's vertices fall between
		// the outbound ones, 7.5 m along and 3 m across, nearer than the fix's own.
		const dLon = 1 / (111320 * Math.cos((47.19 * Math.PI) / 180));
		const out = line(201, 5);
		const back = line(201, 5, 7.4 + 7.5 * dLon, 47.19 + 3 / 110540).reverse();
		const fixes: Fix[] = [...out, ...back].map(([lon, lat], i) => ({ lon, lat, kmh: 50, t: i * 360 }));
		const s = await buildFlyByState(fixes, [], fakeFetch);
		expect(s.error).toBeNull();
		const km = s.trail.map((p) => p.km);
		for (let i = 1; i < km.length; i++) expect(km[i]).toBeGreaterThanOrEqual(km[i - 1]);
		expect(km[40]).toBeCloseTo(0.2, 2);
		expect(km[200]).toBeCloseTo(1.0, 2);
		expect(km[km.length - 1]).toBeCloseTo(s.positionKm, 6);
		expect(s.positionKm).toBeCloseTo(2.0, 1);
	});

	it('reports no prediction when there is none', async () => {
		const s = await buildFlyByState(trail, [], fakeFetch);
		expect(s.predictionFromKm).toBeNull();
		expect(s.predictedKmh).toEqual([]);
	});

	it("carries the prediction's step speeds onto the corridor's own vertices", async () => {
		// Computed 50 m behind the device: vertices at -50, -30, -10, +10 ... m, so the
		// device stands on step 2 and the corridor's prediction starts at vertex 3.
		// Step k's speed is k, so each hop shows which step it took.
		const m = 1 / (111320 * Math.cos((47.19 * Math.PI) / 180));
		const behind = line(40, 20, trail[trail.length - 1].lon - 50 * m);
		const kmh = behind.slice(1).map((_, k) => k);
		const s = await buildFlyByState(trail, behind, fakeFetch, {}, kmh);
		const at = s.positionIdx;
		expect(s.predictedKmh).toHaveLength(s.coords.length);
		expect(s.predictedKmh.slice(0, at).every((v) => v === null)).toBe(true);
		expect(s.predictedKmh[at]).toBe(2);
		expect(s.predictedKmh.slice(at + 1, -1)).toEqual(kmh.slice(3));
		expect(s.predictedKmh[s.coords.length - 1]).toBeNull();
	});

	it('carries the trail as distance-along and speed', async () => {
		const s = await buildFlyByState(trail, ahead, fakeFetch);
		expect(s.trail.length).toBe(trail.length);
		expect(s.trail[0].km).toBe(0);
		expect(s.trail[s.trail.length - 1].km).toBeCloseTo(s.positionKm, 6);
		expect(s.speedKmh).toBeCloseTo(trail[trail.length - 1].kmh, 6);
	});

	it('measures the trail on the corridor, not on the raw fixes', async () => {
		// 5 m steps with 4 m of alternating lateral scatter: raw length far over the 15 m thinned one.
		const jitter: Fix[] = Array.from({ length: 400 }, (_, i) => ({
			lon: 7.4 + i * 0.0000658,
			lat: 47.19 + (i % 2 ? 0.000036 : 0),
			kmh: 50,
			t: i
		}));
		const rawKm = cumulativeM(jitter.map((f) => [f.lon, f.lat]))[jitter.length - 1] / 1000;
		const s = await buildFlyByState(jitter, [], fakeFetch);
		expect(rawKm - s.positionKm).toBeGreaterThan(0.3);
		expect(s.trail[s.trail.length - 1].km).toBeCloseTo(s.positionKm, 6);
		for (let i = 1; i < s.trail.length; i++)
			expect(s.trail[i].km).toBeGreaterThanOrEqual(s.trail[i - 1].km);
	});

	it('refuses a corridor with nothing in it', async () => {
		const s = await buildFlyByState([], [], fakeFetch);
		expect(s.error).toBe('not enough track yet');
		expect(s.corridor).toBeNull();
	});

	it('refuses one too short to have shape', async () => {
		// A device on foot: columnCountAt floors at one column, so this would
		// otherwise draw a single cell's distribution across the whole canvas.
		const crawl: Fix[] = line(4, 20).map(([lon, lat], i) => ({ lon, lat, kmh: 4, t: i }));
		const s = await buildFlyByState(crawl, [], fakeFetch);
		expect(s.error).toBe('not enough track yet');
		expect(s.corridor).toBeNull();
	});

	it('draws one just past the floor', async () => {
		const walked: Fix[] = line(12, 20).map(([lon, lat], i) => ({ lon, lat, kmh: 4, t: i }));
		const s = await buildFlyByState(walked, [], fakeFetch);
		expect(s.error).toBeNull();
		expect(s.corridor!.routeKm).toBeGreaterThanOrEqual(MIN_CORRIDOR_KM);
		expect(s.corridor!.grid.nCols).toBeGreaterThanOrEqual(10);
	});

	it('surfaces the endpoint error instead of drawing', async () => {
		const failing = (async () => ({
			ok: false,
			status: 400,
			json: async () => ({ error: 'Route too short' })
		})) as unknown as typeof fetch;
		const s = await buildFlyByState(trail, ahead, failing);
		expect(s.error).toBe('Route too short');
		expect(s.corridor).toBeNull();
	});

	// A planned route and a replayed track are geometry with no live device on
	// them, so they price through buildCorridorState directly.
	describe('buildCorridorState', () => {
		const planned = line(200, 20); // 4 km, as a planner would hand it over

		it('prices a polyline that has no cursor on it', async () => {
			const s = await buildCorridorState(planned, 0, fakeFetch);
			expect(s.error).toBeNull();
			expect(s.corridor!.routeKm).toBeCloseTo(3.98, 2);
			expect(s.positionKm).toBe(0);
			expect(s.trail).toEqual([]);
			expect(s.predictionFromKm).toBeNull();
			expect(s.speedKmh).toBe(0);
		});

		it('keeps the posted geometry so fixes can be snapped onto it later', async () => {
			const s = await buildCorridorState(planned, 0, fakeFetch);
			expect(s.coords.length).toBeGreaterThan(1);
			expect(s.cumM.length).toBe(s.coords.length);
			expect(s.cumM[s.cumM.length - 1] / 1000).toBeCloseTo(s.corridor!.routeKm, 6);
		});

		it('builds the same corridor the fly-by builds from the same geometry', async () => {
			const fixes: Fix[] = planned.map(([lon, lat], i) => ({ lon, lat, kmh: 0, t: i }));
			const viaFlyBy = await buildFlyByState(fixes, [], fakeFetch);
			const direct = await buildCorridorState(planned, 0, fakeFetch);
			expect(direct.corridor!.routeKm).toBeCloseTo(viaFlyBy.corridor!.routeKm, 6);
			expect(direct.corridor!.grid.nCols).toBe(viaFlyBy.corridor!.grid.nCols);
			expect(direct.sections.length).toBe(viaFlyBy.sections.length);
		});

		it('raises the speed axis to hold a cursor faster than the history', async () => {
			// The stub puts every cell's mass in the 100-102 km/h bucket.
			const slow = await buildCorridorState(planned, 0, fakeFetch);
			const fast = await buildCorridorState(planned, 160, fakeFetch);
			expect(fast.corridor!.topKmh).toBeGreaterThan(slow.corridor!.topKmh);
			expect(fast.corridor!.topKmh).toBeGreaterThanOrEqual(160);
		});

		it('refuses geometry too short to have shape', async () => {
			const s = await buildCorridorState(line(4, 20), 0, fakeFetch);
			expect(s.error).toBe('not enough track yet');
			expect(s.corridor).toBeNull();
		});

		it('surfaces the endpoint error instead of drawing', async () => {
			const failing = (async () => ({
				ok: false,
				status: 400,
				json: async () => ({ error: 'Route too short' })
			})) as unknown as typeof fetch;
			const s = await buildCorridorState(planned, 0, failing);
			expect(s.error).toBe('Route too short');
			expect(s.corridor).toBeNull();
		});
	});
});
