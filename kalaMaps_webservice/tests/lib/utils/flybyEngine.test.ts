import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { futurePathData } from '$lib/stores/shared';
import { cumulativeM, emptyState, NO_TRACK, type FlyByState } from '$lib/utils/flybyCorridor';
import { placeFixes } from '$lib/utils/flybyEngine';
import type { Corridor } from '$lib/components/insights/flyby';

// The network build is the only thing stubbed: trimTrail, offAheadM and
// rebuildReason stay real, because what is under test is the decision between
// them and a rebuild.
const buildFlyByState = vi.fn();
vi.mock('$lib/utils/flybyCorridor', async () => {
	const actual =
		await vi.importActual<typeof import('$lib/utils/flybyCorridor')>('$lib/utils/flybyCorridor');
	return { ...actual, buildFlyByState: (...a: unknown[]) => buildFlyByState(...a) };
});
vi.mock('$lib/utils/future_path.js', () => ({
	updateFuturePath: vi.fn(),
	clearFuturePath: vi.fn()
}));

const { createFlyBy: create } = await import('$lib/utils/flybyEngine');

// Every engine follows the one global prediction store; destroy each after its test.
const engines: ReturnType<typeof create>[] = [];
function createFlyBy() {
	const e = create();
	engines.push(e);
	return e;
}

/** A due-east line at 47 N; 0.001 deg of longitude is ~75.9 m here. */
const COORDS: [number, number][] = Array.from(
	{ length: 40 },
	(_, i) => [8 + i * 0.001, 47] as [number, number]
);

/** A priced corridor along COORDS; `withPrediction` says the road ahead is predicted. */
function builtState(withPrediction = false): FlyByState {
	return {
		...emptyState(),
		corridor: { routeKm: 3, colM: 20, originKm: 0 } as unknown as Corridor,
		coords: COORDS,
		cumM: cumulativeM(COORDS),
		predictionFromKm: withPrediction ? 0 : null
	};
}

function fix(
	lon: number,
	tSec: number,
	kmh = 50,
	attributes?: Record<string, unknown>,
	lat = 47
) {
	return {
		longitude: lon,
		latitude: lat,
		speed: kmh / 1.852,
		fixTime: new Date(tSec * 1000).toISOString(),
		...(attributes ? { attributes } : {})
	};
}

