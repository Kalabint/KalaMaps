import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import DriveChart, {
	nearestIndex,
	hasDriveRows,
	rowShare
} from '$lib/components/insights/DriveChart.svelte';
import { clockSecAt } from '$lib/utils/dateLabels';

// A trip's point times, epoch ms: 1 Hz, then a 100 s stop, then a 10 min gap.
const T0 = Date.parse('2026-11-14T18:59:30.010Z');
const times = [T0, T0 + 1000, T0 + 2000, T0 + 102_000, T0 + 702_000];

// jsdom lays nothing out: the chart is as wide as this.
beforeAll(() => {
	vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
});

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
			// A 20 s window, so that each fix has pixel columns of its own.
			const view: [number, number] = [T0, T0 + 20_000];
			const [speed] = render(DriveChart, { series, view }).container.querySelectorAll('path');
			return speed.getAttribute('d')!.replace(/[^ML]/g, '');
		};
		expect(moves()).toBe('MMLM');
		expect(moves([null, 1, null, null, null])).toBe('MLLM');
	});

	it('offers none without a drive to ask for, or without any', () => {
		expect(render(DriveChart, { series }).container.querySelector('button.more')).toBeNull();
		const none = { ...series, others: [] };
		expect(render(DriveChart, { series: none, trip }).container.querySelector('button.more')).toBeNull();
	});
});

describe('DriveChart rows in a box', () => {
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

	const series = { t: [T0, T0 + 1000], kmh: [10, 11], height: [410, 412], rpm: [900, 950] };
	const trip = { serverId: 's', deviceId: 1, from: T0, to: T0 + 1000 };
	const chartH = (c: HTMLElement) => Number(c.querySelector('svg.chart')!.getAttribute('height'));

	it('shares the room between 38 and 96 px a row, the marked speed row a third more', () => {
		expect(rowShare(300, 6, false)).toBe(50);
		expect(rowShare(300, 6, true)).toBe(47);
		expect(rowShare(100, 6, true)).toBe(38);
		expect(rowShare(2000, 6, true)).toBe(96);
	});

	it('fills the box above the time axis, and follows it', async () => {
		const { container, rerender } = render(DriveChart, { series, fit: 18 + 150 });
		expect(chartH(container)).toBe(150);
		await rerender({ series, fit: 18 + 180 });
		expect(chartH(container)).toBe(180);
		await rerender({ series, fit: 18 + 180, speedMarks: [10] });
		// 54 px a share, the speed row 72.
		expect(chartH(container)).toBe(72 + 54 + 54);
	});

	it('leaves room for the button that follows the rows', () => {
		const { container } = render(DriveChart, {
			series: { ...series, others: ['respiration'] },
			trip,
			fit: 18 + 36 + 150
		});
		expect(chartH(container)).toBe(150);
	});

	it('hands the button to whoever takes it, and draws none itself', async () => {
		const offerMore = vi.fn();
		const { container, unmount } = render(DriveChart, {
			series: { ...series, others: ['respiration'] },
			trip,
			offerMore
		});
		await waitFor(() =>
			expect(offerMore).toHaveBeenLastCalledWith(
				expect.objectContaining({ label: 'More values (1)' })
			)
		);
		expect(container.querySelector('button.more')).toBeNull();
		unmount();
		expect(offerMore).toHaveBeenLastCalledWith(null);
	});
});

