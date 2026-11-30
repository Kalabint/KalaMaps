import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { futurePathData } from '$lib/stores/shared';
import { cumulativeM, emptyState, type FlyByState } from '$lib/utils/flybyCorridor';
import type { Corridor } from '$lib/components/stats/flyby';

// The network build is the only thing stubbed: snapForward, trimTrail and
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

function builtState(): FlyByState {
	return {
		...emptyState(),
		corridor: { routeKm: 3, colM: 20 } as unknown as Corridor,
		coords: COORDS,
		cumM: cumulativeM(COORDS)
	};
}

function fix(lon: number, tSec: number, kmh = 50) {
	return { longitude: lon, latitude: 47, speed: kmh / 1.852, fixTime: new Date(tSec * 1000).toISOString() };
}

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

	it('snaps rather than rebuilding while the device stays close and near', async () => {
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
		expect(get(fly.status).offRouteM).toBeLessThan(1);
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
		// The socket's keyframe repeats the batch's newest fix: no snap, no second trail point.
		fly.tick(fix(8.001, 1010));
		expect(buildFlyByState).toHaveBeenCalledTimes(2);
		expect(get(fly).trail).toHaveLength(0);
	});

	it('rebuilds when a new prediction leaves the corridor ahead, not when it stays on it', async () => {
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
});