/** Lets a resolved build land. */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createFlyBy', () => {
	afterEach(() => {
		while (engines.length) engines.pop()!.destroy();
		futurePathData.set([]);
	});

	beforeEach(() => {
		buildFlyByState.mockReset();
		buildFlyByState.mockResolvedValue(builtState());
	});

	it('builds on the first fix and publishes the result', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		expect(get(fly).coords).toHaveLength(COORDS.length);
	});

	it("builds on the prediction's path and hands its step speeds over with it", async () => {
		futurePathData.set([
			{ path: [[8.0, 47], [8.001, 47]], speed_kmh: 50 },
			{ path: [[8.001, 47], [8.002, 47]], speed_kmh: 55 }
		]);
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		const [, ahead, , , kmh] = buildFlyByState.mock.calls[0];
		expect(ahead).toEqual([
			[8.0, 47],
			[8.001, 47],
			[8.002, 47]
		]);
		expect(kmh).toEqual([50, 55]);
	});

	it('ignores a repeat of the same fixTime', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		fly.tick(fix(8.0, 1000));
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
	});

	it('advances the cursor by the fix, rebuilding nothing, while the device stays under REFRESH_M', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());

		// ~152 m along the line: under REFRESH_M (250), so no second build.
		fly.tick(fix(8.002, 1010, 80));
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
		const s = get(fly);
		expect(s.positionKm).toBeGreaterThan(0.1);
		expect(s.positionKm).toBeLessThan(0.2);
		expect(s.speedKmh).toBeCloseTo(80, 5);
		expect(s.trail[s.trail.length - 1]).toEqual({
			km: s.positionKm,
			kmh: 80,
			t: 1_010_000,
			lon: 8.002,
			lat: 47
		});
	});

	it('rebuilds once REFRESH_M of travel has accumulated', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		// ~304 m along the line.
		fly.tick(fix(8.004, 1020));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
	});

	it('reset drops the corridor so the next fix builds again', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		fly.reset();
		expect(get(fly).corridor).toBeNull();
		fly.tick(fix(8.0, 1000));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
	});

	it('does nothing without a position', () => {
		const fly = createFlyBy();
		fly.tick(null);
		fly.tick({ longitude: null, latitude: 47 });
		expect(buildFlyByState).not.toHaveBeenCalled();
	});

	it('rebuilds at once on seeded history, merged with the held fixes by time', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.01, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		fly.seed([fix(8.0, 900), fix(8.005, 950), fix(8.02, 2000)]);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		const trail = buildFlyByState.mock.calls[1][0] as { t: number }[];
		expect(trail.map((f) => f.t)).toEqual([900_000, 950_000, 1_000_000, 2_000_000]);
	});

	it('a backfilled batch fills the hole between two held fixes', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		// The socket came back ~304 m on: a rebuild across the hole.
		fly.tick(fix(8.004, 1100));
		await vi.waitFor(() => expect(get(fly.status).building).toBe(false));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		// The batch: the hole, plus the overlap repeating both ends.
		fly.seed([fix(8.0, 1000), fix(8.001, 1025), fix(8.002, 1050), fix(8.003, 1075), fix(8.004, 1100)]);
		expect(buildFlyByState).toHaveBeenCalledTimes(3);
		const trail = buildFlyByState.mock.calls[2][0] as { t: number }[];
		expect(trail.map((f) => f.t / 1000)).toEqual([1000, 1025, 1050, 1075, 1100]);
	});

	it('a batch with nothing new rebuilds nothing', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		fly.seed([fix(8.0, 1000)]);
		fly.seed([]);
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
	});

	it('a batch landing while a build runs rebuilds once that build is done', async () => {
		let finish: (s: FlyByState) => void = () => {};
		buildFlyByState.mockReturnValueOnce(new Promise<FlyByState>((r) => (finish = r)));
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		fly.seed([fix(7.999, 990)]);
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
		finish(builtState());
		await vi.waitFor(() => expect(buildFlyByState).toHaveBeenCalledTimes(2));
		const trail = buildFlyByState.mock.calls[1][0] as { t: number }[];
		expect(trail.map((f) => f.t / 1000)).toEqual([990, 1000]);
	});

	it('a tick of a fix a batch already brought is ignored', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		fly.seed([fix(8.001, 1010)]);
		await vi.waitFor(() => expect(get(fly.status).building).toBe(false));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		// The socket's keyframe repeats the batch's newest fix: no second trail point.
		const held = get(fly).trail.length;
		fly.tick(fix(8.001, 1010));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(get(fly).trail).toHaveLength(held);
	});

	it('rebuilds when a new prediction leaves the corridor ahead, not when it stays on it', async () => {
		buildFlyByState.mockResolvedValue(builtState(true));
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
		// Along the corridor: no rebuild.
		futurePathData.set([{ path: [[8.0, 47], [8.002, 47]], speed_kmh: 50 }]);
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
		// ~110 m north of it: rebuild.
		futurePathData.set([{ path: [[8.0, 47], [8.002, 47.001]], speed_kmh: 50 }]);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
	});

	describe('the cursor belongs to the feed', () => {
		it('on a road with no prediction x advances on every fix and no rebuild lands', async () => {
			const fly = createFlyBy();
			fly.tick(fix(8.0, 1000));
			await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
			expect(get(fly).predictionFromKm).toBeNull();
			let prev = get(fly).positionKm;
			// ~30 m a fix, 6 fixes: under REFRESH_M in all.
			for (let i = 1; i <= 6; i++) {
				fly.tick(fix(8 + i * 0.0004, 1000 + i));
				const x = get(fly).positionKm;
				expect(x).toBeGreaterThan(prev);
				prev = x;
			}
			expect(buildFlyByState).toHaveBeenCalledTimes(1);
		});

		it('a rebuild landing does not move the cursor or the trail', async () => {
			let finish: (s: FlyByState) => void = () => {};
			buildFlyByState.mockReturnValueOnce(new Promise<FlyByState>((r) => (finish = r)));
			const fly = createFlyBy();
			fly.tick(fix(8.0, 1000));
			fly.tick(fix(8.001, 1005));
			fly.tick(fix(8.002, 1010));
			const before = get(fly);
			// A corridor whose geometry knows nothing of the fixes' x.
			finish({ ...builtState(), positionKm: 99, trail: [], speedKmh: 1 });
			await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());
			const after = get(fly);
			expect(after.positionKm).toBe(before.positionKm);
			expect(after.speedKmh).toBe(before.speedKmh);
			expect(after.trail).toEqual(before.trail);
		});

		it('reads x from the feed: tripOdometer, not the geometry', async () => {
			const fly = createFlyBy();
			fly.tick(fix(8.0, 1000, 50, { tripOdometer: 5000 }));
			fly.tick(fix(8.0004, 1002, 50, { tripOdometer: 5100 }));
			fly.tick(fix(8.0008, 1004, 50, { tripOdometer: 5300 }));
			expect(fly.source).toBe('tripOdometer');
			expect(get(fly).positionKm).toBeCloseTo(0.3, 9);
			expect(get(fly).trail.map((p) => p.km)).toEqual([0, expect.closeTo(0.1, 9), expect.closeTo(0.3, 9)]);
		});

		it('a car that leaves the predicted road triggers one rebuild per cooldown', async () => {
			buildFlyByState.mockResolvedValue(builtState(true));
			const fly = createFlyBy();
			fly.tick(fix(8.0, 1000));
			await flush();
			expect(buildFlyByState).toHaveBeenCalledTimes(1);
			// ~111 m north of the road, creeping east a metre a second: 9 s, inside the cooldown.
			for (let i = 1; i <= 9; i++) {
				fly.tick(fix(8.0 + i * 0.000013, 1000 + i, 20, undefined, 47.001));
				await flush();
			}
			expect(buildFlyByState).toHaveBeenCalledTimes(2);
			// Still off after the cooldown: one more, not one per fix.
			for (let i = 10; i <= 19; i++) {
				fly.tick(fix(8.0 + i * 0.000013, 1000 + i, 20, undefined, 47.001));
				await flush();
			}
			expect(buildFlyByState).toHaveBeenCalledTimes(3);
		});

		it('a car reversing while the odometer counts: x never decreases, one rebuild per cooldown', async () => {
			buildFlyByState.mockResolvedValue(builtState(true));
			const fly = createFlyBy();
			let odo = 0;
			let lon = 8.0;
			const xs: number[] = [];
			const at = (t: number, dLon: number, dOdo: number) => {
				lon += dLon;
				odo += dOdo;
				fly.tick(fix(lon, 1000 + t, 10, { tripOdometer: odo }));
				xs.push(get(fly).positionKm);
			};
			at(0, 0, 0);
			await flush();
			// Five fixes forward, ~10 m each.
			for (let t = 1; t <= 5; t++) {
				at(t, 0.00013, 10);
				await flush();
			}
			// Then 40 s backwards along the road, 4 m a fix: positions go back, the odometer does not.
			for (let t = 6; t <= 45; t++) {
				at(t, -0.000053, 4);
				await flush();
			}
			for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1]);
			const trail = get(fly).trail;
			for (let i = 1; i < trail.length; i++) {
				expect(trail[i].km).toBeGreaterThan(trail[i - 1].km);
				expect(trail[i].t).toBeGreaterThan(trail[i - 1].t);
			}
			// The odometer travelled 50 + 160 m: under REFRESH_M, so only the first build
			// and the off-corridor ones, each at least a cooldown after the one before.
			const times = buildFlyByState.mock.calls.map(
				(c) => (c[0] as { t: number }[]).slice(-1)[0].t
			);
			expect(times.length).toBeGreaterThan(1);
			for (let i = 2; i < times.length; i++)
				expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(10_000);
			expect(times.length).toBeLessThanOrEqual(1 + Math.ceil(45 / 10));
		});

		it('asks again with the fix that reaches MIN_CORRIDOR_KM, then every 20 m', async () => {
			buildFlyByState.mockResolvedValue({ ...emptyState(), error: NO_TRACK });
			const fly = createFlyBy();
			// A second apart: every retry below is inside the cooldown and REFRESH_M.
			const at = async (t: number, metres: number) => {
				fly.tick(fix(8.0 + t * 0.00001, 1000 + t, 50, { tripOdometer: metres }));
				await flush();
			};
			await at(0, 0);
			await at(1, 120);
			await at(2, 199);
			expect(buildFlyByState).toHaveBeenCalledTimes(1);
			await at(3, 200);
			expect(buildFlyByState).toHaveBeenCalledTimes(2);
			// That one failed too: no attempt per fix, one per 20 m of travel.
			await at(4, 210);
			await at(5, 219);
			expect(buildFlyByState).toHaveBeenCalledTimes(2);
			await at(6, 220);
			expect(buildFlyByState).toHaveBeenCalledTimes(3);
			await at(7, 230);
			await at(8, 240);
			expect(buildFlyByState).toHaveBeenCalledTimes(4);
		});

		it('a parked car at 10 Hz does not ask for a corridor on every fix', async () => {
			buildFlyByState.mockResolvedValue({ ...emptyState(), error: NO_TRACK });
			const fly = createFlyBy();
			for (let i = 0; i < 600; i++) {
				fly.tick(fix(8.0, 1000 + i / 10, 0));
				if (i % 10 === 0) await flush();
			}
			await flush();
			// One now, then at most one per cooldown over the 60 s.
			expect(buildFlyByState.mock.calls.length).toBeLessThanOrEqual(8);
			expect(buildFlyByState.mock.calls.length).toBeGreaterThanOrEqual(2);
		});
	});
});

