import { describe, expect, it } from 'vitest';
import { isLiveWindow, parseShows } from '../../../src/lib/shared/shareRules';

const T0 = Date.parse('2025-03-01T10:00:00Z');

describe('parseShows', () => {
	it('gives a link made without switches what it has always shown', () => {
		expect(parseShows(null)).toEqual({ name: false, speed: true, to: null });
	});

	it('keeps what was switched off', () => {
		expect(parseShows({ name: true, speed: false, to: 4 })).toEqual({
			name: true,
			speed: false,
			to: 4
		});
	});

	it('reads the last known position, and none from a half one', () => {
		const last = { ts: T0, lat: 1, lng: 2 };
		expect(parseShows({ last }).last).toEqual(last);
		expect(parseShows({ last: { ts: T0, lat: 1 } })).not.toHaveProperty('last');
	});
});

describe('isLiveWindow', () => {
	it('is live without an end or before it', () => {
		expect(isLiveWindow(null, T0)).toBe(true);
		expect(isLiveWindow(new Date(T0 + 1), T0)).toBe(true);
		expect(isLiveWindow(new Date(T0), T0)).toBe(false);
	});
});
