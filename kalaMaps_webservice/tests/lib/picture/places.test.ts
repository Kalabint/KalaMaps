import { describe, it, expect, vi, afterEach } from 'vitest';
import { MVTWriter } from '@loaders.gl/mvt';
import { labelsOf, lookupPlaces, nearestPlace, tilesAround } from '$lib/picture/places';
import { LAT_M } from './fixes';

const AT = { lat: 47, lng: 1 };
/** A label `m` metres north of AT. */
const label = (name: string, kind: string, m: number) => ({
	name,
	kind,
	lat: AT.lat + m * LAT_M,
	lng: AT.lng
});

describe('nearestPlace', () => {
	it('takes the village the point lies in over a city some way off', () => {
		const labels = [label('Bigton', 'city', 4000), label('Littleby', 'village', 900)];
		expect(nearestPlace(labels, AT)).toBe('Littleby');
	});

	it('takes the city over a village that is further by its reach', () => {
		const labels = [label('Bigton', 'city', 800), label('Littleby', 'village', 1800)];
		expect(nearestPlace(labels, AT)).toBe('Bigton');
	});

	it.each(['city', 'town', 'village', 'suburb'])('names a %s', (kind) => {
		expect(nearestPlace([label('Here', kind, 100)], AT)).toBe('Here');
	});

	it('knows no other class, and nothing far off', () => {
		const labels = [
			label('Farm', 'hamlet', 50),
			label('Land', 'country', 0),
			label('Away', 'village', 3100),
			label('Too far', 'city', 9100)
		];
		expect(nearestPlace(labels, AT)).toBeNull();
		expect(nearestPlace([], AT)).toBeNull();
	});
});

/** The tile holding AT, with these labels in a `place` layer, as the server sends it. */
function tileWith(
	labels: { kind: string; props: Record<string, string>; m: number }[]
): ArrayBuffer {
	const [t] = tilesAround(AT, 12);
	const n = 2 ** t.z;
	const features = labels.map(({ kind, props, m }) => {
		const lat = ((AT.lat + m * LAT_M) * Math.PI) / 180;
		const x = ((AT.lng + 180) / 360) * n - t.x;
		const y = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n - t.y;
		return {
			type: 'Feature',
			geometry: { type: 'Point', coordinates: [x * 4096, y * 4096] },
			properties: { class: kind, ...props }
		};
	});
	return MVTWriter.encodeSync!(features as never, {
		mvt: { layerName: 'place', extent: 4096, tileIndex: undefined }
	}) as ArrayBuffer;
}

describe('the tiles', () => {
	afterEach(() => vi.unstubAllGlobals());

	const data = () =>
		tileWith([
			{ kind: 'village', props: { name: 'Ørten', 'name:latin': 'Orten' }, m: 200 },
			{ kind: 'city', props: { name: 'Bigton' }, m: 5000 }
		]);

	it('reads name:latin, else name, at the label’s position', () => {
		const labels = labelsOf(data(), tilesAround(AT, 12)[0]);
		expect(labels.map((l) => [l.name, l.kind])).toEqual([
			['Orten', 'village'],
			['Bigton', 'city']
		]);
		expect((labels[0].lat - AT.lat) / LAT_M).toBeCloseTo(200, -1);
	});

	it('covers the ground around the point, a few tiles', () => {
		const tiles = tilesAround(AT, 12);
		expect(tiles.length).toBeGreaterThanOrEqual(1);
		expect(tiles.length).toBeLessThanOrEqual(9);
		expect(tilesAround({ lat: 0, lng: 179.999 }, 12).map((t) => t.x)).toContain(0);
	});

	function serve(tile: () => ArrayBuffer | null) {
		const asked: string[] = [];
		vi.stubGlobal('fetch', async (url: string) => {
			asked.push(url);
			const json = url.includes('/styles/')
				? { sources: { openmaptiles: { url: 'https://tiles.test/planet' } } }
				: { tiles: ['https://tiles.test/{z}/{x}/{y}.pbf'], maxzoom: 14 };
			// The labels lie in the point's own tile; its neighbours are empty.
			const [own] = tilesAround(AT, 12);
			const mine = url.endsWith(`/${own.z}/${own.x}/${own.y}.pbf`);
			const bytes = url.endsWith('.pbf') ? tile() : null;
			const body = bytes && (mine ? bytes : new ArrayBuffer(0));
			return {
				ok: !url.endsWith('.pbf') || body !== null,
				json: async () => json,
				arrayBuffer: async () => body
			};
		});
		return asked;
	}

	it('names both ends from the style’s tile source', async () => {
		const asked = serve(data);
		expect(await lookupPlaces([AT, AT], new AbortController().signal)).toEqual(['Orten', 'Orten']);
		expect(asked[1]).toBe('https://tiles.test/planet');
		expect(asked[2]).toMatch(/^https:\/\/tiles\.test\/12\/\d+\/\d+\.pbf$/);
	});

	it.each([
		['the server fails', () => null],
		['nothing is near', () => tileWith([{ kind: 'city', props: { name: 'Far' }, m: 20_000 }])]
	])('answers null when %s', async (_, tile) => {
		serve(tile);
		expect(await lookupPlaces([AT, AT], new AbortController().signal)).toBeNull();
	});
});
