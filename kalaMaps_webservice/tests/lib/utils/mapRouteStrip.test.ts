import { describe, it, expect } from 'vitest';
import {
	stripAt,
	fromLink,
	AHEAD_KM,
	BACK_KM,
	bandPoints,
	endLabels,
	formatDistance,
	formatDuration,
	gapKm,
	lagLabel,
	lagSeconds,
	ownPoints,
	qualityAt,
	qualityIsFallback,
	qualityLabel,
	routeStrip,
	speedAxis,
	windowKm
} from '$lib/utils/mapRouteStrip';
import { cellsFrom, type TrailFix } from '$lib/utils/liveDelta';
import { SPEED_EDGES } from '$lib/components/insights/flyby';
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';

/** A speed CDF at SPEED_EDGES from point masses { kmh: share }. */
function speedCdf(masses: Record<number, number>): number[] {
	return SPEED_EDGES.map((e) =>
		Object.entries(masses).reduce((s, [v, w]) => s + (Number(v) < e ? w : 0), 0)
	);
}

/** Cells of 20 m from `fromKm` to `toKm`, all with the same distribution. */
function history(
	fromKm: number,
	toKm: number,
	cdf: number[],
	extra: Partial<SpeedPositionRow> = {}
): SpeedPositionRow[] {
	const n = Math.round((toKm - fromKm) / 0.02);
	return Array.from({ length: n }, (_, i) => ({
		pos: Math.round(fromKm / 0.02) + i,
		cum_km: fromKm + i * 0.02,
		n: 50,
		t: 10,
		cdf,
		...extra
	}));
}

const fix = (km: number, kmh: number, t: number): TrailFix => ({ km, kmh, t, lon: 7.4, lat: 47.19 });
/** One fix per second at a constant speed from fromKm to endKm. */
function drive(kmh: number, fromKm: number, endKm: number): TrailFix[] {
	const n = Math.round(((endKm - fromKm) / kmh) * 3600);
	return Array.from({ length: n + 1 }, (_, i) =>
		fix(fromKm + ((endKm - fromKm) * i) / n, kmh, i * 1000)
	);
}

const USUAL_60 = speedCdf({ 60: 1 });
/** Half the time at 40, half at 80: a spread. */
const SPREAD = speedCdf({ 20: 0.1, 40: 0.4, 80: 0.4, 100: 0.1 });

describe('windowKm', () => {
	it('runs 500 m behind to 1 km ahead of the device', () => {
		const w = windowKm(12);
		expect(w.fromKm).toBeCloseTo(12 - BACK_KM);
		expect(w.toKm).toBeCloseTo(12 + AHEAD_KM);
		expect(w.nowKm).toBe(12);
	});
});

describe('bandPoints', () => {
	it('gives ordered percentiles inside the window, and nothing outside it', () => {
		const cells = cellsFrom(history(0, 3, USUAL_60), SPEED_EDGES);
		const runs = bandPoints(cells, SPEED_EDGES, 1, 2.5);
		expect(runs).toHaveLength(1);
		for (const p of runs[0]) {
			expect(p.km).toBeGreaterThan(1);
			expect(p.km).toBeLessThan(2.5);
			expect(p.p05).toBeLessThanOrEqual(p.p25);
			expect(p.p25).toBeLessThanOrEqual(p.p50);
			expect(p.p50).toBeLessThanOrEqual(p.p75);
			expect(p.p75).toBeLessThanOrEqual(p.p95);
			expect(Math.abs(p.p50 - 60)).toBeLessThan(5);
		}
	});

	it('draws the wide band wider than the inner one where the history spreads', () => {
		const [run] = bandPoints(cellsFrom(history(0, 1, SPREAD), SPEED_EDGES), SPEED_EDGES, 0, 1);
		expect(run[0].p95 - run[0].p05).toBeGreaterThan(run[0].p75 - run[0].p25);
	});

	it('splits at a hole in the history and leaves the hole empty', () => {
		const rows = [...history(0, 1, USUAL_60), ...history(1.5, 3, USUAL_60)];
		const runs = bandPoints(cellsFrom(rows, SPEED_EDGES), SPEED_EDGES, 0, 3);
		expect(runs).toHaveLength(2);
		expect(runs[0].every((p) => p.km < 1.1)).toBe(true);
		expect(runs[1].every((p) => p.km > 1.4)).toBe(true);
	});

	it('is empty without history', () => {
		expect(bandPoints([], SPEED_EDGES, 0, 3)).toEqual([]);
	});
});

describe('ownPoints', () => {
	it('keeps the fixes of the 500 m behind, as driven', () => {
		const pts = ownPoints(drive(60, 0, 2), 1.5, 2);
		expect(pts.length).toBeGreaterThan(10);
		expect(pts[0].km).toBeGreaterThanOrEqual(1.5);
		expect(pts[pts.length - 1].km).toBeCloseTo(2);
		expect(pts.every((p) => p.kmh === 60)).toBe(true);
	});
});

