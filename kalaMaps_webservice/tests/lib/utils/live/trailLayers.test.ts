import { describe, it, expect } from 'vitest';
import { liveTrailLayers } from '$lib/utils/live/trailLayers';

const trail = (kmh: number) => [
	{ lon: 8, lat: 47, kmh, t: 0 },
	{ lon: 8.001, lat: 47, kmh, t: 1000 },
	{ lon: 8.002, lat: 47, kmh, t: 2000 }
];
const trails = { 'srv:1': trail(30), 'srv:2': trail(NaN) };
const ids = (layers: { id: string }[]) => layers.map((l) => l.id);
const of = (key: string) => ['casing', 'core', 'chevrons'].map((p) => `live-trail-${key}-${p}`);

describe('liveTrailLayers', () => {
	it("draws the followed device's line on top, up to the fixes passed", () => {
		const layers = liveTrailLayers(trails, 'srv:1', trails['srv:1'].slice(0, 2));
		expect(ids(layers)).toEqual([...of('srv:2'), ...of('srv:1')]);
		expect(layers[layers.length - 1].data).toHaveLength(1);
		// No end marks: the drive is not over.
		expect(layers[layers.length - 1].ends).toBe(false);
	});

	it('leaves the followed device out where the page draws its line itself', () => {
		expect(ids(liveTrailLayers(trails, 'srv:1'))).toEqual(of('srv:2'));
	});

	it("builds no other device's line again when one trail changes", () => {
		const first = liveTrailLayers(trails, null);
		const next = liveTrailLayers({ ...trails, 'srv:2': trail(50) }, null);
		expect(next[0]).toBe(first[0]);
		expect(next[3]).not.toBe(first[3]);
	});

	it('gives a fix without a speed no colour of the scale', () => {
		const core = liveTrailLayers(trails, null).find((l) => l.id === 'live-trail-srv:2-core')!;
		expect(core.getColor(core.data[0])).toEqual([130, 130, 130, 200]);
	});
});
