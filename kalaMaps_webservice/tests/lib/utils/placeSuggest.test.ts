import { describe, expect, it } from 'vitest';
import { namesAt, orderNames, type Around, type Poi } from '$lib/utils/placeSuggest';
import { NAME_MAX } from '$lib/utils/places';

const M = 111_195;
const lat = (north: number) => 10 + north / M;
const spot = { lat: 10, lon: 20, radiusM: 50 };
const poi = (name: string, cls: string, north: number, subclass = cls): Poi => ({
	name,
	class: cls,
	subclass,
	lat: lat(north),
	lon: 20
});
const around = (pois: Poi[], street = true): Around => ({
	pois,
	streets: street
		? [
				{
					name: 'Long Road',
					lines: [
						[
							[19.999, lat(30)],
							[20.001, lat(30)]
						]
					]
				}
			]
		: [],
	numbers: [{ number: '12', lat: lat(20), lon: 20 }]
});

describe('namesAt', () => {
	it('puts the nearest first and the address last, or first where one sleeps', () => {
		const names = namesAt(
			around([poi('Hill School', 'school', 40), poi('Cuts', 'hairdresser', 10)]),
			spot
		);
		expect(names).toEqual([
			{ name: 'Cuts', icon: 'place' },
			{ name: 'Hill School', icon: 'school' },
			{ name: 'Long Road 12', icon: 'place', address: true }
		]);
		expect(orderNames(names, true).map((n) => n.name)).toEqual([
			'Long Road 12',
			'Cuts',
			'Hill School'
		]);
		expect(orderNames(names, false)).toEqual(names);
	});

	it('passes over what stands about and what is out of reach', () => {
		const names = namesAt(
			around([
				poi('P1', 'parking', 5),
				poi('Stop', 'bus', 5, 'bus_stop'),
				poi('Far Shop', 'shop', 90)
			]),
			spot
		);
		expect(names).toEqual([{ name: 'Long Road 12', icon: 'place', address: true }]);
	});

	it('gives the street and number where nothing stands, nothing where there is no street', () => {
		expect(namesAt(around([]), spot)).toEqual([
			{ name: 'Long Road 12', icon: 'place', address: true }
		]);
		expect(namesAt(around([], false), spot)).toEqual([]);
	});

	it('keeps the address among four, and names within the length a place may have', () => {
		const shops = [1, 2, 3, 4, 5].map((n) => poi(`${n} ${'x'.repeat(60)}`, 'shop', n));
		const names = namesAt(around(shops), spot);
		expect(names).toHaveLength(4);
		expect(names[3].name).toBe('Long Road 12');
		expect([...names[0].name]).toHaveLength(NAME_MAX);
	});
});
