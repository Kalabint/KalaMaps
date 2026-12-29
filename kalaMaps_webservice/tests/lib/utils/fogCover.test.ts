import { describe, it, expect, vi, afterEach } from 'vitest';
import type maplibregl from 'maplibre-gl';
import { cells, mountCover, turns } from '$lib/utils/fogCover';
import { FOG_DEFAULTS } from '$lib/utils/fogLayer';

const SWELL = 260;

/** Per octave (by its number): the scale of its cells and its share of the sum. */
function octaves(zoom: number) {
	const t = turns(zoom, SWELL);
	return new Map(
		Array.from({ length: t.length / 3 }, (_, j) => {
			const [x, y, share] = t.slice(3 * j, 3 * j + 3);
			// The scale in cells per world, which no zoom changes.
			return [Math.floor(zoom) + j, { share, scale: Math.hypot(x, y) * 512 * 2 ** zoom }];
		})
	);
}

describe('turns', () => {
	it('shares that sum to 1 at any zoom', () => {
		for (const zoom of [0, 4.3, 9.9999, 10, 17.5]) {
			const sum = [...octaves(zoom).values()].reduce((a, o) => a + o.share, 0);
			expect(sum).toBeCloseTo(1);
		}
	});

	it('jumps nowhere when a whole zoom level is passed', () => {
		const below = octaves(9.9999);
		const at = octaves(10);
		for (const o of new Set([...below.keys(), ...at.keys()])) {
			expect(below.get(o)?.share ?? 0).toBeCloseTo(at.get(o)?.share ?? 0, 3);
			if (below.has(o) && at.has(o)) expect(below.get(o)!.scale).toBeCloseTo(at.get(o)!.scale, 6);
		}
	});
});

describe('cells', () => {
	it('keeps a point of the ground in its cell when the view moves', () => {
		const zoom = 16.4;
		const point = [0.5236, 0.3511];
		// What the shader makes of a centre: its cell plus the px from it to the point, turned.
		const cellOf = (centre: number[], scale: number) => {
			const c = cells(centre, zoom, SWELL, scale, [0.01, 0.02]);
			const t = turns(zoom, SWELL);
			const [px, py] = point.map((v, i) => (v - centre[i]) * 512 * 2 ** zoom * scale);
			return [0, 1, 2, 3, 4].flatMap((j) => {
				const [wx, wy, rx, ry] = c.slice(4 * j, 4 * j + 4);
				const [a, b] = t.slice(3 * j, 3 * j + 2);
				const at = [wx + rx + a * px - b * py, wy + ry + b * px + a * py];
				return at.map((v) => ((v % 256) + 256) % 256);
			});
		};
		for (const scale of [1, 1.7]) {
			const here = cellOf([0.5236, 0.3511], scale);
			cellOf([0.52361, 0.35108], scale).forEach((v, i) => expect(v).toBeCloseTo(here[i], 3));
		}
	});
});

describe('mountCover', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	/** A cover on a map with no WebGL: `draw` is MapLibre drawing its layer once. */
	function mount({ reduced = false, painter = true } = {}) {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const motion = new EventTarget() as EventTarget & { matches: boolean };
		motion.matches = reduced;
		vi.stubGlobal('matchMedia', () => motion);
		let layer: maplibregl.CustomLayerInterface | null = null;
		const gl = new Proxy(
			{ getShaderParameter: () => true },
			{ get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? (() => ({})) }
		) as unknown as WebGLRenderingContext;
		const map = {
			addLayer: (l: maplibregl.CustomLayerInterface) => {
				layer = l;
				l.onAdd!(map as never, gl);
			},
			getLayer: () => layer ?? undefined,
			removeLayer: () => {
				layer!.onRemove!(map as never, gl);
				layer = null;
			},
			getZoom: () => 12,
			getCenter: () => ({ lng: 8, lat: 47 }),
			getCanvas: () => ({ width: 800, height: 600, clientWidth: 800 }),
			isMoving: () => false,
			loaded: () => true,
			triggerRepaint: vi.fn(),
			fire: vi.fn(),
			painter: painter ? { options: {}, render: vi.fn() } : undefined
		};
		const cover = mountCover(map as never, 'fog-cover', {
			look: FOG_DEFAULTS,
			ground: { onDark: true },
			atOnce: true
		});
		const draw = () => layer!.render(gl, new Array(16).fill(0) as never);
		const hide = (hidden: boolean) => {
			vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
			document.dispatchEvent(new Event('visibilitychange'));
		};
		const reduce = (on: boolean) => {
			motion.matches = on;
			motion.dispatchEvent(new Event('change'));
		};
		return { map, cover, draw, hide, reduce };
	}

	it('drifts by drawing the map once more, without MapLibre loop', () => {
		const { map, draw } = mount();
		draw();
		vi.advanceTimersByTime(66);
		expect(map.painter!.render).toHaveBeenCalledOnce();
		expect(map.triggerRepaint).not.toHaveBeenCalled();
	});

	it('asks for an ordinary picture where MapLibre has no painter to call', () => {
		const { map, draw } = mount({ painter: false });
		draw();
		vi.advanceTimersByTime(66);
		expect(map.triggerRepaint).toHaveBeenCalledOnce();
	});

	it('sets no timer with reduced motion, also when asked for while on', () => {
		const still = mount({ reduced: true });
		still.draw();
		expect(vi.getTimerCount()).toBe(0);
		still.cover.destroy();

		const f = mount();
		f.draw();
		f.reduce(true);
		f.draw();
		expect(vi.getTimerCount()).toBe(0);
		f.reduce(false);
		f.draw();
		expect(vi.getTimerCount()).toBe(1);
	});

	it('draws nothing while the page is hidden and goes on when it is visible', () => {
		const { map, draw, hide } = mount();
		draw();
		hide(true);
		vi.advanceTimersByTime(1000);
		expect(map.painter!.render).not.toHaveBeenCalled();
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		hide(false);
		expect(map.triggerRepaint).toHaveBeenCalledOnce();
		draw();
		vi.advanceTimersByTime(66);
		expect(map.painter!.render).toHaveBeenCalledOnce();
	});

	it('runs a fade at full speed and stops drifting once it has lifted', () => {
		const { map, draw } = mount();
		const layer = map.getLayer() as unknown as { fadeTo(o: number, ms: number): void };
		layer.fadeTo(0, 400);
		draw();
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(400);
		map.triggerRepaint.mockClear();
		draw();
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('leaves no layer and no timer when destroyed', () => {
		const { map, cover, draw, hide } = mount();
		draw();
		cover.destroy();
		expect(map.getLayer()).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
		hide(false);
		expect(map.triggerRepaint).not.toHaveBeenCalled();
	});
});