describe('formatDuration', () => {
	it('uses seconds under a minute and minutes after, rounded before the unit is chosen', () => {
		expect(formatDuration(45)).toBe('45 s');
		expect(formatDuration(59.6)).toBe('1 min');
		expect(formatDuration(60)).toBe('1 min');
		expect(formatDuration(150)).toBe('2.5 min');
		expect(formatDuration(65)).toBe('1 min');
		expect(formatDuration(14 * 60 + 20)).toBe('14 min');
		expect(formatDuration(-3)).toBe('0 s');
	});
});

describe('formatDistance', () => {
	it('words metres under a km and km after', () => {
		expect(formatDistance(0.5)).toBe('500 m');
		expect(formatDistance(0.23)).toBe('230 m');
		expect(formatDistance(1)).toBe('1 km');
		expect(formatDistance(1.5)).toBe('1.5 km');
	});
});

describe('endLabels', () => {
	const cells = cellsFrom(history(0, 4, USUAL_60), SPEED_EDGES);

	it('gives distance and time on both ends (the speed bins make 60 km/h read 59 s)', () => {
		const l = endLabels(drive(60, 0, 2), cells, 2);
		expect(l.right).toBe('1 km · 59 s');
		expect(l.left).toBe('500 m · 30 s ago');
		expect('mid' in l).toBe(false);
	});

	it('leaves the usual time out where history covers too little of the road ahead', () => {
		expect(endLabels(drive(60, 0, 2), [], 2).right).toBe('1 km');
		const short = cellsFrom(history(0, 2.3, USUAL_60), SPEED_EDGES);
		expect(endLabels(drive(60, 0, 2), short, 2).right).toBe('1 km');
	});

	it('prices a hole in the history on the covered part, scaled to the whole', () => {
		const holey = cellsFrom([...history(0, 2.2, USUAL_60), ...history(2.6, 4, USUAL_60)], SPEED_EDGES);
		expect(endLabels(drive(60, 0, 2), holey, 2).right).toBe('1 km · 59 s');
	});

	it('labels the distance the trail covers when it does not reach 500 m back', () => {
		expect(endLabels(drive(60, 0, 0.3), cells, 0.3).left).toBe('300 m · 18 s ago');
	});

	it('drops the time from the back label while the device stands', () => {
		expect(endLabels(drive(60, 0, 2), cells, 2, true).left).toBe('500 m');
		expect(endLabels(drive(60, 0, 2), cells, 2, false).left).toBe('500 m · 30 s ago');
	});

	it('has no back label with an empty or tiny trail, and never a time it cannot give', () => {
		expect(endLabels([], cells, 0).left).toBeNull();
		expect(endLabels(drive(60, 0, 0.02), cells, 0.02).left).toBeNull();
		const still = [fix(0, 0, 0), fix(0.3, 0, 0)];
		expect(endLabels(still, cells, 0.3).left).toBe('300 m');
	});
});

describe('lag', () => {
	const trail = [fix(0, 50, 1_000_000)];

	it('is wall clock minus the newest fix, clamped at zero', () => {
		expect(lagSeconds(trail, 1_012_000)).toBe(12);
		expect(lagSeconds(trail, 990_000)).toBe(0);
		expect(lagSeconds([], 1)).toBeNull();
	});

	it('shows nothing under 5 s, seconds to 90 s, minutes after', () => {
		expect(lagLabel(null)).toBeNull();
		expect(lagLabel(4.9)).toBeNull();
		expect(lagLabel(5)).toBe('5 s old');
		expect(lagLabel(12)).toBe('12 s old');
		expect(lagLabel(90)).toBe('90 s old');
		expect(lagLabel(120)).toBe('2 min old');
		expect(lagLabel(3540)).toBe('59 min old');
		expect(lagLabel(3600)).toBe('1 h old');
		expect(lagLabel(5 * 3600)).toBe('5 h old');
		expect(lagLabel(23 * 3600)).toBe('23 h old');
		expect(lagLabel(86400)).toBe('1 d old');
		expect(lagLabel(398 * 86400 + 3000)).toBe('398 d old');
	});

	it('walks the gap at the current speed, from 5 s, capped at the window end', () => {
		expect(gapKm(4, 60)).toBe(0);
		expect(gapKm(30, 60)).toBeCloseTo(0.5);
		expect(gapKm(600, 60)).toBe(AHEAD_KM);
		expect(gapKm(30, 0)).toBe(0);
		expect(gapKm(null, 60)).toBe(0);
	});
});

describe('speedAxis', () => {
	it('zooms to the values shown with padding and a tidy step, not to zero', () => {
		const a = speedAxis([100, 108, 115]);
		expect(a.lo).toBeGreaterThan(80);
		expect(a.lo).toBeLessThanOrEqual(97);
		expect(a.hi).toBeGreaterThanOrEqual(118);
		expect(a.hi).toBeLessThan(140);
		expect(a.lo % 5).toBe(0);
		expect(a.hi % 5).toBe(0);
	});

	it('widens a degenerate span around the value', () => {
		const a = speedAxis([60, 60]);
		expect(a.lo).toBeLessThan(60);
		expect(a.hi).toBeGreaterThan(60);
	});

	it('never goes below zero', () => {
		expect(speedAxis([0, 2]).lo).toBe(0);
	});
});

