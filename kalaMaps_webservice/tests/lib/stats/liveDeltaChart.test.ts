import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import LiveDeltaChart from '$lib/components/stats/LiveDeltaChart.svelte';
import { SPEED_EDGES } from '$lib/components/stats/flyby';
import { cellsFrom, clock, type TrailFix } from '$lib/utils/liveDelta';
import type { Playback } from '$lib/utils/flybyPlayback';

/** Chart width; the plot runs from 40 to 592, its middle at 316. */
const W = 600;
const MID = 316;
/** px per km at the initial 4 km span. */
const PX_KM = 552 / 4;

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
	vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
beforeEach(() => {
	cleanup();
	frames = [];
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
