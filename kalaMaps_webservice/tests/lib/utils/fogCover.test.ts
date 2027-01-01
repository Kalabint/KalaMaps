import { describe, it, expect, vi, afterEach } from 'vitest';
import type * as maplibregl from 'maplibre-gl';
import { cells, followed, localMatrix, mountCover, radiusAt, turns } from '$lib/utils/fogCover';
import { FOG_DEFAULTS } from '$lib/utils/fogLayer';
import { JUDGED, WINDOWS } from '$lib/utils/fogPace';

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

/** What MapLibre hands a custom layer, as far as the fog reads it. */
const args = (mainMatrix: number[]) => ({ defaultProjectionData: { mainMatrix } }) as never;

describe('localMatrix', () => {
	/** A column-major 4 x 4 times a point. */
	const apply = (m: ArrayLike<number>, [x, y]: number[]) =>
		[0, 1, 2, 3].map((r) => m[r] * x + m[4 + r] * y + m[12 + r]);

	/** A camera that looks at `centre` (world), turned by `bearing` and tilted by `pitch`. */
	function camera([cx, cy]: number[], world: number, bearing: number, pitch: number) {
		const [c, s] = [Math.cos(bearing), Math.sin(bearing)];
		const [cp, sp] = [Math.cos(pitch), Math.sin(pitch)];
		return (point: number[]) => {
			const [dx, dy] = [(point[0] - cx) * world, (point[1] - cy) * world];
			const [x, y] = [c * dx - s * dy, s * dx + c * dy];
			const w = 1000 + y * sp;
			return [x / w, (y * cp) / w];
		};
	}

	/** The same camera as MapLibre gives it: clip from world coordinates, in doubles. */
	function matrix(centre: number[], world: number, bearing: number, pitch: number) {
		const see = camera(centre, world, bearing, pitch);
		const [c, s] = [Math.cos(bearing), Math.sin(bearing)];
		const [cp, sp] = [Math.cos(pitch), Math.sin(pitch)];
		const [cx, cy] = centre;
		const col = (x: number, y: number, one: number) => {
			const [dx, dy] = [(x - cx * one) * world, (y - cy * one) * world];
			const [u, v] = [c * dx - s * dy, s * dx + c * dy];
			return [u, v * cp, 0, 1000 * one + v * sp];
		};
		return { see, m: [...col(1, 0, 0), ...col(0, 1, 0), 0, 0, 1, 0, ...col(0, 0, 1)] };
	}

	it('tells where the last picture showed a point of today, also tilted and turned', () => {
		const last = matrix([0.5236, 0.3511], 512 * 2 ** 15, 0.7, 0.9);
		const now = { middle: [0.52362, 0.35108], world: 512 * 2 ** 16 };
		const back = localMatrix(last.m, now.middle, now.world);
		const point = [0.523605, 0.351095];
		const at = point.map((v, i) => (v - now.middle[i]) * now.world);
		const [x, y, , w] = apply(back, at);
		const [ex, ey] = last.see(point);
		expect(x / w).toBeCloseTo(ex, 4);
		expect(y / w).toBeCloseTo(ey, 4);
	});
});

describe('the brush', () => {
	it('has the radius MapLibre interpolates between the stops', () => {
		const stops: [number, number][] = [
			[8, 10],
			[12, 17]
		];
		expect(radiusAt(stops, 2)).toBe(10);
		expect(radiusAt(stops, 11)).toBeCloseTo(10 + (7 * 7) / 15);
		expect(radiusAt(stops, 15)).toBe(17);
	});
});

describe('followed', () => {
	it('goes 1 - 1/e of the way in the points fade, 400 ms, however it is cut into pictures', () => {
		let left = 1;
		for (let i = 0; i < 8; i++) left *= 1 - followed(50);
		expect(1 - left).toBeCloseTo(1 - Math.exp(-1));
		expect(followed(0)).toBe(0);
	});

	it('takes no long step for a late picture', () => {
		expect(followed(5000)).toBe(followed(100));
	});
});