describe('a shared engine between two pages', () => {
	const body = () => ({ accel: true });
	beforeEach(() => {
		buildFlyByState.mockReset();
		buildFlyByState.mockResolvedValue(builtState());
	});
	afterEach(() => {
		while (engines.length) engines.pop()!.destroy();
		futurePathData.set([]);
	});

	async function withCorridor() {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await flush();
		return fly;
	}

	it('the same statistics on return: the corridor stays and nothing is asked', async () => {
		const fly = await withCorridor();
		fly.attach()();
		fly.attach();
		expect(get(fly).corridor).not.toBeNull();
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
	});

	it('other statistics swap in later, the old corridor staying meanwhile', async () => {
		const fly = await withCorridor();
		const old = get(fly).corridor;
		let finish: (s: FlyByState) => void = () => {};
		buildFlyByState.mockReturnValueOnce(new Promise<FlyByState>((r) => (finish = r)));
		fly.attach(body);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(buildFlyByState.mock.calls[1][3]).toEqual({ accel: true });
		expect(get(fly).corridor).toBe(old);
		const next = builtState();
		finish(next);
		await flush();
		expect(get(fly).corridor).toBe(next.corridor);
	});

	it('a build started for the page left behind is dropped', async () => {
		let finishOld: (s: FlyByState) => void = () => {};
		let finishNew: (s: FlyByState) => void = () => {};
		buildFlyByState
			.mockReturnValueOnce(new Promise<FlyByState>((r) => (finishOld = r)))
			.mockReturnValueOnce(new Promise<FlyByState>((r) => (finishNew = r)));
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		fly.attach(body);
		const fresh = builtState();
		finishNew(fresh);
		await flush();
		finishOld(builtState());
		await flush();
		expect(get(fly).corridor).toBe(fresh.corridor);
		expect(get(fly.status).building).toBe(false);
	});

	it('a build from before a reset is dropped', async () => {
		let finish: (s: FlyByState) => void = () => {};
		buildFlyByState.mockReturnValueOnce(new Promise<FlyByState>((r) => (finish = r)));
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		fly.reset();
		finish(builtState());
		await flush();
		expect(get(fly).corridor).toBeNull();
		expect(fly.resets).toBe(1);
		expect(fly.newestT).toBeNull();
	});

	it('asks for nothing once detached, and a detach overtaken by an attach does nothing', async () => {
		const fly = await withCorridor();
		const off = fly.attach();
		const on = fly.attach();
		off();
		// ~110 m north of the corridor: rebuilds while attached.
		const stray = [{ path: [[8.0, 47], [8.002, 47.001]], speed_kmh: 50 }];
		futurePathData.set(stray);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		await flush();
		on();
		futurePathData.set([...stray]);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
	});
});

