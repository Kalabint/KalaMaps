import { describe, expect, it } from 'vitest';
import { isLiveWindow, parseShows, shareCircles } from '../../../src/lib/shared/shareRules';

const T0 = Date.parse('2025-03-01T10:00:00Z');

describe('parseShows', () => {
	it('gives a link made without switches what it has always shown', () => {
		expect(parseShows(null)).toEqual({ name: false, speed: true, circle: true, to: null });
	});

	it('keeps what was switched off', () => {
		expect(parseShows({ name: true, speed: false, circle: false, to: 4 })).toEqual({
			name: true,
			speed: false,
			circle: false,
			to: 4
		});
	});
});

describe('shareCircles', () => {
	const circle = { lat: 10, lon: 20, radiusM: 300 };

	it('is the maker’s circle, none with the switch off', () => {
		expect(shareCircles(parseShows(null), circle)).toEqual([circle]);
		expect(shareCircles(parseShows({ circle: false }), circle)).toEqual([]);
		expect(shareCircles(parseShows(null), null)).toEqual([]);
	});
});

describe('isLiveWindow', () => {
	it('is live without an end or before it', () => {
		expect(isLiveWindow(null, T0)).toBe(true);
		expect(isLiveWindow(new Date(T0 + 1), T0)).toBe(true);
		expect(isLiveWindow(new Date(T0), T0)).toBe(false);
	});
});
