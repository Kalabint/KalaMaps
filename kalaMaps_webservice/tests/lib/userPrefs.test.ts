import { describe, it, expect } from 'vitest';
import { normalizeUserPrefs, USER_PREFS_GUARDS } from '$lib/userPrefs';

describe('mainDevice pref', () => {
	it('accepts a device key or null, rejects anything else', () => {
		const ok = USER_PREFS_GUARDS.mainDevice;
		expect(ok('cf008b929030:1')).toBe(true);
		expect(ok(null)).toBe(true);
		expect(ok('12')).toBe(false);
		expect(ok(12)).toBe(false);
		expect(ok(undefined)).toBe(false);
	});

	it('defaults to null and survives a stored blob', () => {
		expect(normalizeUserPrefs({}).mainDevice).toBeNull();
		expect(normalizeUserPrefs({ mainDevice: 'osm:4' }).mainDevice).toBe('osm:4');
		expect(normalizeUserPrefs({ mainDevice: 'junk' }).mainDevice).toBeNull();
	});
});
