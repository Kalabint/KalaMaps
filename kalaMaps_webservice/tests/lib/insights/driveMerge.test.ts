import { describe, it, expect } from 'vitest';
import { mergeDrives } from '$lib/utils/driveMerge';
import type { Drive } from '$lib/components/insights/DriveList.svelte';

const d = (startedAt: number): Drive => ({
	day: '2026-11-15',
	startedAt,
	endedAt: startedAt + 1,
	durationS: 1,
	distanceM: 1,
	maxKmh: 0,
	cut: false
});
const starts = (r: { startedAt: number }[]) => r.map((x) => x.startedAt);

describe('mergeDrives: several devices in time order', () => {
	it('interleaves finished devices newest first and names each device', () => {
		const { rows, next } = mergeDrives([
			{ key: 'a', drives: [d(90), d(50), d(10)], done: true },
			{ key: 'b', drives: [d(70), d(30)], done: true }
		]);
		expect(starts(rows)).toEqual([90, 70, 50, 30, 10]);
		expect(rows.map((r) => r.device)).toEqual(['a', 'b', 'a', 'b', 'a']);
		expect(next).toBeNull();
	});

	it('holds back rows older than the oldest loaded row of a device with more', () => {
		// b has paged back to 60 only: a's 50 and 10 could still lie behind b's next page.
		const { rows, next } = mergeDrives([
			{ key: 'a', drives: [d(90), d(50), d(10)], done: true },
			{ key: 'b', drives: [d(80), d(60)], done: false }
		]);
		expect(starts(rows)).toEqual([90, 80, 60]);
		expect(next).toBe('b');
	});

	it('pages the device holding the list back, then shows what that releases', () => {
		const a = { key: 'a', drives: [d(90), d(50)], done: false };
		const b = { key: 'b', drives: [d(80), d(60)], done: false };
		expect(mergeDrives([a, b]).next).toBe('b'); // b's 60 > a's 50
		const b2 = { ...b, drives: [d(80), d(60), d(40)] };
		const m = mergeDrives([a, b2]);
		expect(starts(m.rows)).toEqual([90, 80, 60, 50]); // 40 waits for a
		expect(m.next).toBe('a');
	});

	it('shows nothing while an unfinished device has loaded nothing', () => {
		const m = mergeDrives([
			{ key: 'a', drives: [d(90)], done: true },
			{ key: 'b', drives: [], done: false }
		]);
		expect(m.rows).toEqual([]);
		expect(m.next).toBe('b');
	});

	it('a device that finished empty holds nothing back', () => {
		const m = mergeDrives([
			{ key: 'a', drives: [d(90), d(10)], done: false },
			{ key: 'b', drives: [], done: true }
		]);
		expect(starts(m.rows)).toEqual([90, 10]);
	});
});
