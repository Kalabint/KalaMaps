import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import DriveChart, {
	nearestIndex,
	hasDriveRows,
	driveSeries,
	driveFailText,
	DriveSeriesError,
	rowShare,
	valueTicks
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
	it('speed alone, or nothing loaded yet, has none', () => {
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

describe('driveSeries: a failure is not an empty drive', () => {
	afterAll(() => vi.unstubAllGlobals());
	const trip = { serverId: 's', deviceId: 1, from: T0, to: T0 + 1000 };
	const failure = async (answer: () => Promise<unknown>, signal?: AbortSignal) => {
		vi.stubGlobal('fetch', vi.fn(answer));
		return driveSeries(trip, signal).then(
			() => null,
			(e: unknown) => e
		);
	};

	it('rejects with the status of the answer', async () => {
		const e = await failure(async () => ({ ok: false, status: 502 }));
		expect(e).toBeInstanceOf(DriveSeriesError);
		expect((e as DriveSeriesError).status).toBe(502);
		expect(driveFailText(e)).toContain('(HTTP 502)');
	});

	it('rejects without one where there was no connection', async () => {
		const e = await failure(() => Promise.reject(new TypeError('Failed to fetch')));
		expect(e).toBeInstanceOf(DriveSeriesError);
		expect((e as DriveSeriesError).status).toBeUndefined();
		expect(driveFailText(e)).toContain('(no connection)');
	});

	it('passes an abort on as it is', async () => {
		const ctl = new AbortController();
		ctl.abort();
		const abort = new DOMException('aborted', 'AbortError');
		expect(await failure(() => Promise.reject(abort), ctl.signal)).toBe(abort);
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

describe('DriveChart one row alone', () => {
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
		t: [T0, T0 + 1000, T0 + 2000],
		kmh: [10, 62, 30],
		height: [410, 412, 411],
		rpm: [900, 950, 930],
		others: ['respiration']
	};
	const trip = { serverId: 's', deviceId: 1, from: T0, to: T0 + 2000 };
	const shown = (c: HTMLElement) =>
		[...c.querySelectorAll('g[data-row]')].map((g) => g.getAttribute('data-row'));
	const press = (key: string, target: Element | Window = window) => fireEvent.keyDown(target, { key });

	it('gives 4 to 6 round values around any range', () => {
		expect(valueTicks(0, 96)).toEqual([0, 20, 40, 60, 80, 100]);
		expect(valueTicks(92, 96)).toEqual([92, 93, 94, 95, 96]);
		expect(valueTicks(0, 0)).toEqual([0, 0.1, 0.2, 0.3]);
		for (const [lo, hi] of [
			[4.03, 4.03],
			[-85, 126],
			[12.8, 12.9],
			[2256, 2383],
			[0, 1],
			[-3, 1_234_567]
		]) {
			const v = valueTicks(lo, hi);
			expect(v.length).toBeGreaterThanOrEqual(4);
			expect(v.length).toBeLessThanOrEqual(6);
			expect(v[0]).toBeLessThanOrEqual(lo);
			expect(v.at(-1)).toBeGreaterThanOrEqual(hi);
		}
	});

	it('sets no tick between the values of a row of whole numbers', async () => {
		expect(valueTicks(3, 5, true)).toEqual([3, 4, 5, 6]);
		expect(valueTicks(0, 0, true)).toEqual([0, 1, 2, 3]);
		expect(valueTicks(0, 12, true)).toEqual([0, 5, 10, 15]);
		const ticks = (rpm: number[]) =>
			[
				...render(DriveChart, { series: { ...series, rpm }, openRow: 'rpm' }).container.querySelectorAll(
					'text.value'
				)
			].map((n) => Number(n.textContent));
		expect(ticks([3, 4, 5]).every(Number.isInteger)).toBe(true);
		expect(ticks([3, 4.2, 5]).every(Number.isInteger)).toBe(false);
	});

	it('opens from its name over the whole box, with axis and extremes', async () => {
		const onpick = vi.fn();
		const { container, getByRole } = render(DriveChart, { series, fit: 18 + 300, onpick });
		const name = getByRole('button', { name: 'Speed alone' });
		await fireEvent.pointerDown(name);
		expect(onpick).not.toHaveBeenCalled();
		await fireEvent.click(name);
		expect(shown(container)).toEqual(['kmh']);
		expect(container.querySelector('svg.chart')!.getAttribute('height')).toBe('300');
		expect([...container.querySelectorAll('text.value')].map((n) => n.textContent)).toEqual([
			'0',
			'20',
			'40',
			'60',
			'80'
		]);
		expect([...container.querySelectorAll('text.peak')].map((n) => n.textContent)).toEqual([
			'62',
			'10'
		]);
		await fireEvent.click(getByRole('button', { name: 'All values, from Speed' }));
		expect(shown(container)).toEqual(['kmh', 'height', 'rpm']);
	});

	it('steps through the rows in their order, round at the ends, and leaves on Escape', async () => {
		const { container } = render(DriveChart, { series, openRow: 'kmh' });
		const place = () => container.querySelector('.drive-nav .place')!.textContent;
		expect(place()).toBe('1 of 3');
		await press('ArrowUp');
		expect([shown(container), place()]).toEqual([['rpm'], '3 of 3']);
		await press('ArrowDown');
		await press('ArrowDown');
		expect(shown(container)).toEqual(['height']);
		await press('Escape');
		expect(shown(container)).toEqual(['kmh', 'height', 'rpm']);
	});

	it('leaves the keys to a field, and keeps the zoom from value to value', async () => {
		const view: [number, number] = [T0, T0 + 1000];
		const { container, getByRole } = render(DriveChart, { series, view, openRow: 'kmh' });
		const field = document.body.appendChild(document.createElement('input'));
		await press('ArrowDown', field);
		expect(shown(container)).toEqual(['kmh']);
		field.remove();
		const window = () => container.querySelector('svg.chart')!.getAttribute('data-view-ms');
		const before = window();
		await fireEvent.click(getByRole('button', { name: 'Next value' }));
		expect([shown(container), window()]).toEqual([['height'], before]);
	});

	it('shows all rows for a drive without the value, and asks for one of the others', async () => {
		const { container } = render(DriveChart, { series, openRow: 'coolant' });
		expect(shown(container)).toEqual(['kmh', 'height', 'rpm']);
		const get = vi.fn(async () => ({
			ok: true,
			json: async () => ({ ...series, more: { respiration: [30, 31, 32] } })
		}));
		vi.stubGlobal('fetch', get);
		const other = render(DriveChart, { series, trip, openRow: 'more:respiration' }).container;
		await waitFor(() => expect(shown(other)).toEqual(['more:respiration']));
		expect(get).toHaveBeenCalledTimes(1);
	});

	it('takes a vertical swipe for the next value and leaves the cursor be', async () => {
		const onpick = vi.fn();
		const { container } = render(DriveChart, { series, openRow: 'kmh', onpick });
		const swipe = async (dx: number, dy: number) => {
			const svg = container.querySelector('svg.chart')!;
			const touch = (type: string, x: number, y: number) => {
				const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
				Object.defineProperties(e, { pointerType: { value: 'touch' }, pointerId: { value: 1 } });
				return fireEvent(svg, e);
			};
			await touch('pointerdown', 100, 200);
			await touch('pointermove', 100 + dx, 200 + dy);
			await touch('pointerup', 100 + dx, 200 + dy);
		};
		await swipe(5, -80);
		expect(shown(container)).toEqual(['height']);
		await swipe(0, 80);
		expect(shown(container)).toEqual(['kmh']);
		expect(onpick).not.toHaveBeenCalled();
		await swipe(80, 5);
		expect(onpick).toHaveBeenCalled();
		expect(shown(container)).toEqual(['kmh']);
	});
});

describe('DriveChart alarms', () => {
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

	const at = (s: number) => T0 + s * 1000;
	const alarm = (s: number, name: string) => ({
		t: at(s),
		alarm: name,
		kmh: 43,
		lat: null,
		lon: null
	});
	const series = {
		t: [at(0), at(100), at(200), at(300)],
		kmh: [0, 60, 100, 40],
		alarms: [alarm(100, 'hardBraking'), alarm(200, 'hardCornering'), alarm(300, 'hardBraking')]
	};
	const trip = { serverId: 's', deviceId: 1, from: at(0), to: at(300) };
	const line = (c: HTMLElement) =>
		[...c.querySelectorAll('.alarm-line button')].map((b) => b.textContent?.trim());

	it('shows nothing without an alarm', () => {
		const { container } = render(DriveChart, { series: { t: series.t, kmh: series.kmh } });
		expect(container.querySelector('.alarm-line')).toBeNull();
		expect(container.querySelector('g.alarm')).toBeNull();
	});

	it('counts them above the rows and marks each over the curve', () => {
		const { container } = render(DriveChart, { series });
		expect(line(container)).toEqual(['2 × Hard braking', '1 × Hard cornering']);
		expect(container.querySelectorAll('g.alarm')).toHaveLength(3);
		// The curve's top stays under the marks' strip: they never lie on it.
		const d = container.querySelector('g[data-row="kmh"] path')!.getAttribute('d')!;
		const top = Math.min(...[...d.matchAll(/,([\d.]+)/g)].map((m) => Number(m[1])));
		const mark = container.querySelector('g.alarm circle')!;
		expect(Number(mark.getAttribute('cy')) + Number(mark.getAttribute('r'))).toBeLessThan(top);
	});

	it('steps from one to the next, telling the page', async () => {
		const onpick = vi.fn();
		const { container, getByRole } = render(DriveChart, { series, trip, onpick });
		const braking = getByRole('button', { name: '2 × Hard braking' });
		await fireEvent.click(braking);
		await fireEvent.click(braking);
		await fireEvent.click(braking);
		expect(onpick.mock.calls.map((c) => c[0])).toEqual([at(100), at(300), at(100)]);
		expect(container.querySelector('.alarm-text')!.textContent).toBe('Hard braking · 43 km/h');
		// The page shows the place itself: no link to the map.
		expect(container.querySelector('.alarm-line a')).toBeNull();
	});

	it('links the picked one to the map at its moment, and picks the one a link named', async () => {
		const { container } = render(DriveChart, { series, trip, moment: at(200) });
		await waitFor(() =>
			expect(container.querySelector('.alarm-text')!.textContent).toBe('Hard cornering · 43 km/h')
		);
		const href = container.querySelector('.alarm-line a')!.getAttribute('href')!;
		expect(href).toContain('/map?device=');
		expect(href).toContain(`&at=${at(200)}`);
	});

	it('keeps the marks in a zoomed window and moves it to the next one outside', async () => {
		const onview = vi.fn();
		const view: [number, number] = [at(80), at(140)];
		const { container, getByRole } = render(DriveChart, { series, view, onview });
		expect(container.querySelectorAll('g.alarm')).toHaveLength(1);
		await fireEvent.click(getByRole('button', { name: '1 × Hard cornering' }));
		expect(onview).toHaveBeenCalledWith([at(170), at(230)]);
	});

	it('draws marks too near to tell apart as one with a count', () => {
		const near = { ...series, alarms: [alarm(100, 'hardBraking'), alarm(101, 'hardCornering')] };
		const { container } = render(DriveChart, { series: near });
		expect(container.querySelectorAll('g.alarm')).toHaveLength(1);
		expect(container.querySelector('g.alarm .count')!.textContent).toBe('2');
		const [mark] = container.querySelectorAll('g.alarm');
		expect(mark.getAttribute('aria-label')).toContain('1 × Hard braking, 1 × Hard cornering');
	});
});
