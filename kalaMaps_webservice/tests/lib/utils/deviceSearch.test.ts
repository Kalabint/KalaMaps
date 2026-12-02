import { describe, it, expect } from 'vitest';
import { searchDevices } from '$lib/utils/deviceSearch';

const devices = [
	{ name: 'Blue van', uniqueId: '860000000000017' },
	{ name: 'Trailer', uniqueId: 'TR-22' },
	{ name: null, uniqueId: null }
];

describe('searchDevices', () => {
	it('keeps every device for a blank query, and returns the list itself', () => {
		expect(searchDevices(devices, '   ')).toBe(devices);
	});

	it('matches the name in any case', () => {
		expect(searchDevices(devices, 'VAN')).toEqual([devices[0]]);
	});

	it('matches the identifier', () => {
		expect(searchDevices(devices, 'tr-2')).toEqual([devices[1]]);
		expect(searchDevices(devices, '0017')).toEqual([devices[0]]);
	});

	it('finds nothing for a text no device carries, a device without name or identifier included', () => {
		expect(searchDevices(devices, 'xyz')).toEqual([]);
	});
});
