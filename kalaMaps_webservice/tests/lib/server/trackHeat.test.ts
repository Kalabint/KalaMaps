import { describe, expect, it } from 'vitest';
import { renderCounts, type Fix } from '$lib/server/trackHeat';
import { HEAT_DEFAULTS } from '$lib/utils/heatGrid';

/** Activities of one track at a tier spacing (the grid does not matter for the count). */
const acts = (fixes: Fix[], servedM: number) =>
	renderCounts([fixes], { zr: 10, x0: 0, y0: 0, w: 4, h: 4 }, HEAT_DEFAULTS, servedM).stats.activities;

/** Fixes from lat 47, each step `m` metres north (or `east` metres east), `s` seconds apart. */
function track(steps: [m: number, s: number, east?: number][]): Fix[] {
	const out: Fix[] = [{ t: 1_700_000_000, lng: 8, lat: 47 }];
	for (const [m, s, east = 0] of steps) {
		const p = out[out.length - 1];
		out.push({ t: p.t + s, lng: p.lng + east / (111_320 * Math.cos((47 * Math.PI) / 180)), lat: p.lat + m / 111_320 });
	}
	return out;
}
const repeat = (n: number, step: [number, number]): [number, number][] => Array.from({ length: n }, () => step);

describe('activities: the same rule at every tier', () => {
	it('leaves a turning 60 s silence over 1 km open zoomed in and bridges it zoomed out', () => {
		// 1 Hz north at 20 m/s, a 60 s silence 1,000 m east, then north again
		const t = track([...repeat(30, [20, 1]), [0, 60, 1000], ...repeat(30, [20, 1])]);
		expect(acts(t, 8)).toBe(2);
		expect(acts(t, 512)).toBe(1);
	});

	it('connects a silence the motion carries straight across, zoomed in too', () => {
		// 1 Hz at 10 m/s, a 60 s silence over 600 m on the same heading (a ferry)
		expect(acts(track([...repeat(10, [10, 1]), [600, 60], ...repeat(10, [10, 1])]), 8)).toBe(1);
	});

	it('does not connect a silence the device stood still beside', () => {
		expect(acts(track([...repeat(10, [0.2, 1]), [600, 60], ...repeat(10, [0.2, 1])]), 8)).toBe(2);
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

	it('does not take a gap beside a step for its cadence', () => {
		// 1 Hz, standing through an 8 h gap, 6 km in 10 min, another 8 h gap: no cadence for the 6 km
		const t = track([...repeat(10, [20, 1]), [0, 8 * 3600], [6000, 600], [0, 8 * 3600], ...repeat(10, [20, 1])]);
		expect(acts(t, 8)).toBe(2);
	});

	it('carries a straight silence across further the further out', () => {
		// 1 Hz at 30 m/s, a 100 s silence over 3 km on the same heading: 4 step limits
		// are 1.1 km at the 8 m tier and 4.1 km at the 256 m tier
		const t = track([...repeat(10, [30, 1]), [3000, 100], ...repeat(10, [30, 1])]);
		expect(acts(t, 8)).toBe(2);
		expect(acts(t, 256)).toBe(1);
	});

	it('does not draw a lone long step: two fixes 50 km apart, no cadence beside it', () => {
		expect(acts(track([[50_000, 3600]]), 8)).toBe(0);
	});

	it('leaves a silence indoors open and closes it zoomed out', () => {
		// at rest, 10 min without a fix, then 150 m further on
		const t = track([...repeat(10, [1, 5]), [150, 600], ...repeat(10, [1, 5])]);
		expect(acts(t, 8)).toBe(2);
		expect(acts(t, 128)).toBe(1);
	});

	it('does not draw a place thrown 110 m aside and back within seconds', () => {
		const t = track([...repeat(10, [10, 3]), [0, 3, 110], [0, 3, -110], ...repeat(10, [10, 3])]);
		expect(acts(t, 8)).toBe(2);
	});

	it('keeps a fix every 30 s whole through a stop, a bend and the way back', () => {
		const t = track([...repeat(5, [900, 30]), [20, 30], [0, 30, 600], [0, 30, -600], [-700, 30], [-900, 30]]);
		expect(acts(t, 8)).toBe(1);
	});

	it('takes a minute logger whose fixes come some seconds late for one', () => {
		expect(acts(track([[80, 61], [80, 66], [80, 62], [80, 61]]), 8)).toBe(1);
	});

	it('draws a hole of 20 s at the pace of the stretch only', () => {
		const over = (m: number, pace: number) =>
			acts(track([...repeat(10, [pace, 1]), [m, 20], ...repeat(10, [pace, 1])]), 8);
		expect(over(400, 25)).toBe(1);
		expect(over(400, 5)).toBe(2);
		expect(over(100, 25)).toBe(2);
	});

	it('does not draw two fixes 150 m apart with nothing beside them', () => {
		expect(acts(track([[150, 20]]), 8)).toBe(0);
	});
});
