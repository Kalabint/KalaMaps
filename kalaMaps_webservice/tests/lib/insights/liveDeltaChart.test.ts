import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import LiveDeltaChart from '$lib/components/insights/LiveDeltaChart.svelte';
import { buildCorridor, SPEED_EDGES } from '$lib/components/insights/flyby';
import { cellsFrom, clock, type TrailFix } from '$lib/utils/liveDelta';
import type { Playback } from '$lib/utils/flybyPlayback';

/** Chart width; the plot runs from 40 to 592, its middle at 316. */
const W = 600;
const MID = 316;
/** px per km at the initial 4 km span. */
const PX_KM = 552 / 4;

/** The height the slot gives a filling chart. */
let slot = 0;
let frames: FrameRequestCallback[] = [];
let now = 0;
/** One animation frame. */
async function frame() {
	const due = frames;
	frames = [];
	now += 16;
	for (const f of due) f(now);
	await tick();
}

beforeAll(() => {
	vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
	vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(W);
	vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => slot);
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	// jsdom draws nothing; the heat's test hands in a recording context.
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
beforeEach(() => {
	cleanup();
	frames = [];
	slot = 0;
});

const T0 = Date.UTC(2026, 0, 1, 12);
/** 36 km/h from km 0 for 500 s: the newest fix at 5 km. */
const trail: TrailFix[] = Array.from({ length: 501 }, (_, i) => ({
	km: i / 100,
	kmh: 36,
	t: T0 + i * 1000,
	lon: 0,
	lat: 0
}));
const cells = cellsFrom(
	Array.from({ length: 400 }, (_, i) => ({
		pos: i,
		cum_km: i * 0.02,
		n: 50,
		t: 10,
		sum_speed: 360,
		cdf: SPEED_EDGES.map((e) => (e > 36 ? 1 : 0))
	})),
	SPEED_EDGES
);

function chart(start = 4.9) {
	const car = { x: start };
	const playback = {
		sample: () => ({ x: car.x, kmh: 36, settled: false, lagMs: 0 })
	} as unknown as Playback;
	const r = render(LiveDeltaChart, {
		props: {
			speedBand: cells.map((c) => ({ km0: c.km0, km1: c.km1, lo: 30, mid: 36, hi: 40 })),
			speed: trail.map((f) => ({ km: f.km, v: f.kmh })),
			delta: [1, 2, 3, 4, 5].map((km) => ({ km, v: km })),
			trail,
			outlook: { cells, fromKm: 5, toKm: 8, ratio: 1, deltaS: 5 },
			positionKm: 5,
			aheadFromKm: 5,
			routeKm: 8,
			playback
		}
	});
	const q = (s: string) => r.container.querySelector(s)!;
	const svg = q('svg');
	const pointer = (type: string, clientX: number) =>
		fireEvent(svg, new MouseEvent(type, { clientX, clientY: 30, bubbles: true }));
	return {
		car,
		svg,
		q,
		pointer,
		shift: () => Number(/translate\(([-\d.]+),/.exec(q('g.slide').getAttribute('transform')!)![1]),
		paths: () => [...r.container.querySelectorAll('path')].map((p) => p.getAttribute('d')),
		tip: () => r.container.querySelector('.tip')?.textContent?.replace(/\s+/g, ' ').trim() ?? null
	};
}

describe('LiveDeltaChart', () => {
	it('keeps the car in the middle and slides the road under it without redrawing', async () => {
		const c = chart();
		await frame();
		const line = c.q('line.now');
		expect(Number(line.getAttribute('x1'))).toBe(MID);
		const before = { shift: c.shift(), paths: c.paths() };
		c.car.x = 4.95;
		await frame();
		expect(Number(line.getAttribute('x1'))).toBe(MID);
		expect(Number(c.q('circle.dot').getAttribute('cx'))).toBe(MID);
		expect(c.shift() - before.shift).toBeCloseTo(-0.05 * PX_KM, 1);
		expect(c.paths()).toEqual(before.paths);
	});

	it('redraws when the window leaves the margin', async () => {
		const c = chart();
		await frame();
		const before = c.paths();
		c.car.x = 7;
		await frame();
		await frame();
		expect(c.paths()).not.toEqual(before);
		expect(c.shift()).toBe(0);
	});

	it('changes the span with the wheel and keeps the page from scrolling', async () => {
		const c = chart();
		await frame();
		const before = c.paths();
		const e = new WheelEvent('wheel', { deltaY: -600, bubbles: true, cancelable: true });
		await fireEvent(c.svg, e);
		await frame();
		expect(e.defaultPrevented).toBe(true);
		expect(c.paths()).not.toEqual(before);
		c.car.x += 0.1;
		const at = c.shift();
		await frame();
		expect(c.shift() - at).toBeCloseTo(-0.1 * PX_KM * Math.exp(0.9), 1);
	});

	it('tells when behind and ahead of the car', async () => {
		const c = chart(5);
		await frame();
		// 1 km behind the newest fix, 100 s ago.
		await c.pointer('pointermove', MID - PX_KM);
		expect(c.tip()).toContain(`${clock(T0 + 400_000)} · 1:40 ago`);
		expect(c.tip()).toContain('4.00 km');
		// 1 km ahead at 36 km/h.
		await c.pointer('pointermove', MID + PX_KM);
		expect(c.tip()).toContain(`${clock(T0 + 600_000)} · in 1:40 · usual ${clock(T0 + 600_000)}`);
		await c.pointer('pointerleave', MID);
		expect(c.tip()).toBeNull();
	});

	it('drops the place when a scroll takes the pointer', async () => {
		const c = chart(5);
		await frame();
		await c.pointer('pointermove', MID - PX_KM);
		await c.pointer('pointercancel', MID - PX_KM);
		expect(c.tip()).toBeNull();
	});

	it('moves a resting pointer’s km with the road, about ten times a second', async () => {
		const c = chart(5);
		await frame();
		await c.pointer('pointermove', MID - PX_KM);
		c.car.x = 5.5;
		await frame();
		expect(c.tip()).toContain('4.00 km');
		now += 100;
		await frame();
		expect(c.tip()).toContain('4.50 km');
	});

	it('stands at positionKm without a playback', async () => {
		const r = render(LiveDeltaChart, {
			props: {
				speedBand: [],
				speed: [],
				delta: [],
				positionKm: 5,
				aheadFromKm: null,
				routeKm: 8
			}
		});
		await tick();
		expect(r.container.querySelector('line.now')!.getAttribute('x1')).toBe(String(MID));
	});
});

describe('LiveDeltaChart under a finger', () => {
	beforeAll(() => {
		SVGElement.prototype.setPointerCapture = () => {};
	});

	type Chart = ReturnType<typeof chart>;
	const touch = (c: Chart, type: string, x: number, y = 30, id = 1) => {
		const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
		Object.defineProperties(e, { pointerType: { value: 'touch' }, pointerId: { value: id } });
		return fireEvent(c.svg, e);
	};
	const tap = async (c: Chart, x: number) => {
		await touch(c, 'pointerdown', x);
		await touch(c, 'pointerup', x);
	};
	const lineX = (c: Chart) => Number(c.q('line.hover').getAttribute('x1'));
	async function shown() {
		const c = chart(5);
		await frame();
		await tap(c, MID - PX_KM);
		expect(c.tip()).toContain('4.00 km');
		return c;
	}

	it('shows nothing before the finger lifts, and nothing for a scroll', async () => {
		const c = chart(5);
		await frame();
		await touch(c, 'pointerdown', MID - PX_KM);
		expect(c.tip()).toBeNull();
		await touch(c, 'pointermove', MID - PX_KM, 70);
		await touch(c, 'pointercancel', MID - PX_KM, 70);
		expect(c.tip()).toBeNull();
	});

	it('follows a sideways drag and leaves the place there', async () => {
		const c = chart(5);
		await frame();
		await touch(c, 'pointerdown', MID);
		await touch(c, 'pointermove', MID - PX_KM);
		await touch(c, 'pointerup', MID - PX_KM);
		expect(c.tip()).toContain('4.00 km');
	});

	it('goes when the column or the page scrolls, not with a scroll elsewhere', async () => {
		for (const scrolled of [() => document.body, () => document]) {
			cleanup();
			await shown();
			const aside = document.body.appendChild(document.createElement('div'));
			await fireEvent(aside, new Event('scroll'));
			expect(document.querySelector('.tip')).not.toBeNull();
			await fireEvent(scrolled(), new Event('scroll'));
			expect(document.querySelector('.tip')).toBeNull();
			aside.remove();
		}
	});

	it('goes at a press elsewhere and at a second tap on it, and moves at a tap beside it', async () => {
		const c = await shown();
		await fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true }));
		expect(c.tip()).toBeNull();
		await tap(c, MID - PX_KM);
		await tap(c, MID - PX_KM + 6);
		expect(c.tip()).toBeNull();
		await tap(c, MID - PX_KM);
		await tap(c, MID + PX_KM);
		expect(c.tip()).toContain('6.00 km');
	});

	it('stays with its place on the road, and goes when that leaves the plot', async () => {
		const c = await shown();
		c.car.x = 5.5;
		now += 100;
		await frame();
		expect(c.tip()).toContain('4.00 km');
		expect(lineX(c)).toBeCloseTo(MID - 1.5 * PX_KM, 1);
		c.car.x = 6.5;
		await frame();
		await frame();
		expect(c.tip()).toBeNull();
		expect(c.svg.querySelector('line.hover')).toBeNull();
	});

	it('is gone after a second finger', async () => {
		const c = await shown();
		await touch(c, 'pointerdown', MID, 30, 1);
		await touch(c, 'pointerdown', MID + 50, 30, 2);
		await touch(c, 'pointerup', MID + 50, 30, 2);
		await touch(c, 'pointerup', MID, 30, 1);
		expect(c.tip()).toBeNull();
	});
});

