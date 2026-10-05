import { describe, expect, it } from 'vitest';
import { renderCounts, type Fix } from '$lib/server/trackHeat';
import { HEAT_DEFAULTS } from '$lib/utils/heatGrid';

/** Activities of one track at a tier spacing (the grid does not matter for the count). */
const acts = (fixes: Fix[], servedM: number) =>
	renderCounts([fixes], { zr: 10, x0: 0, y0: 0, w: 4, h: 4 }, HEAT_DEFAULTS, servedM).stats.activities;

/** Fixes heading north from lat 47 at `ms` metres per step, `s` seconds apart. */
function track(steps: [ms: number, s: number][]): Fix[] {
	const out: Fix[] = [{ t: 1_700_000_000, lng: 8, lat: 47 }];
	for (const [m, s] of steps) {
		const p = out[out.length - 1];
		out.push({ t: p.t + s, lng: 8, lat: p.lat + m / 111_320 });
	}
	return out;
}
const repeat = (n: number, step: [number, number]): [number, number][] => Array.from({ length: n }, () => step);

describe('activities: the same rule at every tier', () => {
	it('leaves a 60 s silence over 1 km open zoomed in and bridges it zoomed out', () => {
		// 1 Hz at 20 m/s, a 60 s silence covering 1,000 m, then 1 Hz again (a tunnel)
		const t = track([...repeat(30, [20, 1]), [1000, 60], ...repeat(30, [20, 1])]);
		expect(acts(t, 8)).toBe(2);
		expect(acts(t, 512)).toBe(1);
	});

	it('keeps a regular sparse logger: 600 m every 60 s', () => {
		expect(acts(track(repeat(20, [600, 60])), 8)).toBe(1);
	});

	it('skips a duplicate timestamp instead of cutting', () => {
		expect(acts(track([...repeat(10, [20, 1]), [5, 0], ...repeat(10, [20, 1])]), 8)).toBe(1);
	});

	it('cuts a jump faster than max km/h', () => {
		expect(acts(track([...repeat(10, [20, 1]), [2000, 1], ...repeat(10, [20, 1])]), 512)).toBe(2);
	});

	it('does not draw a lone long step: two fixes 50 km apart, no cadence beside it', () => {
		expect(acts(track([[50_000, 3600]]), 8)).toBe(0);
	});
});