/** A cover on a card with or without half float; `ks` holds the step of each eased picture. */
function mount({ half = true, reduced = false } = {}) {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	const motion = new EventTarget() as EventTarget & { matches: boolean };
	motion.matches = reduced;
	vi.stubGlobal('matchMedia', () => motion);
	const ks: number[] = [];
	const eased: number[] = [];
	const laid: number[] = [];
	const made: object[] = [];
	const gone: object[] = [];
	const known: Record<string, unknown> = {
		getShaderParameter: () => true,
		getUniformLocation: (_: unknown, name: string) => name,
		uniform1f: (name: string, v: number) => {
			if (name === 'u_k') ks.push(v);
			if (name === 'u_eased') eased.push(v);
			if (name === 'u_opacity') laid.push(v);
		},
		createTexture: () => {
			const t = {};
			made.push(t);
			return t;
		},
		deleteTexture: (t: object) => gone.push(t),
		getExtension: () => (half ? { HALF_FLOAT_OES: 1 } : null),
		FRAMEBUFFER_COMPLETE: 1,
		checkFramebufferStatus: () => 1
	};
	const gl = new Proxy(known, {
		get: (t, k) => t[k as string] ?? (() => ({}))
	}) as unknown as WebGL2RenderingContext;
	let layer: maplibregl.CustomLayerInterface | null = null;
	let filled = true;
	let moving = false;
	const events = new Map<string, (e?: unknown) => void>();
	const canvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600 };
	const map = {
		addLayer: (l: maplibregl.CustomLayerInterface) => {
			layer = l;
			l.onAdd!(map as never, gl);
		},
		getLayer: (id: string) =>
			id === 'fog-cover'
				? (layer ?? undefined)
				: {
						heatmapFbos: new Map(
							filled ? [['big-fb', { colorAttachment: { get: () => ({}) } }]] : []
						)
					},
		removeLayer: () => {
			layer!.onRemove!(map as never, gl);
			layer = null;
		},
		getZoom: () => 12,
		getCenter: () => ({ lng: 8, lat: 47 }),
		getPitch: () => 0,
		getCanvas: () => canvas,
		isMoving: () => moving,
		loaded: () => true,
		triggerRepaint: vi.fn(),
		on: (ev: string, fn: () => void) => events.set(ev, fn),
		off: (ev: string) => events.delete(ev)
	};
	const cover = mountCover(map as never, 'fog-cover', {
		look: FOG_DEFAULTS,
		ground: { onDark: false },
		atOnce: true
	});
	cover.open('fog-1');
	/** MapLibre drawing one picture, ms after the last. */
	const picture = (ms: number, matrix = new Array(16).fill(0)) => {
		vi.advanceTimersByTime(ms);
		map.triggerRepaint.mockClear();
		layer!.prerender!(gl, args(matrix));
		layer!.render(gl, args(matrix));
	};
	const fill = (v: boolean) => (filled = v);
	const move = (v: boolean) => (moving = v);
	return { map, cover, canvas, events, ks, eased, laid, made, gone, picture, fill, move };
}

