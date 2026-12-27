import { describe, it, expect } from 'vitest';
import { drawPicture, fitted, type Ink } from '$lib/picture/draw';
import { MAP_CREDIT } from '$lib/picture/basemap';
import { pictureEnds } from '$lib/picture/track';
import {
	buildPicture,
	figuresOf,
	type PictureChoices,
	type PictureModel
} from '$lib/picture/model';
import type { PicturePoint } from '$lib/picture/track';
import { LAT_M, north } from './fixes';

const STATS = { distanceKm: 12.34, movingS: 900, avgMovingKmh: 49.4, maxKmh: 93.6 };
const FROM = Date.parse('2026-11-14T07:12:00Z');
const choices = (p: Partial<PictureChoices> = {}): PictureChoices => ({
	format: 'story',
	ground: 'night',
	hideEnds: false,
	deviceName: false,
	placeNames: false,
	coordinates: false,
	hideUsual: true,
	map: false,
	video: false,
	...p
});
const NAMES = { device: 'Test van', places: ['Littleby', 'Bigton'] as const };
const said = (m: PictureModel) => m.captions.flatMap((c) => c.parts).join(' | ');
const bounds = (m: PictureModel) => {
	const all = m.runs.flat();
	const xs = all.map((p) => p.x);
	const ys = all.map((p) => p.y);
	return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

/** A square of 2 km on the ground, at 60 N, where a degree of longitude is half one of latitude. */
function square(): PicturePoint[] {
	const lngM = LAT_M / Math.cos((60 * Math.PI) / 180);
	const corners = [
		[0, 0],
		[0, 2000],
		[2000, 2000],
		[2000, 0],
		[0, 0]
	];
	return corners.map(([e, n], i) => ({
		ts: i * 90_000,
		lat: 60 + n * LAT_M,
		lng: 1 + e * lngM,
		speed: 80
	}));
}

describe('buildPicture', () => {
	it.each(['story', 'square', 'sticker'] as const)(
		'draws a square on the ground as a square, inside the picture (%s)',
		(format) => {
			const m = buildPicture(square(), STATS, FROM, choices({ format }));
			const b = bounds(m);
			expect((b.x1 - b.x0) / (b.y1 - b.y0)).toBeCloseTo(1, 1);
			expect(b.x0).toBeGreaterThan(0);
			expect(b.x1).toBeLessThan(m.width);
			expect(b.y0).toBeGreaterThan(0);
			expect(b.y1).toBeLessThan(m.height);
		}
	);

	it('has the output sizes, and a sticker as tall as its track', () => {
		const at = (format: PictureChoices['format'], p = square()) =>
			buildPicture(p, STATS, FROM, choices({ format }));
		expect([at('story').width, at('story').height]).toEqual([1080, 1920]);
		expect([at('square').width, at('square').height]).toEqual([1080, 1080]);
		const wide = north(100, 100).map((p, i) => ({ ...p, lat: 47, lng: 1 + i * 0.001 }));
		expect(at('sticker', wide).height).toBeLessThan(at('sticker').height);
		expect(at('sticker').ribbon).toBeNull();
	});

	it('does not blow a few metres of wander up to the whole picture', () => {
		const m = buildPicture(north(3, 5, { speed: 4 }), STATS, FROM, choices());
		const b = bounds(m);
		expect(b.y1 - b.y0).toBeLessThan(200);
	});

	it('trims line, ribbon and profile alike with start and end hidden', () => {
		const fixes = north(101, 100).map((p, i) => ({ ...p, alt: 400 + i * 2 }));
		const whole = buildPicture(fixes, STATS, FROM, choices());
		const cut = buildPicture(fixes, STATS, FROM, choices({ hideEnds: true }));
		// The ribbon spans its box either way: 10 km whole, 9.4 km cut.
		const feet = (m: PictureModel) => m.ribbon!.height.flat();
		expect(cut.ribbon!.speed.flat()[0].x).toBeCloseTo(cut.ribbon!.x, 6);
		expect(feet(cut)[0].x).toBeCloseTo(cut.ribbon!.x, 6);
		// The line keeps its size in the box, so the cut shows in which fixes it has.
		expect(cut.runs[0].length).toBeLessThanOrEqual(whole.runs[0].length);
		expect(cut.start).not.toBeNull();
	});

	it('leaves out what is missing, never a zero', () => {
		expect(figuresOf(null)).toEqual([]);
		const labels = (s: typeof STATS) => figuresOf(s).map((f) => f.label);
		expect(labels(STATS)).toEqual(['Distance', 'Moving time', 'Average', 'Top speed']);
		expect(labels({ ...STATS, movingS: 0, avgMovingKmh: 0, maxKmh: 0 })).toEqual(['Distance']);
		const still = buildPicture(north(20, 100, { speed: 0 }), null, FROM, choices());
		expect(still.ribbon).toBeNull();
	});

	it('shows no profile without altitude or on flat ground', () => {
		const height = (alt: (i: number) => number) =>
			buildPicture(
				north(50, 100).map((p, i) => ({ ...p, alt: alt(i) })),
				STATS,
				FROM,
				choices()
			).ribbon!.height;
		expect(height(() => 0)).toEqual([]);
		expect(height((i) => 400 + (i % 3))).toEqual([]);
		expect(height((i) => 400 + i * 3).length).toBe(1);
	});

	it('keeps a gap in line and ribbon', () => {
		const fixes = [...north(20, 100), ...north(20, 100, { lat: 47.05, t: 900_000 })];
		const m = buildPicture(fixes, STATS, FROM, choices());
		expect(m.runs).toHaveLength(2);
		expect(m.ribbon!.speed).toHaveLength(2);
	});

	/** A drive north with `n` stands of three minutes along it. */
	function withStands(n: number): PicturePoint[] {
		const out: PicturePoint[] = [];
		let t = 0;
		for (let leg = 0; leg <= n; leg++) {
			const lat = 47 + leg * 1000 * LAT_M;
			out.push(...north(11, 100, { lat, t }));
			const last = out[out.length - 1];
			out.push({ ...last, ts: last.ts + 1000, speed: 0 });
			out.push({ ...last, ts: last.ts + 180_000, speed: 0 });
			t = last.ts + 181_000;
		}
		return out;
	}

	it.each([
		[3, 3],
		[20, 0]
	])('of %i stands marks %i, on the line and as notches in the ribbon', (stands, marked) => {
		const m = buildPicture(withStands(stands), STATS, FROM, choices());
		expect(m.stops).toHaveLength(marked);
		const foot = m.ribbon!.y + m.ribbon!.h;
		expect(m.ribbon!.speed.flat().filter((p) => p.y === foot)).toHaveLength(marked);
	});

	it('averages noisy speeds, so neither line nor ribbon flickers', () => {
		const noisy = north(2000, 10, { stepS: 1 }).map((p, i) => ({ ...p, speed: i % 2 ? 60 : 20 }));
		const m = buildPicture(noisy, STATS, FROM, choices());
		for (const p of [...m.runs[0].slice(5, -5), ...m.ribbon!.speed[0]])
			expect(Math.abs(p.kmh - 40)).toBeLessThan(3);
	});

	it('has nothing to draw for a drive without fixes', () => {
		const m = buildPicture([], STATS, FROM, choices({ hideEnds: true }));
		expect([m.runs, m.start, m.end, m.ribbon]).toEqual([[], null, null, null]);
	});
});

describe('what the switches add', () => {
	const fixes = north(51, 100, { lat: 47.1234, lng: 1.5678 });
	const build = (p: Partial<PictureChoices>, names = NAMES as Parameters<typeof buildPicture>[4]) =>
		buildPicture(fixes, STATS, FROM, choices(p), names);
	const all = { deviceName: true, placeNames: true, coordinates: true };

	it.each(['story', 'square', 'sticker'] as const)('is nothing until switched on (%s)', (format) => {
		expect(said(build({ format }))).not.toMatch(/Test van|Littleby|47\./);
		const text = said(build({ format, ...all }));
		expect(text).toContain('Test van');
		expect(text).toContain('Littleby | Bigton');
		expect(text).toContain('47.12340, 1.56780');
	});

	it.each(['story', 'square', 'sticker'] as const)(
		'gets room of its own, inside the picture (%s)',
		(format) => {
			const m = build({ format, ...all });
			const ys = m.captions.map((c) => c.y);
			ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBeGreaterThanOrEqual(30));
			// The square's mark stands at the head, beside the date.
			if (format !== 'square') expect(ys[ys.length - 1]).toBeLessThan(m.mark.y);
			const below = format === 'sticker' ? m.figures[m.figures.length - 1].y : null;
			const top = Math.min(...m.runs.flat().map((p) => p.y));
			if (below === null) expect(top).toBeGreaterThan(ys[ys.length - 1]);
			else expect(ys[0]).toBeGreaterThan(below);
		}
	);

	it('gives the coordinates of the drawn ends, or of the true ones', () => {
		const coords = (hideEnds: boolean) => said(build({ coordinates: true, hideEnds }));
		expect(coords(false)).toContain('47.12340, 1.56780 | 47.16837, 1.56780');
		expect(coords(true)).toContain('47.12610, 1.56780 | 47.16567, 1.56780');
		expect(coords(true)).not.toContain('47.12340');
	});

	it('says a place once when start and end read the same, and nothing while unknown', () => {
		const places = (p: readonly [string, string] | null) =>
			build({ placeNames: true }, { places: p }).captions.map((c) => c.parts);
		expect(places(['Bigton', 'Bigton'])).toContainEqual(['Bigton']);
		expect(places(null)).toHaveLength(2);
	});

	it('gives two long places a line each', () => {
		const places = ['Saint-Exemple-sur-la-Rivière', 'Oberunterhinterdorf'] as const;
		const parts = build({ placeNames: true }, { places }).captions.map((c) => c.parts);
		expect(parts).toContainEqual([places[0]]);
		expect(parts).toContainEqual([`→ ${places[1]}`]);
	});

	it('cuts the longest part until the line fits, never a short one for it', () => {
		const ctx = { measureText: (s: string) => ({ width: 10 * [...s].length }) as TextMetrics };
		expect(fitted(ctx, ['Ab', 'Cd'], ' → ', 100)).toBe('Ab → Cd');
		const out = fitted(ctx, ['Spot', 'An exceedingly long place name 🚐🚐'], ' → ', 200);
		expect(out).toMatch(/^Spot → An exceed.*…$/);
		expect(out.length).toBeLessThanOrEqual(20);
	});
});