describe('placeFixes', () => {
	it('appends a newer fix as a full sort would place it', () => {
		const raw = (t: number, lon: number) => ({ lon, lat: 47, kmh: 0, t, v: null });
		const held = placeFixes([], [raw(1, 8), raw(2, 8.001)]);
		const one = placeFixes(held, [raw(3, 8.002)]);
		expect(one).toEqual(placeFixes([], [raw(3, 8.002), raw(1, 8), raw(2, 8.001)]));
		expect(one[0]).toBe(held[0]);
		expect(held).toHaveLength(2);
	});
});

describe('the first prediction', () => {
	const ahead = () => [
		{
			path: [
				[8.0, 47],
				[8.002, 47]
			],
			speed_kmh: 50
		}
	];
	beforeEach(() => {
		buildFlyByState.mockReset();
		buildFlyByState.mockResolvedValue(builtState());
	});
	afterEach(() => {
		while (engines.length) engines.pop()!.destroy();
		futurePathData.set([]);
	});

	it('arriving after a build without one rebuilds at once, once per prediction', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await flush();
		buildFlyByState.mockResolvedValue(builtState(true));
		futurePathData.set(ahead());
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(buildFlyByState.mock.calls[1][1]).toHaveLength(2);
		await flush();
		expect(get(fly).predictionFromKm).toBe(0);
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
	});

	it('arriving during a build without one rebuilds after it', async () => {
		let finish: (s: FlyByState) => void = () => {};
		buildFlyByState.mockReturnValueOnce(new Promise<FlyByState>((r) => (finish = r)));
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		futurePathData.set(ahead());
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
		buildFlyByState.mockResolvedValue(builtState(true));
		finish(builtState());
		await flush();
		await flush();
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(get(fly).predictionFromKm).toBe(0);
	});

	it('that is not usable rebuilds nothing', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		// ~7.6 km away: another device's, say.
		const far = [
			{
				path: [
					[8.1, 47],
					[8.102, 47]
				],
				speed_kmh: 50
			}
		];
		futurePathData.set(far);
		await flush();
		futurePathData.set([...far]);
		await flush();
		expect(buildFlyByState).toHaveBeenCalledTimes(1);
	});

	it('whose build still has no predicted stretch is not asked again', async () => {
		const fly = createFlyBy();
		fly.tick(fix(8.0, 1000));
		await flush();
		futurePathData.set(ahead());
		await flush();
		await flush();
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(get(fly).predictionFromKm).toBeNull();
	});
});