describe('LiveDeltaChart in a slot', () => {
	const river = [1, 2].map((km) => ({ km, q1: -5, mid: 0, q3: 5, vals: [-5, 0, 5] }));
	async function sized(height: number, groove: boolean) {
		slot = height;
		const { container } = render(LiveDeltaChart, {
			props: {
				speedBand: [],
				speed: [],
				delta: [],
				positionKm: 5,
				aheadFromKm: null,
				routeKm: 8,
				river: groove ? river : [],
				riverNote: groove ? null : 'no groove: looking…',
				fill: true
			}
		});
		await tick();
		const svg = container.querySelector('svg')!;
		return {
			height: Number(svg.getAttribute('height')),
			rows: [...svg.querySelectorAll('rect.row-bg')].map((r) => Number(r.getAttribute('height'))),
			note: svg.querySelector('.river-note'),
			axis: Number(svg.querySelector('.tick-x.unit')!.getAttribute('y'))
		};
	}

	it('shares the height of the slot between the rows, the axis last', async () => {
		const low = await sized(257, true);
		cleanup();
		const high = await sized(400, true);
		expect(low.height).toBe(257);
		expect(low.rows).toEqual([72, 46, 96]);
		expect(high.height).toBe(400);
		expect(high.axis).toBe(396);
		expect(high.rows.reduce((a, b) => a + b)).toBeCloseTo(214 + 143, 9);
		high.rows.forEach((h, i) => expect(h).toBeGreaterThan(low.rows[i]));
	});

	it('holds the minimum in a slot too low for it', async () => {
		const c = await sized(100, true);
		expect(c.rows).toEqual([48, 32, 56]);
		expect(c.height).toBe(179);
	});

	it('gives the clock row one line without a groove', async () => {
		const c = await sized(400, false);
		expect(c.rows).toHaveLength(2);
		expect(c.note!.textContent).toBe('no groove: looking…');
		// Both rows, their gaps, the note's line and the axis fill the slot.
		expect(c.rows[0] + c.rows[1] + 2 * 4 + 14 + 4 + 18).toBeCloseTo(400, 9);
		cleanup();
		const low = await sized(100, false);
		expect(low.rows).toEqual([48, 32]);
		expect(low.height).toBe(124);
	});
});