describe('drawPicture', () => {
	it.each(['story', 'square', 'sticker'] as const)(
		'writes the date and the figures, no coordinate (%s)',
		(format) => {
			const written: string[] = [];
			const ctx = new Proxy({} as Record<string, unknown>, {
				get: (target, key: string) =>
					key in target
						? target[key]
						: (...args: unknown[]) => {
								if (key === 'fillText') written.push(String(args[0]));
								if (key === 'measureText') return { width: 10 * String(args[0]).length };
								if (key === 'createRadialGradient') return { addColorStop: () => {} };
							},
				set: (target, key: string, value) => ((target[key] = value), true)
			});
			const fixes = north(50, 100, { lat: 47.1234, lng: 1.5678 });
			const model = buildPicture(fixes, STATS, FROM, choices({ format }));
			const ink = new Proxy({}, { get: () => 'ink' }) as Ink;
			drawPicture(ctx as unknown as CanvasRenderingContext2D, model, ink, 'sans-serif', null);
			const text = written.join('');
			expect(text).toContain('KalaMaps');
			expect(text).toContain('Moving time');
			expect(text).not.toMatch(/47\.1|1\.56/);
		}
	);
});

describe('the map behind the line', () => {
	/** MapLibre's camera: Web Mercator, 512 px tiles, here two device pixels to one. */
	function onMap(m: PictureModel, at: { lat: number; lng: number }) {
		const world = 512 * 2 ** m.view!.zoom;
		const px = (p: { lat: number; lng: number }) => ({
			x: ((p.lng + 180) / 360) * world,
			y: ((1 - Math.asinh(Math.tan((p.lat * Math.PI) / 180)) / Math.PI) / 2) * world
		});
		const [a, c] = [px(at), px(m.view!)];
		return { x: (a.x - c.x) * 2 + m.width / 2, y: (a.y - c.y) * 2 + m.height / 2 };
	}

	it.each([
		['1 km', 11, 100],
		['several hundred km', 301, 1500]
	])('puts both ends of a drive of %s where the map has them', (_, n, stepM) => {
		const fixes = north(n, stepM, { stepS: stepM / 20 }).map((f, i) => ({
			...f,
			lng: 1 + i * 0.0004 * (stepM / 100)
		}));
		for (const format of ['story', 'square'] as const)
			for (const hideEnds of [false, true]) {
				const m = buildPicture(fixes, STATS, FROM, choices({ format, hideEnds }));
				pictureEnds(fixes, hideEnds)!.forEach((end, i) => {
					const dot = i ? m.end! : m.start!;
					expect(onMap(m, end).x).toBeCloseTo(dot.x, 3);
					expect(onMap(m, end).y).toBeCloseTo(dot.y, 3);
				});
			}
	});

	it('has no camera for the transparent sticker or without a line', () => {
		expect(buildPicture(north(20, 100), STATS, FROM, choices({ format: 'sticker' })).view).toBeNull();
		expect(buildPicture([], STATS, FROM, choices({})).view).toBeNull();
	});

	it.each(['story', 'square'] as const)('is credited whenever it is drawn (%s)', (format) => {
		const texts = (map: CanvasImageSource | null) => {
			const written: string[] = [];
			const ctx = new Proxy(
				{},
				{
					get: (_, key) => {
						if (key === 'measureText') return (s: string) => ({ width: 10 * s.length });
						if (key === 'fillText') return (s: string) => written.push(s);
						if (String(key).startsWith('create')) return () => ({ addColorStop: () => {} });
						return () => {};
					},
					set: () => true
				}
			) as CanvasRenderingContext2D;
			const m = buildPicture(north(20, 100), STATS, FROM, choices({ format }));
			drawPicture(ctx, m, {} as Ink, 'sans', null, map);
			return written;
		};
		expect(texts({} as CanvasImageSource)).toContain(MAP_CREDIT);
		expect(MAP_CREDIT).toContain('© OpenStreetMap');
		expect(texts(null)).not.toContain(MAP_CREDIT);
	});
});
