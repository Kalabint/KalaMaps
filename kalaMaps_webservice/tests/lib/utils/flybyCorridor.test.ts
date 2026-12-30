import { describe, it, expect, vi } from 'vitest';
import {
	leadIn,
	cumulativeM,
	decimate,
	haversineM,
	rebuildReason,
	offAheadM,
	piecewiseLinear,
	usablePrediction,
	firstAhead,
	anchorPrediction,
	MIN_JOIN_M,
	trimTrail,
	TRAIL_MAX_FIXES,
	mergeByTime,
	buildCorridorState,
	NOT_MOVING,
	NO_TRACK,
	buildFlyByState,
	OFF_CORRIDOR_COOLDOWN_MS,
	MIN_CORRIDOR_KM,
	OFF_CORRIDOR_M,
	REFRESH_M,
	type Fix
} from '$lib/utils/flybyCorridor';

// The corridor is [where the device has been] ++ [where it is going], so these
// cover the joins: cumulative distance, the distance to the road ahead, the map
// from the posted polyline onto the feed's axis, and the trail window.

/** Fixes along `coords` whose x is the polyline's own distance, km. */
function fixesAlong(coords: [number, number][], kmh = 90): Fix[] {
	const cum = cumulativeM(coords);
	return coords.map(([lon, lat], i) => ({ lon, lat, kmh, t: i * 1000, x: cum[i] / 1000 }));
}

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
	const base = {
		hasCorridor: true,
		movedKm: 0,
		offM: 5 as number | null,
		sinceForcedMs: 60_000,
		pastEnd: false
	};

	it('builds the first corridor before anything has moved', () => {
		expect(rebuildReason({ ...base, hasCorridor: false })).toBe('first');
	});

	it('rebuilds on movement', () => {
		expect(rebuildReason({ ...base, movedKm: REFRESH_M / 1000 })).toBe('moved');
		expect(rebuildReason({ ...base, movedKm: (REFRESH_M - 1) / 1000 })).toBeNull();
	});

	it('rebuilds when the road ahead is not the one the device is on', () => {
		// Replayed on a recorded journey the distance is p50 9 m, p90 16-20 m, so past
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
		expect(rebuildReason({ ...base, movedKm: 0.3, offM: 500, sinceForcedMs: 0 })).toBe('moved');
	});

	it('says nothing when there is no road ahead to judge against', () => {
		expect(rebuildReason({ ...base, offM: null })).toBeNull();
	});

	it('rebuilds when the device has outrun the priced corridor, once per cooldown', () => {
		expect(rebuildReason({ ...base, pastEnd: true })).toBe('past-end');
		expect(rebuildReason({ ...base, pastEnd: true, sinceForcedMs: 1000 })).toBeNull();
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

describe('offAheadM', () => {
	const coords = line(200, 20);
	const cum = cumulativeM(coords);

	it('is the distance to the nearest vertex at or past the device on the axis', () => {
		const d = offAheadM(coords, cum, 1.0, coords[50][0], coords[50][1]);
		expect(d).toBeLessThan(1);
		const off = offAheadM(coords, cum, 1.0, coords[50][0], coords[50][1] + 0.002);
		expect(off).toBeGreaterThan(150);
	});

	it('is null when no vertex lies ahead', () => {
		expect(offAheadM(coords, cum, 5, coords[199][0], coords[199][1])).toBeNull();
	});

	it('judges by the axis, not by where the position is: a reversing device is far from what is ahead', () => {
		// x says 2 km driven, the position has gone back to the 1 km mark: the
		// vertices ahead on the axis (2 km on) are 1 km away.
		const d = offAheadM(coords, cum, 2.0, coords[50][0], coords[50][1]);
		expect(d).toBeGreaterThan(900);
	});
});

describe('piecewiseLinear', () => {
	it('interpolates, clamps the ends and survives a repeated x', () => {
		const xs = [0, 1, 1, 3];
		const ys = [0, 2, 5, 9];
		expect(piecewiseLinear(xs, ys, 0.5)).toBe(1);
		expect(piecewiseLinear(xs, ys, 2)).toBeCloseTo(7, 9);
		expect(piecewiseLinear(xs, ys, -1)).toBe(0);
		expect(piecewiseLinear(xs, ys, 9)).toBe(9);
	});
});

describe('trimTrail', () => {
	const fixes: Fix[] = fixesAlong(line(500, 20));

	it('keeps only the last trail window, by axis distance', () => {
		const t = trimTrail(fixes, 2); // 2 km of a 10 km track
		expect(t[t.length - 1].x - t[0].x).toBeLessThanOrEqual(2);
		expect(t[t.length - 1].x - t[0].x).toBeGreaterThan(1.95);
		expect(t[t.length - 1]).toEqual(fixes[fixes.length - 1]);
	});

	it('caps a standing car at TRAIL_MAX_FIXES, newest kept', () => {
		const parked: Fix[] = Array.from({ length: 20_000 }, (_, i) => ({
			lon: 8,
			lat: 47,
			kmh: 0,
			t: i * 100,
			x: 3
		}));
		const t = trimTrail(parked);
		expect(TRAIL_MAX_FIXES).toBe(10_000);
		expect(t.length).toBe(TRAIL_MAX_FIXES);
		expect(t[0].t).toBe(10_000 * 100);
		expect(t[t.length - 1]).toBe(parked[19_999]);
	});

	it('keeps everything when the track is shorter than the window', () => {
		expect(trimTrail(fixes.slice(0, 5), 6).length).toBe(5);
	});

	it('is not fooled by a position that doubles back: only x counts', () => {
		const back = fixes.map((f, i) => ({ ...f, lon: fixes[Math.max(0, 250 - Math.abs(i - 250))].lon }));
		expect(trimTrail(back, 2).length).toBe(trimTrail(fixes, 2).length);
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
	const trail: Fix[] = fixesAlong(line(100, 20)).map((f, i) => ({ ...f, kmh: 90 + i * 0.1 }));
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

	it('lays the response onto the feed axis: trail vertices at their fix x, predicted ones past the device', async () => {
		// The odometer reads 10 % more than the geometry: fix i is at 22 m * i.
		const odo = trail.map((f, i) => ({ ...f, x: i * 0.022 }));
		const junctionKm = cumulativeM(trail.map((f) => [f.lon, f.lat]))[99] / 1000;
		const edges = Array.from({ length: 96 }, (_, k) => k * 2);
		const cdf = edges.map((_, k) => (k <= 50 ? 0 : 1));
		const at = (cum_km: number, pos: number) => ({ pos, cum_km, n: 9, t: 30, cdf });
		const stub = (async () => ({
			ok: true,
			json: async () => ({
				mode: 'speed',
				edges,
				cells_total: 3,
				cells_matched: 3,
				// polyline km: the start, a trail vertex, the junction, 500 m of prediction
				positions: [
					at(0, 0),
					at(1.0, 50),
					at(junctionKm, 99),
					at(junctionKm + 0.5, 124)
				]
			})
		})) as unknown as typeof fetch;
		const s = await buildFlyByState(odo, ahead, stub);
		expect(s.error).toBeNull();
		const km = s.positions.map((p) => p.cum_km);
		expect(km[0]).toBeCloseTo(0, 6);
		// polyline 1.0 km lies between trail fixes whose x run 10 % longer
		expect(km[1]).toBeCloseTo(1.1, 2);
		expect(km[2]).toBeCloseTo(99 * 0.022, 3);
		// predicted: the newest fix's x plus the path length, which the odometer does not scale
		expect(km[3]).toBeCloseTo(99 * 0.022 + 0.5, 3);
		// the vertices' axis metres are what snapped consumers read
		expect(s.cumM[0]).toBe(0);
		expect(s.cumM[99] / 1000).toBeCloseTo(99 * 0.022, 3);
		expect(s.cumM[s.cumM.length - 1]).toBeGreaterThan(s.cumM[99]);
		for (let i = 1; i < s.cumM.length; i++) expect(s.cumM[i]).toBeGreaterThanOrEqual(s.cumM[i - 1]);
		expect(s.positionKm).toBeCloseTo(99 * 0.022, 6);
		expect(s.predictionFromKm).toBeCloseTo(s.positionKm, 6);
	});

	it('columns sit on a 20 m lattice of the axis, whatever the trail start', async () => {
		const late = trail.map((f) => ({ ...f, x: 123.456 + f.x }));
		const s = await buildFlyByState(late, ahead, fakeFetch);
		const c = s.corridor!;
		expect(c.originKm).toBeCloseTo(Math.floor(123.456 / 0.02) * 0.02, 9);
		expect(c.originKm!).toBeLessThanOrEqual(123.456);
		expect(((c.originKm! + c.routeKm) * 1000) % 20).toBeCloseTo(0, 4);
		expect(c.colM).toBeCloseTo(20, 6);
		// Sections are on the axis too.
		for (const sec of s.sections) expect(sec.km0).toBeGreaterThanOrEqual(c.originKm! - 1e-9);
	});

	it('a trail that reverses keeps the feed x: positions go back, x does not', async () => {
		// 1 km east, then back west along the road; the odometer keeps counting.
		const out = line(51, 20);
		const back = out.slice().reverse().slice(1);
		const fixes: Fix[] = [...out, ...back].map(([lon, lat], i) => ({
			lon,
			lat,
			kmh: 20,
			t: i * 1000,
			x: i * 0.02
		}));
		const s = await buildFlyByState(fixes, [], fakeFetch);
		expect(s.error).toBeNull();
		const km = s.trail.map((p) => p.km);
		for (let i = 1; i < km.length; i++) expect(km[i]).toBeGreaterThan(km[i - 1]);
		expect(km[km.length - 1]).toBeCloseTo(2.0, 6);
		expect(s.positionKm).toBeCloseTo(2.0, 6);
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
		const at = trail.length - 1;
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

	it("the trail's km are the fixes' own x, whatever the geometry thins to", async () => {
		// 5 m steps with 4 m of alternating lateral scatter: the thinned polyline is
		// shorter than the odometer, and the trail must not follow it.
		const jitter: Fix[] = Array.from({ length: 400 }, (_, i) => ({
			lon: 7.4 + i * 0.0000658,
			lat: 47.19 + (i % 2 ? 0.000036 : 0),
			kmh: 50,
			t: i,
			x: i * 0.005
		}));
		const s = await buildFlyByState(jitter, [], fakeFetch);
		expect(s.trail.map((p) => p.km)).toEqual(jitter.map((f) => f.x));
		expect(s.positionKm).toBeCloseTo(399 * 0.005, 9);
	});

	it('refuses a corridor with nothing in it', async () => {
		const s = await buildFlyByState([], [], fakeFetch);
		expect(s.error).toBe(NO_TRACK);
		expect(s.corridor).toBeNull();
	});

	it('refuses one too short to have shape', async () => {
		// A device on foot: columnCountAt floors at one column, so this would
		// otherwise draw a single cell's distribution across the whole canvas.
		const crawl: Fix[] = fixesAlong(line(4, 20), 4);
		const s = await buildFlyByState(crawl, [], fakeFetch);
		expect(s.error).toBe(NO_TRACK);
		expect(s.corridor).toBeNull();
	});

	it('draws one just past the floor', async () => {
		const walked: Fix[] = fixesAlong(line(12, 20), 4);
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
			const viaFlyBy = await buildFlyByState(fixesAlong(planned, 0), [], fakeFetch);
			const direct = await buildCorridorState(planned, 0, fakeFetch);
			// The fly-by lays columns on the axis lattice: at most one column longer.
			expect(Math.abs(direct.corridor!.routeKm - viaFlyBy.corridor!.routeKm)).toBeLessThanOrEqual(0.0201);
			expect(Math.abs(direct.corridor!.grid.nCols - viaFlyBy.corridor!.grid.nCols)).toBeLessThanOrEqual(1);
			expect(direct.sections.length).toBe(viaFlyBy.sections.length);
		});

		it('raises the speed axis to hold a cursor faster than the history', async () => {
			// The stub puts every cell's mass in the 100-102 km/h bucket.
			const slow = await buildCorridorState(planned, 0, fakeFetch);
			const fast = await buildCorridorState(planned, 160, fakeFetch);
			expect(fast.corridor!.topKmh).toBeGreaterThan(slow.corridor!.topKmh);
			expect(fast.corridor!.topKmh).toBeGreaterThanOrEqual(160);
		});

		it('sends no request for a parked device and says so', async () => {
			const here: [number, number] = [8.0, 47.0];
			const fetchSpy = vi.fn(fakeFetch);
			const s = await buildCorridorState([here, [...here] as [number, number]], 0, fetchSpy);
			expect(fetchSpy).not.toHaveBeenCalled();
			expect(s.error).toBe(NOT_MOVING);
			expect(s.corridor).toBeNull();
		});

		it('refuses geometry too short to have shape, without asking', async () => {
			const fetchImpl = vi.fn(fakeFetch);
			const s = await buildCorridorState(line(4, 20), 0, fetchImpl);
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(s.error).toBe(NO_TRACK);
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

describe('anchorPrediction', () => {
	/** `pts` as consecutive [from, to] segments, the k-th at k km/h. */
	const segs = (pts: [number, number][]) =>
		pts.slice(1).map((to, i) => ({ idx: i, path: [pts[i], to], speed: i }));
	const road = line(11, 100);
	const dLat = (m: number) => m / 111320;
	/** `m` metres east along `road`, `side` metres north of it. */
	const at = (m: number, side = 0): [number, number] => [
		road[0][0] + ((road[1][0] - road[0][0]) * m) / 100,
		road[0][1] + dLat(side)
	];
	const lengthM = (s: { path: number[][] }[]) =>
		s.reduce((sum, { path: [a, b] }) => sum + haversineM(a[0], a[1], b[0], b[1]), 0);

	it('starts at a car part-way along, drops what is behind, keeps speeds with their hops', () => {
		const input = segs(road);
		const before = structuredClone(input);
		const here = at(250);
		const out = anchorPrediction(input, here);
		expect(out[0]).toEqual({ idx: 2, path: [here, road[3]], speed: 2 });
		expect(out.slice(1)).toEqual(input.slice(3));
		expect(input).toEqual(before);
	});

	it('joins a car beside the path to the vertex ahead, not the one behind', () => {
		const here = at(205, 8);
		expect(anchorPrediction(segs(road), here)[0]).toEqual({
			idx: 2,
			path: [here, road[3]],
			speed: 2
		});
	});

	it('joins past a vertex under MIN_JOIN_M away, unless it is the last', () => {
		const here = at(300 - MIN_JOIN_M + 1);
		const out = anchorPrediction(segs(road), here);
		expect(out[0]).toEqual({ idx: 2, path: [here, road[4]], speed: 2 });
		expect(out[1].idx).toBe(4);
		const end = at(999);
		expect(anchorPrediction(segs(road), end)).toEqual([
			{ idx: 9, path: [end, road[10]], speed: 9 }
		]);
	});

	it('draws from a car just short of the start to the first vertex', () => {
		const here = at(-20);
		const out = anchorPrediction(segs(road), here);
		expect(out[0]).toEqual({ idx: 0, path: [here, road[0]], speed: 0 });
		expect(out.slice(1)).toEqual(segs(road));
	});

	it('gives nothing past the end or further than OFF_CORRIDOR_M off', () => {
		expect(anchorPrediction(segs(road), at(1010))).toEqual([]);
		expect(anchorPrediction(segs(road), at(250, OFF_CORRIDOR_M + 5))).toEqual([]);
		expect(anchorPrediction(segs(road), at(250, OFF_CORRIDOR_M - 5))).not.toEqual([]);
	});

	it('gives nothing for nothing', () => {
		expect(anchorPrediction([], at(0))).toEqual([]);
	});

	it('keeps the near part of a path that loops back near its start', () => {
		const loop = [at(0), at(200), at(200, 100), at(0, 100), at(0, 20), at(100, 20)];
		const here = at(50, 3);
		const out = anchorPrediction(segs(loop), here);
		expect(out[0]).toEqual({ idx: 0, path: [here, loop[1]], speed: 0 });
		expect(out).toHaveLength(loop.length - 1);
	});

	it('only ever shortens as the car moves along, and always starts at the car', () => {
		const bend = [...line(6, 100), at(560, 60), at(600, 140)];
		const input = segs(bend);
		let prev = Infinity;
		for (let m = 0; m < 500; m += 1) {
			const here = at(m, 4);
			const out = anchorPrediction(input, here);
			expect(out[0].path[0]).toEqual(here);
			const len = lengthM(out);
			expect(len).toBeLessThanOrEqual(prev);
			prev = len;
		}
	});
});

describe('leadIn', () => {
	const segments = [{ path: [[2, 0], [3, 0]], speed: 50 }];

	it('leads in from the vehicle over the fixes it has yet to reach', () => {
		const at = { lng: 0, lat: 0, ahead: [{ lng: 1, lat: 0, speed: 30 }, { lng: 2, lat: 0 }] };
		expect(leadIn(segments, at)).toEqual([
			{ path: [[0, 0], [1, 0]], speed: 30 },
			{ path: [[1, 0], [2, 0]], speed: 50 },
			segments[0]
		]);
	});

	it('is the forecast itself without a follow, and nothing without a forecast', () => {
		expect(leadIn(segments, null)).toBe(segments);
		expect(leadIn([], { lng: 0, lat: 0, ahead: [{ lng: 1, lat: 0 }] })).toEqual([]);
	});
});
