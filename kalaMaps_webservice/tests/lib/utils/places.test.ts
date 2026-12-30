import { describe, expect, it } from 'vitest';
import { parsePlaceInput, placeAt, routeLabel, type NamedPlace } from '$lib/utils/places';

const place = (id: number, name: string, lat: number, radiusM: number): NamedPlace => ({
	id,
	name,
	icon: 'place',
	lat,
	lon: 20,
	radiusM
});
// About 111 m per 0.001 degrees of latitude.
const PLACES = [place(1, 'Depot', 10, 500), place(2, 'Gate', 10.002, 80)];

describe('placeAt', () => {
	it('takes the nearest place among those whose own radius holds the point', () => {
		expect(placeAt(PLACES, 10.0018, 20)?.name).toBe('Gate');
		// Nearer to the gate, but outside its radius.
		expect(placeAt(PLACES, 10.0012, 20)?.name).toBe('Depot');
		expect(placeAt(PLACES, 10.01, 20)).toBeNull();
	});

	it('has no place for a point that is missing', () => {
		expect(placeAt(PLACES, undefined, 20)).toBeNull();
	});
});

describe('routeLabel', () => {
	const at = (startLat: number, endLat: number) => ({ startLat, startLon: 20, endLat, endLon: 20 });

	it('names both ends, one, or nothing', () => {
		expect(routeLabel(PLACES, at(10, 10.002))).toBe('Depot → Gate');
		expect(routeLabel(PLACES, at(10, 11))).toBe('Depot →');
		expect(routeLabel(PLACES, at(11, 10))).toBe('→ Depot');
		expect(routeLabel(PLACES, at(11, 11))).toBeNull();
		expect(routeLabel(PLACES, {})).toBeNull();
	});
});

describe('parsePlaceInput', () => {
	const ok = { name: ' Depot ', icon: 'work', lat: 10, lon: 20, radiusM: 120.4 };

	it('trims the name and rounds the radius', () => {
		expect(parsePlaceInput(ok)).toEqual({ ...ok, name: 'Depot', radiusM: 120 });
	});

	it('defaults the icon and the radius', () => {
		expect(parsePlaceInput({ name: 'A', lat: 0, lon: 0 })).toMatchObject({
			icon: 'place',
			radiusM: 300
		});
	});

	it.each([
		{ ...ok, name: '  ' },
		{ ...ok, name: 'x'.repeat(41) },
		{ ...ok, icon: 'castle' },
		{ ...ok, icon: 'toString' },
		{ ...ok, lat: 91 },
		{ ...ok, lon: '20' },
		{ ...ok, radiusM: 49 },
		{ ...ok, radiusM: 1001 },
		null
	])('refuses %j', (body) => {
		expect(typeof parsePlaceInput(body)).toBe('string');
	});

	it('counts characters as the database does', () => {
		expect(typeof parsePlaceInput({ ...ok, name: '🏠'.repeat(40) })).toBe('object');
	});
});
