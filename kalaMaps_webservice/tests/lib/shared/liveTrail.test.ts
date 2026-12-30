import { describe, it, expect } from 'vitest';
import {
	BRIDGE_DEFAULT_MS,
	LIVE_TRAIL_MAX_AGE_MS,
	bridgeWindow,
	trailAgeMs
} from '$lib/shared/liveTrail';

// /api/live-bridge hands this window to fetchTraccarWindow as its only bound
// (never a `limit`), so every input must come out bounded and never inverted.
const NOW = Date.parse('2026-11-30T08:00:00Z');
const span = (fromParam: string | null) => {
	const w = bridgeWindow(fromParam, NOW);
	expect(w.to.getTime()).toBe(NOW);
	return NOW - w.from.getTime();
};

describe('bridgeWindow', () => {
	it('the cap is one hour, the default ten minutes', () => {
		expect(LIVE_TRAIL_MAX_AGE_MS).toBe(3_600_000);
		expect(BRIDGE_DEFAULT_MS).toBe(600_000);
	});

	it('absent or empty `from`: the default window', () => {
		expect(span(null)).toBe(BRIDGE_DEFAULT_MS);
		expect(span('')).toBe(BRIDGE_DEFAULT_MS);
		expect(span('  ')).toBe(BRIDGE_DEFAULT_MS);
	});

	it('a `from` inside the cap is kept as asked', () => {
		expect(span(String(NOW - 25 * 60_000))).toBe(25 * 60_000);
		expect(span(String(NOW - 30_000))).toBe(30_000);
	});

	it('a `from` older than the cap is cut to it', () => {
		expect(span(String(NOW - 5 * 3_600_000))).toBe(LIVE_TRAIL_MAX_AGE_MS);
		expect(span('0')).toBe(LIVE_TRAIL_MAX_AGE_MS);
		expect(span('-1')).toBe(LIVE_TRAIL_MAX_AGE_MS);
	});

	it('a `from` in the future is an empty window, not an inverted one', () => {
		expect(span(String(NOW + 60_000))).toBe(0);
	});

	it('garbage: the default window', () => {
		expect(span('yesterday')).toBe(BRIDGE_DEFAULT_MS);
		expect(span('2026-11-30T07:00:00Z')).toBe(BRIDGE_DEFAULT_MS);
		expect(span('123abc')).toBe(BRIDGE_DEFAULT_MS);
		expect(span('NaN')).toBe(BRIDGE_DEFAULT_MS);
		expect(span('Infinity')).toBe(BRIDGE_DEFAULT_MS);
	});
});

describe('trailAgeMs', () => {
	it('the full length up to five moving devices', () => {
		for (const n of [0, 1, 5]) expect(trailAgeMs(n)).toBe(LIVE_TRAIL_MAX_AGE_MS);
	});

	it('above five it falls with the square of the count', () => {
		expect(trailAgeMs(6)).toBeCloseTo(2_500_000, 3); // 41.7 min
		expect(trailAgeMs(10)).toBeCloseTo(15 * 60_000, 3);
		expect(trailAgeMs(25)).toBeCloseTo(144_000, 3); // 2.4 min
	});

	it('never under a minute', () => {
		expect(trailAgeMs(38)).toBeGreaterThan(60_000);
		expect(trailAgeMs(39)).toBe(60_000);
		expect(trailAgeMs(200)).toBe(60_000);
	});
});
