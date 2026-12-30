import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import DriveChart, {
	nearestIndex,
	hasDriveRows
} from '$lib/components/stats/DriveChart.svelte';

// A trip's point times, epoch ms: 1 Hz, then a 100 s stop, then a 10 min gap.
const T0 = Date.parse('2026-11-14T18:59:30.010Z');
const times = [T0, T0 + 1000, T0 + 2000, T0 + 102_000, T0 + 702_000];

describe('nearestIndex: the trip point for a chart time', () => {
	it('an exact hit returns that point', () => {
		expect(nearestIndex(times, T0 + 1000)).toBe(1);
		expect(nearestIndex(times, T0 + 702_000)).toBe(4);
	});

	it('between two points returns the nearer, the later on a tie', () => {
		expect(nearestIndex(times, T0 + 1400)).toBe(1);
		expect(nearestIndex(times, T0 + 1600)).toBe(2);
		expect(nearestIndex(times, T0 + 1500)).toBe(2);
		expect(nearestIndex(times, T0 + 60_000)).toBe(3);
	});

	it('before the first point returns the first, within the gap', () => {
		expect(nearestIndex(times, T0 - 5000)).toBe(0);
		expect(nearestIndex(times, T0 - 1_000_000)).toBe(-1);
	});

	it('after the last point returns the last, within the gap', () => {
		expect(nearestIndex(times, T0 + 760_000)).toBe(4);
		expect(nearestIndex(times, T0 + 1_700_000)).toBe(-1);
	});

	it('no point within the gap is none, not the nearest far one', () => {
		// Inside the 600 s gap: 298 s and 302 s from the points either side.
		expect(nearestIndex(times, T0 + 400_000, 120_000)).toBe(-1);
		expect(nearestIndex(times, T0 + 400_000, Infinity)).toBe(3);
		expect(nearestIndex([], T0)).toBe(-1);
	});
});

describe('hasDriveRows: a drive view needs a value besides speed', () => {
	it('speed alone, or a failed request, has none', () => {
		expect(hasDriveRows({ t: [1, 2], kmh: [10, 20] })).toBe(false);
		expect(hasDriveRows(null)).toBe(false);
		expect(hasDriveRows(undefined)).toBe(false);
	});

	it('a row with no value does not count', () => {
		expect(hasDriveRows({ t: [1, 2], kmh: [10, 20], rpm: [null, null] })).toBe(false);
	});

	it('any row with a value does, whatever sent it', () => {
		expect(hasDriveRows({ t: [1, 2], kmh: [10, 20], volts: [null, 12.4] })).toBe(true);
		expect(hasDriveRows({ t: [1, 2], kmh: [10, 20], rpm: [900, 1200] })).toBe(true);
		expect(hasDriveRows({ t: [1, 2], heartRate: [null, 120] })).toBe(true);
		expect(hasDriveRows({ t: [1, 2], height: [410, 411] })).toBe(true);
		// ignition is served but not drawn
		expect(hasDriveRows({ t: [1, 2], ignition: [1, 0] })).toBe(false);
	});
});

describe('DriveChart speed marks', () => {
	// The chart measures its width.
	beforeAll(() =>
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		)
	);
	afterAll(() => vi.unstubAllGlobals());

	const series = { t: [T0, T0 + 1000, T0 + 2000], kmh: [0, 60, 100], rpm: [800, 2000, 3000] };
	const marked = (speedMarks?: number[]) =>
		[...render(DriveChart, { series, speedMarks }).container.querySelectorAll('[data-mark]')].map(
			(l) => Number(l.getAttribute('data-mark'))
		);

	it('draws the marks the speed axis reaches, on the speed row only', () => {
		expect(marked([50, 80, 120])).toEqual([50, 80]);
	});

	it('draws none for an empty list', () => {
		expect(marked([])).toEqual([]);
		expect(marked()).toEqual([]);
	});
});

describe('DriveChart rows', () => {
	beforeAll(() =>
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		)
	);
	afterAll(() => vi.unstubAllGlobals());

	const series = {
		t: [T0, T0 + 1000],
		kmh: [10, 11],
		height: [410, 412],
		heartRate: [130, 132],
		ignition: [1, 1],
		others: ['respiration']
	};
	const trip = { serverId: 's', deviceId: 1, from: T0, to: T0 + 1000 };
	const labels = (c: HTMLElement) =>
		[...c.querySelectorAll('text.lab')].map((l) => l.textContent?.trim());

	it('draws the listed rows in their order, and the others when asked', async () => {
		const get = vi.fn(async (_href: string, _init?: unknown) => ({
			ok: true,
			json: async () => ({ ...series, more: { respiration: [30, 31.5] } })
		}));
		vi.stubGlobal('fetch', get);
		const { container, getByRole } = render(DriveChart, { series, trip });
		expect(labels(container)).toEqual(['Speed', 'Height', 'Heart rate']);

		await fireEvent.click(getByRole('button', { name: 'More values (1)' }));
		await waitFor(() => expect(labels(container)).toContain('respiration'));
		expect(get.mock.calls[0][0]).toContain('more=1');

		await fireEvent.click(getByRole('button', { name: 'Fewer values' }));
		expect(labels(container)).not.toContain('respiration');
	});

	it('runs a line past a noted point, and breaks it at a missing value or a silence', () => {
		const at = [T0, T0 + 1000, T0 + 2000, T0 + 3000, T0 + 2_000_000];
		const moves = (note?: (number | null)[]) => {
			const series = { t: at, kmh: [1, null, 3, 4, 5], rpm: [1, 2, 3, 4, 5], note };
			const [speed] = render(DriveChart, { series }).container.querySelectorAll('path');
			return speed.getAttribute('d')!.replace(/[^ML]/g, '');
		};
		expect(moves()).toBe('MMLM');
		expect(moves([null, 1, null, null, null])).toBe('MLLM');
	});

	it('offers none without a drive to ask for, or without any', () => {
		expect(render(DriveChart, { series }).container.querySelector('button')).toBeNull();
		const none = { ...series, others: [] };
		expect(render(DriveChart, { series: none, trip }).container.querySelector('button')).toBeNull();
	});
});