describe('DriveChart zoomed', () => {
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

	// Ten minutes at 1 Hz; the engine peaks outside the window shown.
	const t = Array.from({ length: 600 }, (_, i) => T0 + i * 1000);
	const rpm = t.map((_, i) => (i === 10 ? 6000 : 1000 + (i % 7) * 10));
	const series = { t, kmh: t.map(() => 30), rpm };
	const ranges = (c: HTMLElement) =>
		[...c.querySelectorAll('text.rng')].map((n) => n.textContent?.trim());
	const view: [number, number] = [t[100], t[160]];

	it('scales each row to the part shown, and drops the zoom from its button', async () => {
		const onview = vi.fn();
		const { container, getByRole } = render(DriveChart, { series, view, onview });
		expect(ranges(container)[1]).toBe('1000 rpm – 1060 rpm');
		await fireEvent.click(getByRole('button', { name: 'Whole drive' }));
		expect(onview).toHaveBeenCalledWith(null);
		expect(ranges(container)[1]).toBe('1000 rpm – 6000 rpm');
		expect(container.querySelector('button.whole')!.classList).toContain('off');
	});

	it('keeps the highest and lowest of the fixes that share a pixel column', () => {
		const { container } = render(DriveChart, { series });
		const path = container.querySelectorAll('path')[1].getAttribute('d')!;
		const ys = [...path.matchAll(/,([\d.]+)/g)].map((m) => Number(m[1]));
		// the row's plot runs from y 4 (the peak) down to 40 (the lowest)
		expect(Math.min(...ys)).toBe(4);
		expect(Math.max(...ys)).toBe(40);
		expect(ys.length).toBeLessThan(t.length * 4);
	});

	it('marks single fixes once they are 8 px apart', () => {
		const dots = (v: [number, number]) =>
			render(DriveChart, { series, view: v }).container.querySelectorAll('path.dot').length;
		expect(dots(view)).toBe(2);
		expect(dots([t[0], t[500]])).toBe(0);
	});

	it('zooms no closer than 20 s', () => {
		const { container } = render(DriveChart, { series, view: [t[100], t[101]] });
		const [a, b] = container.querySelector('svg.chart')!.getAttribute('data-view-ms')!.split(',');
		expect(Number(b) - Number(a)).toBe(20_000);
	});
});

describe('DriveChart time axis and zoom hint', () => {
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

	// Twenty minutes at 1 Hz from a local time, so that no midnight falls inside.
	const start = new Date(2026, 10, 14, 9, 0, 30).getTime();
	const t = Array.from({ length: 1200 }, (_, i) => start + i * 1000);
	const series = { t, kmh: t.map(() => 30), rpm: t.map(() => 900) };

	it('draws a line through the rows at each tick of the axis, and the cursor time', () => {
		const { container } = render(DriveChart, { series, cursor: t[600] });
		const xs = (q: string) => [...container.querySelectorAll(q)].map((l) => l.getAttribute('x1'));
		expect(xs('svg.chart line.tick').length).toBeGreaterThan(1);
		expect(xs('svg.time-axis line.tick')).toEqual(xs('svg.chart line.tick'));
		expect(container.querySelector('text.now')?.textContent).toBe(clockSecAt(t[600]));
		expect(container.querySelector('text.day')).toBeNull();
	});

	it('names both days of a drive across midnight', () => {
		const eve = new Date(2026, 10, 14, 23, 50).getTime();
		const late = t.map((ms) => ms - start + eve);
		const { container } = render(DriveChart, { series: { ...series, t: late } });
		expect(container.querySelectorAll('text.day').length).toBe(2);
	});

	it('says how to zoom in the room of the button, one of the two at a time', () => {
		const off = (c: HTMLElement) =>
			['button.whole', '.hint'].map((q) => c.querySelector(q)!.classList.contains('off'));
		const whole = render(DriveChart, { series }).container;
		expect(off(whole)).toEqual([true, false]);
		expect(whole.querySelector('.zoom-hint .wheel')?.textContent).toBe('Scroll to zoom');
		expect(off(render(DriveChart, { series, view: [t[0], t[100]] }).container)).toEqual([
			false,
			true
		]);
		expect(render(DriveChart, { series, bar: false }).container.querySelector('.slot')).toBeNull();
	});

	it('lights the row at the pointer height, and none once the pointer has left', async () => {
		const { container } = render(DriveChart, { series });
		const svg = container.querySelector('svg.chart')!;
		const lit = () => [...svg.querySelectorAll('g.lit text.lab')].map((l) => l.firstChild!.textContent!.trim());
		expect(lit()).toEqual([]);
		// Rows are 58 px: speed, then RPM.
		await fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientY: 80 }));
		expect(lit()).toEqual(['RPM']);
		expect(svg.querySelectorAll('.now-dot').length).toBe(1);
		await fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientY: 10 }));
		expect(lit()).toEqual(['Speed']);
		await fireEvent(svg, new MouseEvent('pointerleave'));
		expect(lit()).toEqual([]);
		expect(svg.querySelector('.ground')).toBeNull();
	});

	it('lights no row for a cursor that comes from elsewhere', () => {
		const { container } = render(DriveChart, { series, cursor: t[600] });
		expect(container.querySelector('g.lit')).toBeNull();
		expect(container.querySelector('tspan.val')?.textContent).toBe('30 km/h');
	});
});
