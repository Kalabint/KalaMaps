import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { query, lastFix } = vi.hoisted(() => ({ query: vi.fn(), lastFix: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: query, kmQuery: query }));
vi.mock('$lib/server/storage/lastFix', () => ({ queryLastFix: lastFix }));

import { queryParked, standsSince } from '$lib/server/storage/parked';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const min = (n: number) => NOW - n * 60_000;
const fix = (ts: number, speedKmh: number | null) => ({
	ts,
	lat: 46.5,
	lon: 7.5,
	speedKmh,
	courseDeg: null,
	altitudeM: null,
	accuracyM: null
});

describe('standsSince', () => {
	it('not before the standstill is five minutes old', () => {
		expect(standsSince(min(4), fix(min(4), 0), NOW)).toBe(false);
		expect(standsSince(min(6), fix(min(6), 0), NOW)).toBe(true);
	});

	it('fixes spanning the five minutes count, whatever speed a drifting phone reports', () => {
		expect(standsSince(min(30), fix(min(1), 7), NOW)).toBe(true);
	});

	it('one silent since a fix at speed is not parked', () => {
		expect(standsSince(min(60), fix(min(59), 60), NOW)).toBe(false);
		expect(standsSince(min(60), fix(min(59), null), NOW)).toBe(true);
	});
});

describe('queryParked', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		query.mockReset();
		lastFix.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	it('answers the arrival and the newest fix as the place', async () => {
		lastFix.mockResolvedValue(fix(min(2), 0));
		query.mockResolvedValue({ rows: [{ since: min(90) }] });
		expect(await queryParked('a', 1)).toEqual({
			parked: { since: min(90), lat: 46.5, lon: 7.5 },
			moving: false
		});
		expect(query.mock.calls[0][1]).toEqual(['a', 1, 7.5, 46.5, 200]);
	});

	it('says nothing without a fix, or when it never moved in the stored positions', async () => {
		const unknown = { parked: null, moving: false };
		lastFix.mockResolvedValue(null);
		expect(await queryParked('a', 1)).toEqual(unknown);
		lastFix.mockResolvedValue(fix(min(2), 0));
		query.mockResolvedValue({ rows: [] });
		expect(await queryParked('a', 1)).toEqual(unknown);
	});

	it('tells an arrival too recent to park from a silence at speed', async () => {
		lastFix.mockResolvedValue(fix(min(1), 0));
		query.mockResolvedValue({ rows: [{ since: min(3) }] });
		expect(await queryParked('a', 1)).toEqual({ parked: null, moving: true });
		lastFix.mockResolvedValue(fix(min(59), 60));
		query.mockResolvedValue({ rows: [{ since: min(60) }] });
		expect(await queryParked('a', 1)).toEqual({ parked: null, moving: false });
	});
});