describe('qualityAt', () => {
	const sample = (rows: SpeedPositionRow[], km: number) =>
		qualityAt(rows, cellsFrom(rows, SPEED_EDGES), km, 14);

	it('reports the sample count and the own-hour tier at the device', () => {
		expect(sample(history(0, 2, USUAL_60, { n: 2400, hour: true }), 1)).toEqual({
			n: 2400,
			tier: 'hour',
			hourUtc: 14
		});
	});

	it('reports all hours where the hour was too thin', () => {
		expect(sample(history(0, 2, USUAL_60), 1)?.tier).toBe('all-hours');
	});

	it('reports the neighbour tier, as a fallback, where the cell was pooled', () => {
		const q = sample(history(0, 2, USUAL_60, { pooled: true }), 1);
		expect(q?.tier).toBe('neighbours');
		expect(qualityIsFallback(q)).toBe(true);
		expect(qualityIsFallback(sample(history(0, 2, USUAL_60), 1))).toBe(false);
	});

	it('reads the cell under the device, not its neighbours', () => {
		const rows = [...history(0, 1, USUAL_60, { n: 10 }), ...history(1, 2, USUAL_60, { n: 900 })];
		expect(sample(rows, 0.5)?.n).toBe(10);
		expect(sample(rows, 1.5)?.n).toBe(900);
	});

	it('is null where nothing has history under the device', () => {
		expect(sample(history(0, 1, USUAL_60), 5)).toBeNull();
	});
});

describe('qualityLabel', () => {
	it('words the count and the tier compactly', () => {
		expect(qualityLabel({ n: 2400, tier: 'hour', hourUtc: 7 })).toBe('2.4k pts · 07h UTC');
		expect(qualityLabel({ n: 310, tier: 'all-hours', hourUtc: 7 })).toBe('310 pts · all hours');
		expect(qualityLabel({ n: 310, tier: 'neighbours', hourUtc: 7 })).toBe('310 pts · nearby cells');
		expect(qualityLabel(null)).toBeNull();
	});
});

describe('routeStrip', () => {
	const base = { edges: SPEED_EDGES };

	it('draws the own line with no history and leaves quality out', () => {
		const s = routeStrip({ ...base, trail: drive(60, 0, 2), positions: [], positionKm: 2 }, []);
		expect(s.band).toEqual([]);
		expect(s.own.length).toBeGreaterThan(10);
		expect(s.quality).toBeNull();
		expect(s.lo).toBeLessThan(60);
		expect(s.hi).toBeGreaterThan(60);
	});

	it('adds bands, quality and an axis that spans everything shown', () => {
		const positions = history(0, 4, SPREAD);
		const cells = cellsFrom(positions, SPEED_EDGES);
		const s = routeStrip({ ...base, trail: drive(40, 0, 2), positions, positionKm: 2 }, cells);
		expect(s.band.length).toBe(1);
		expect(s.quality?.n).toBe(50);
		expect(s.lo).toBeLessThanOrEqual(Math.min(...s.band[0].map((p) => p.p05)));
		expect(s.hi).toBeGreaterThanOrEqual(Math.max(...s.band[0].map((p) => p.p95)));
	});
});

describe('fromLink', () => {
	const strip = document.createElement('div');
	strip.innerHTML = '<a href="/x"><span class="i">icon</span></a><p>text</p>';
	const hit = (el: Element) => {
		let seen = false;
		strip.addEventListener('click', (e) => (seen = fromLink(e)), { once: true });
		el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		return seen;
	};

	it('is true for the link and for anything inside it', () => {
		expect(hit(strip.querySelector('a')!)).toBe(true);
		expect(hit(strip.querySelector('.i')!)).toBe(true);
	});

	it('is false for the rest of the card', () => {
		expect(hit(strip.querySelector('p')!)).toBe(false);
		expect(hit(strip)).toBe(false);
	});
});

describe('stripAt', () => {
	const fix = (km: number, t: number) => ({ km, kmh: 36 + 36 * km, t, lon: km, lat: 0 });
	const state = { trail: [fix(0, 0), fix(1, 1000), fix(2, 2000)], positionKm: 2, speedKmh: 108 };

	it('ends the trail and the axis at the vehicle', () => {
		const at = stripAt(state, 1500);
		expect(at.positionKm).toBeCloseTo(1.5, 9);
		expect(at.speedKmh).toBeCloseTo(90, 9);
		expect(at.trail.map((f) => f.km)).toEqual([0, 1, 1.5]);
	});

	it('leaves the state as it is at or past the newest fix', () => {
		expect(stripAt(state, 2000)).toBe(state);
		expect(stripAt(state, -5)).toBe(state);
	});
});
