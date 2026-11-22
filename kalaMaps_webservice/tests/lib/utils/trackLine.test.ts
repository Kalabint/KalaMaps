import { describe, it, expect } from 'vitest';
import { predictionLayers } from '$lib/utils/trackLine';
import { speedColorKmh } from '$lib/utils/colormap';

// /map's prediction and live delta's stretch ahead are both drawn through here.
describe('predictionLayers', () => {
	const segments = [
		{ idx: 0, path: [[7.4, 47.19], [7.401, 47.19]], speed: 30 },
		{ idx: 1, path: [[7.401, 47.19], [7.402, 47.19]], speed: 120 }
	];

	it('draws the trip line in speed colours, translucent, cased along the whole path', () => {
		const [casing, core] = predictionLayers('p', segments);
		expect(casing.id).toBe('p-casing');
		expect(casing.data[0].path).toEqual([
			[7.4, 47.19],
			[7.401, 47.19],
			[7.402, 47.19]
		]);
		expect(core.id).toBe('p-core');
		expect(core.data).toBe(segments);
		expect(core.getColor(segments[0])).toEqual(speedColorKmh(30));
		expect(core.getColor(segments[1])).toEqual(speedColorKmh(120));
		expect(casing.opacity).toBe(0.6);
		expect(core.opacity).toBe(0.6);
	});

	it('draws nothing without segments', () => {
		expect(predictionLayers('p', [])).toEqual([]);
	});
});
