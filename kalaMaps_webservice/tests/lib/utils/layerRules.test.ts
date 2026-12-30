import { describe, expect, it } from 'vitest';
import { switchLayer, tidyLayers } from '$lib/utils/layerRules';

const RULES = [
	{ name: 'tracks', rank: 3 },
	{ name: 'fog' },
	{ name: 'heat', rank: 1 },
	{ name: 'traffic', rank: 2 },
	{ name: 'travel', rank: 4 },
	{ name: 'places' }
];
const set = (...names: string[]) => new Set(names);

describe('switchLayer', () => {
	it('chooses one of the ranked in place of another and leaves the rest', () => {
		expect(switchLayer(set('tracks', 'fog', 'places'), 'heat', RULES)).toEqual(
			set('heat', 'fog', 'places')
		);
	});

	it('clears the chosen one when it is chosen again', () => {
		expect(switchLayer(set('heat', 'fog'), 'heat', RULES)).toEqual(set('fog'));
	});

	it('adds and removes an unranked one without touching the chosen one', () => {
		expect(switchLayer(set('travel'), 'fog', RULES)).toEqual(set('travel', 'fog'));
		expect(switchLayer(set('travel', 'fog'), 'fog', RULES)).toEqual(set('travel'));
	});

	it('leaves the given set as it is', () => {
		const on = set('tracks');
		switchLayer(on, 'heat', RULES);
		expect(on).toEqual(set('tracks'));
	});
});

describe('tidyLayers', () => {
	it('keeps the first of travel, tracks, traffic and heat', () => {
		const all = ['heat', 'traffic', 'tracks', 'travel'];
		for (const kept of ['travel', 'tracks', 'traffic', 'heat']) {
			expect(tidyLayers(set(...all, 'fog', 'places'), RULES)).toEqual(set(kept, 'fog', 'places'));
			all.splice(all.indexOf(kept), 1);
		}
	});

	it('keeps a set that already follows the rule, and names it does not know', () => {
		expect(tidyLayers(set('heat', 'fog', 'passes'), RULES)).toEqual(set('heat', 'fog', 'passes'));
		expect(tidyLayers(set(), RULES)).toEqual(set());
	});
});