describe('LiveDeltaChart on the corridor’s heat', () => {
	it('scales the speed row by it, draws it once and only moves it per frame', async () => {
		const drawImage = vi.fn();
		const ctx = new Proxy(
			{
				drawImage,
				createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
			} as Record<string, unknown>,
			{ get: (t, k: string) => (k in t ? t[k] : () => {}), set: () => true }
		);
		const spy = vi
			.spyOn(HTMLCanvasElement.prototype, 'getContext')
			.mockReturnValue(ctx as never);
		const corridor = buildCorridor(
			Array.from({ length: 400 }, (_, i) => ({
				pos: i,
				cum_km: i * 0.02,
				n: 50,
				t: 10,
				cdf: SPEED_EDGES.map((e) => (e > 36 ? 1 : 0))
			})),
			SPEED_EDGES,
			8
		);
		const car = { x: 4.9 };
		const playback = {
			sample: () => ({ x: car.x, kmh: 36, settled: false, lagMs: 0 })
		} as unknown as Playback;
		const { container } = render(LiveDeltaChart, {
			props: {
				corridor,
				speedBand: [],
				speed: [],
				delta: [],
				positionKm: 5,
				aheadFromKm: null,
				routeKm: 8,
				playback
			}
		});
		await frame();
		const canvas = container.querySelector<HTMLCanvasElement>('.heat canvas')!;
		expect(container.querySelector('.tick-y')!.textContent).toBe(String(corridor.topKmh));
		// The window and half a span beyond each side of it.
		expect(parseFloat(canvas.style.width)).toBeCloseTo(8 * PX_KM, 6);
		const draws = drawImage.mock.calls.length;
		expect(draws).toBeGreaterThan(0);
		const at = () => Number(/translateX\(([-\d.]+)px\)/.exec(canvas.style.transform)![1]);
		const before = at();
		car.x = 4.95;
		await frame();
		expect(at() - before).toBeCloseTo(-0.05 * PX_KM, 1);
		expect(drawImage.mock.calls.length).toBe(draws);
		spy.mockRestore();
	});
});
