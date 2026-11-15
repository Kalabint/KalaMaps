import { describe, it, expect } from 'vitest';
import { formatLatLon, parseLatLon } from '$lib/utils/mapCentre';

describe('parseLatLon', () => {
	it.each([
		['47.37807, 8.53962', 47.37807, 8.53962],
		['47.37807,8.53962', 47.37807, 8.53962],
		['47.37807 8.53962', 47.37807, 8.53962],
		['  (47.37807,   8.53962) ', 47.37807, 8.53962],
		['-33.8688, 151.2093', -33.8688, 151.2093],
		['90, -180', 90, -180]
	])('accepts %j', (text, lat, lon) => {
		expect(parseLatLon(text)).toEqual({ lat, lon });
	});

	it.each([
		'',
		'47.37807',
		'47.37807, 8.53962, 10',
		'47,37807 8,53962',
		'north, east',
		'91, 8',
		'-90.5, 8',
		'47, 180.1',
		'47, -181'
	])('rejects %j', (text) => {
		expect(parseLatLon(text)).toHaveProperty('error');
	});

	it('round-trips the display format', () => {
		const s = formatLatLon(47.37807458178747, 8.539618213015817);
		expect(s).toBe('47.37807, 8.53962');
		expect(parseLatLon(s)).toEqual({ lat: 47.37807, lon: 8.53962 });
	});
});
