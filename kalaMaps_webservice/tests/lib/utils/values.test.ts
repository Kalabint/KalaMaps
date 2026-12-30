import { describe, expect, it } from 'vitest';
import { compass, formatValue, valueName, VALUES } from '$lib/utils/values';

describe('formatValue', () => {
	it.each([
		['speed', 4, '7.4 km/h'],
		['speed', 30, '56 km/h'],
		['speed', 0, '0 km/h'],
		['obdSpeed', 80, '80 km/h'],
		['totalDistance', 12345, '12.3 km'],
		['altitude', 548.4, '548 m'],
		['course', 92, '92° E'],
		['latitude', 46.1234567, '46.12346°'],
		['power', 12.64, '12.6 V'],
		['batteryLevel', 87, '87 %'],
		['ignition', false, 'Off'],
		['motion', true, 'Yes'],
		['fuel', 41.5, '41.50 l'],
		['hours', 5_400_000, '1 h 30 m'],
		['coolantTemp', 88, '88.0 °C'],
		['hdop', 0.849, '0.8'],
		['alarm', 'lowBattery,sos', 'Low battery, SOS']
	])('%s %s', (key, v, out) => expect(formatValue(key, v)).toBe(out));

	it('shows an unknown key raw, an object on one line', () => {
		expect(formatValue('io36', 1234.5678)).toBe('1234.5678');
		expect(formatValue('io9', true)).toBe('true');
		expect(formatValue('network', { radioType: 'lte' })).toBe('{"radioType":"lte"}');
		expect(valueName('io36')).toBe('io36');
	});

	it('has no value for none, and keeps one of another type', () => {
		for (const v of [null, undefined, '']) expect(formatValue('speed', v)).toBeNull();
		expect(formatValue('batteryLevel', 'full')).toBe('full');
	});

	it('names what the app already names as before', () => {
		expect(valueName('battery')).toBe('Tracker battery');
		expect(valueName('power')).toBe('Supply voltage');
		expect(Object.hasOwn(VALUES, 'constructor')).toBe(false);
		expect(valueName('constructor')).toBe('constructor');
	});
});

describe('compass', () => {
	it.each([
		[0, '0° N'],
		[44, '44° NE'],
		[180, '180° S'],
		[359, '359° N'],
		[-90, '270° W']
	])('%d', (d, out) => expect(compass(d)).toBe(out));
});