describe('the eased opening', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('takes the first picture at once, then follows by the time passed', () => {
		const f = mount();
		f.picture(16);
		f.picture(50);
		expect(f.ks).toEqual([1, followed(50)]);
		expect(f.eased).toEqual([1, 1]);
	});

	it('holds what is open while a new layer has no density yet', () => {
		const f = mount();
		f.picture(16);
		f.cover.open('fog-2');
		f.fill(false);
		f.picture(16);
		f.fill(true);
		f.picture(16);
		expect(f.ks).toEqual([1, 0, followed(16)]);
	});

	it('draws at full speed until 5 time constants after a change of view or data', () => {
		const f = mount();
		f.picture(16);
		f.picture(1900);
		expect(f.map.triggerRepaint).toHaveBeenCalled();
		f.picture(100);
		expect(f.map.triggerRepaint).not.toHaveBeenCalled();
		f.events.get('sourcedata')!({ sourceId: 'fog-1' });
		f.picture(16);
		expect(f.map.triggerRepaint).toHaveBeenCalled();
		f.picture(2100);
		f.picture(16, new Array(16).fill(1));
		expect(f.map.triggerRepaint).toHaveBeenCalled();
	});

	it('draws the density itself without half float and with reduced motion', () => {
		for (const how of [{ half: false }, { reduced: true }]) {
			const f = mount(how);
			f.picture(16);
			f.picture(16);
			expect(f.ks).toEqual([]);
			expect(f.eased).toEqual([0, 0]);
			f.cover.destroy();
			vi.useRealTimers();
		}
	});

	it('makes its pictures anew on a resize and frees them when removed', () => {
		const f = mount();
		f.picture(16);
		f.canvas.width = 1200;
		f.picture(16);
		// Two eased pictures and the rays' one, each time.
		expect(f.made).toHaveLength(6);
		expect(f.ks).toEqual([1, 1]);
		f.events.get('webglcontextlost')!();
		// The rays' picture goes with the context itself.
		expect(f.gone).toHaveLength(5);
		f.events.get('webglcontextrestored')!();
		f.picture(16);
		f.cover.destroy();
		// All but the rays' one of the lost context.
		expect(f.gone).toHaveLength(f.made.length - 1);
		expect(f.events.size).toBe(0);
	});
});

describe('a device too slow for the fog with depth', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		localStorage.clear();
	});

	it('changes to the flat fog as the movement ends, and starts with it the next time', () => {
		const f = mount();
		f.move(true);
		for (let i = 0; i <= WINDOWS * JUDGED; i++) f.picture(35);
		expect(f.gone).toEqual([]);
		f.move(false);
		f.events.get('moveend')!();
		// The flat one comes up under it first, at full strength of the other.
		f.picture(350);
		f.picture(350);
		expect(f.laid.slice(-2)).toEqual([1, 1]);
		// Then that one fades, and is freed only when out.
		f.picture(350);
		expect(f.laid.at(-1)).toBeCloseTo(0.5);
		expect(f.gone).toEqual([]);
		f.picture(350);
		expect(f.laid.at(-1)).toBe(0);
		expect(f.gone).toHaveLength(1);
		expect(f.made).toHaveLength(3);
		f.cover.destroy();

		const next = mount();
		next.picture(16);
		expect(next.made).toHaveLength(2);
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
		) as unknown as WebGL2RenderingContext;
		/** MapLibre's own render, under the cover's watch. */
		const rendered = vi.fn();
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
			on: vi.fn(),
			off: vi.fn(),
			painter: painter ? { render: rendered } : undefined
		};
		const cover = mountCover(map as never, 'fog-cover', {
			look: FOG_DEFAULTS,
			ground: { onDark: true },
			atOnce: true
		});
		/** One picture of MapLibre's own, which draws the layer. */
		const draw = () => {
			map.painter?.render('style', 'camera');
			// From here on only the drift's calls count.
			rendered.mockClear();
			layer!.render(gl, args(new Array(16).fill(0)));
		};
		const hide = (hidden: boolean) => {
			vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
			document.dispatchEvent(new Event('visibilitychange'));
		};
		const reduce = (on: boolean) => {
			motion.matches = on;
			motion.dispatchEvent(new Event('change'));
		};
		return { map, cover, rendered, draw, hide, reduce };
	}

	it('drifts by drawing the map once more, without MapLibre loop', () => {
		const { map, rendered, draw } = mount();
		draw();
		vi.advanceTimersByTime(66);
		// With what MapLibre handed its painter the last time.
		expect(rendered).toHaveBeenCalledExactlyOnceWith('style', 'camera');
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
		const { map, rendered, draw, hide } = mount();
		draw();
		hide(true);
		vi.advanceTimersByTime(1000);
		expect(rendered).not.toHaveBeenCalled();
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		hide(false);
		expect(map.triggerRepaint).toHaveBeenCalledOnce();
		draw();
		vi.advanceTimersByTime(66);
		expect(rendered).toHaveBeenCalledOnce();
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
