import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import {
	blockFixes,
	createReplayStats,
	driveFixes,
	stripAt,
	BLOCK_KM,
	MIN_GAP_MS
} from '$lib/utils/replayStrip';

const T0 = Date.parse('2026-12-20T10:00:00Z');
/** An invented drive due north: a fix every `stepS` seconds, about 100 m apart. */
const drive = (n: number, stepS = 4) =>
	driveFixes(
		Array.from({ length: n }, (_, i) => ({
			ts: T0 + i * stepS * 1000,
			lat: 10 + i * 0.0009,
			lng: 20,
			speed: 50 + (i % 2) * 10,
			course: 0
		}))
	);

describe('stripAt', () => {
	const fixes = drive(100);

	it('ends the trail at the playhead, between two fixes', () => {
		const at = stripAt(fixes, T0 + 42_000)!;
		expect(at.positionKm).toBeCloseTo((fixes[10].x + fixes[11].x) / 2, 6);
		expect(at.speedKmh).toBeCloseTo(55, 6);
		expect(at.trail.at(-1)!.t).toBe(T0 + 42_000);
		// Nothing of the drive after the playhead, and little more than the window behind it.
		expect(at.trail.every((f) => f.t <= T0 + 42_000)).toBe(true);
		expect(at.positionKm - at.trail[0].km).toBeLessThan(0.7);
	});

	it('takes the speed it is given and stays on the drive outside its times', () => {
		expect(stripAt(fixes, T0 + 42_000, 80)!.speedKmh).toBe(80);
		expect(stripAt(fixes, T0 - 5000)!.positionKm).toBe(0);
		expect(stripAt(fixes, T0 + 1e9)!.positionKm).toBe(fixes.at(-1)!.x);
		expect(stripAt([], T0)).toBeNull();
	});
});

describe('blockFixes', () => {
	it('covers the window of every playhead in the block', () => {
		const fixes = drive(400);
		const part = blockFixes(fixes, 1);
		expect(part[0].x).toBeLessThan(BLOCK_KM - 0.5);
		expect(part.at(-1)!.x).toBeGreaterThan(2 * BLOCK_KM + 1);
		expect(part.length).toBeLessThan(fixes.length);
	});
});

describe('createReplayStats', () => {
	const asked: { hour: number; coords: unknown[] }[] = [];
	const answer = vi.fn(async (_url: unknown, init?: RequestInit) => {
		asked.push(JSON.parse(init!.body as string));
		return {
			ok: true,
			json: async () => ({ edges: [0, 100], cells_total: 0, cells_matched: 0, positions: [] })
		} as Response;
	});

	beforeEach(() => {
		vi.useFakeTimers();
		asked.length = 0;
		answer.mockClear();
	});
	afterEach(() => vi.useRealTimers());

	it('asks once per block and hour, however often the playhead moves', async () => {
		const fixes = drive(400);
		const stats = createReplayStats(answer);
		for (let km = 0; km < 9; km += 0.1) stats.want(fixes, km, T0);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toHaveLength(1);
		expect(asked[0].hour).toBe(10);
		expect(get(stats).edges).toEqual([0, 100]);
		stats.want(fixes, 1, T0 + 3_600_000);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked.map((a) => a.hour)).toEqual([10, 11]);
		stats.want(fixes, 2, T0);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toHaveLength(2);
	});

	it('spaces the requests of a scrub and asks for where it ended', async () => {
		const fixes = drive(600);
		const stats = createReplayStats(answer);
		stats.want(fixes, 0, T0);
		await vi.advanceTimersByTimeAsync(0);
		for (const km of [12, 22, 32, 42]) stats.want(fixes, km, T0);
		await vi.advanceTimersByTimeAsync(MIN_GAP_MS - 1);
		expect(asked).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toHaveLength(2);
		stats.destroy();
	});

	it('forgets the answers of another drive', async () => {
		const stats = createReplayStats(answer);
		stats.want(drive(100), 0, T0);
		await vi.advanceTimersByTimeAsync(0);
		stats.want(drive(100), 0, T0);
		expect(get(stats).edges).toEqual([]);
		await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
		expect(asked).toHaveLength(2);
	});
});
