import { describe, it, expect } from 'vitest';
import {
	normalizeUserPrefs,
	parsePositionItems,
	prefsFromTraccarUser,
	USER_PREFS_GUARDS,
	deviceCardKeys
} from '$lib/userPrefs';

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

describe('mapDefault pref', () => {
	it('accepts a view or null, rejects out-of-range or partial values', () => {
		const ok = USER_PREFS_GUARDS.mapDefault;
		expect(ok({ latitude: 46.95, longitude: 7.45, zoom: 13 })).toBe(true);
		expect(ok({ latitude: 46.95, longitude: 7.45, zoom: null })).toBe(true);
		expect(ok(null)).toBe(true);
		expect(ok({ latitude: 91, longitude: 7.45, zoom: 13 })).toBe(false);
		expect(ok({ latitude: 46.95, longitude: 7.45, zoom: 0 })).toBe(false);
		expect(ok({ latitude: 46.95, longitude: 7.45 })).toBe(false);
		expect(ok('46.95,7.45')).toBe(false);
	});

	it('defaults to null', () => {
		expect(normalizeUserPrefs({}).mapDefault).toBeNull();
		expect(normalizeUserPrefs({ mapDefault: { latitude: 1 } }).mapDefault).toBeNull();
	});
});

describe('prefsFromTraccarUser', () => {
	it('copies the Traccar location, zoom 0 falling back to the km zoom', () => {
		expect(prefsFromTraccarUser({ latitude: 46.95, longitude: 7.45, zoom: 13 })).toEqual({
			mapDefault: { latitude: 46.95, longitude: 7.45, zoom: 13 }
		});
		expect(prefsFromTraccarUser({ latitude: 46.95, longitude: 7.45, zoom: 0 })).toEqual({
			mapDefault: { latitude: 46.95, longitude: 7.45, zoom: null }
		});
	});

	it('clears mapDefault when Traccar has no location (0,0) or no fields', () => {
		expect(prefsFromTraccarUser({ latitude: 0, longitude: 0, zoom: 0 })).toEqual({
			mapDefault: null
		});
		expect(prefsFromTraccarUser({})).toEqual({ mapDefault: null });
	});

	it('copies deviceSecondary only when km can show that field', () => {
		const at = (deviceSecondary: unknown) =>
			prefsFromTraccarUser({ attributes: { deviceSecondary } }).deviceSecondary;
		expect(at('model')).toBe('model');
		expect(at('uniqueId')).toBe('uniqueId');
		expect(at('motion')).toBeUndefined();
		expect(at('')).toBeUndefined();
		expect(prefsFromTraccarUser({}).deviceSecondary).toBeUndefined();
	});
});

describe('positionItems pref', () => {
	it('defaults to Traccar’s items and survives a stored blob', () => {
		expect(normalizeUserPrefs({}).positionItems).toBe('fixTime,address,speed,parkedSince,totalDistance');
		expect(normalizeUserPrefs({ positionItems: 'speed,sat' }).positionItems).toBe('speed,sat');
	});
	it('rejects anything that is not a plain list of keys', () => {
		const ok = USER_PREFS_GUARDS.positionItems;
		expect(ok('')).toBe(true);
		expect(ok('a.b,c-d, e_f')).toBe(true);
		expect(ok('<b>')).toBe(false);
		expect(ok('x'.repeat(2001))).toBe(false);
		expect(ok(['speed'])).toBe(false);
		expect(normalizeUserPrefs({ positionItems: '<b>' }).positionItems).toBe(
			'fixTime,address,speed,parkedSince,totalDistance'
		);
	});
	it('parses to ordered unique keys, empty falling back to the default', () => {
		expect(parsePositionItems(' speed, sat ,,speed')).toEqual(['speed', 'sat']);
		expect(parsePositionItems('')).toEqual(['fixTime', 'address', 'speed', 'parkedSince', 'totalDistance']);
		expect(parsePositionItems(null)).toEqual(['fixTime', 'address', 'speed', 'parkedSince', 'totalDistance']);
	});
});

describe('pulseWidgets pref', () => {
	const ok = USER_PREFS_GUARDS.pulseWidgets;
	it('accepts null or a short list of ids, bare or with a width', () => {
		expect(ok(null)).toBe(true);
		expect(ok([])).toBe(true);
		expect(ok(['records', 'km-per-day', 'a1'])).toBe(true);
		expect(ok(['records:full', 'km-per-day:col', 'a1'])).toBe(true);
		expect(ok(Array.from({ length: 50 }, (_, i) => `w-${String.fromCharCode(97 + (i % 26))}${i}`))).toBe(
			true
		);
	});
	it('rejects duplicate ids (a width does not make an id new), bad entries, too many and non-lists', () => {
		expect(ok(['a', 'a'])).toBe(false);
		expect(ok(['a', 'a:full'])).toBe(false);
		expect(ok(['Records'])).toBe(false);
		expect(ok(['1a'])).toBe(false);
		expect(ok(['a_b'])).toBe(false);
		expect(ok(['a:wide'])).toBe(false);
		expect(ok(['a:'])).toBe(false);
		expect(ok(['a:full:col'])).toBe(false);
		expect(ok(['a'.repeat(41)])).toBe(false);
		expect(ok([1])).toBe(false);
		expect(ok(Array.from({ length: 50 }, (_, i) => `w-${i}`))).toBe(true);
		expect(ok(Array.from({ length: 51 }, (_, i) => `w-${i}`))).toBe(false);
		expect(ok('records')).toBe(false);
		expect(ok(undefined)).toBe(false);
	});
	it('defaults to null and normalizeUserPrefs keeps old and new arrays, repairs bad ones', () => {
		expect(normalizeUserPrefs({}).pulseWidgets).toBeNull();
		expect(normalizeUserPrefs({ pulseWidgets: ['records', 'vehicle'] }).pulseWidgets).toEqual([
			'records',
			'vehicle'
		]);
		expect(normalizeUserPrefs({ pulseWidgets: ['records:full', 'vehicle:col'] }).pulseWidgets).toEqual([
			'records:full',
			'vehicle:col'
		]);
		expect(normalizeUserPrefs({ pulseWidgets: ['Bad id'] }).pulseWidgets).toBeNull();
		expect(normalizeUserPrefs({ pulseWidgets: ['a:wide'] }).pulseWidgets).toBeNull();
		expect(normalizeUserPrefs({ pulseWidgets: 'records' }).pulseWidgets).toBeNull();
	});
});

describe('theme pref', () => {
	it('accepts the three modes, rejects anything else', () => {
		const ok = USER_PREFS_GUARDS.theme;
		for (const v of ['dark', 'auto', 'bright']) expect(ok(v)).toBe(true);
		for (const v of ['light', 'skeleton', '', null, undefined, 1]) expect(ok(v)).toBe(false);
	});

	it('defaults to dark, also over an unknown stored value', () => {
		expect(normalizeUserPrefs({}).theme).toBe('dark');
		expect(normalizeUserPrefs({ theme: 'light' }).theme).toBe('dark');
		expect(normalizeUserPrefs({ theme: 'bright' }).theme).toBe('bright');
	});
});

describe('map look pref', () => {
	it('is one of three, like the app unless stored', () => {
		for (const v of ['app', 'bright', 'dark']) expect(USER_PREFS_GUARDS.mapLook(v)).toBe(true);
		expect(USER_PREFS_GUARDS.mapLook('auto')).toBe(false);
		expect(normalizeUserPrefs({}).mapLook).toBe('app');
		expect(normalizeUserPrefs({ mapLook: 'dark' }).mapLook).toBe('dark');
	});
});

describe('deviceLooks pref', () => {
	const good = { 'osm:4': { color: 7, atStart: false as const }, 'a1b2:1': { color: 0 } };

	it('keeps what it knows and lets the rest fall away, entry by entry', () => {
		expect(normalizeUserPrefs({ deviceLooks: good }).deviceLooks).toEqual(good);
		const stored = {
			'osm:4': { color: 8, icon: 'auto_awesome', atStart: false, size: 2 },
			'a1b2:1': { color: '1', atStart: true },
			junk: { color: 1 },
			'osm:05': { color: 1 },
			'osm:6': null,
			// an icon of the user's own is no preference: the category is the icon
			'osm:7': { icon: 'train' }
		};
		expect(normalizeUserPrefs({ deviceLooks: stored }).deviceLooks).toEqual({
			'osm:4': { atStart: false }
		});
		for (const bad of [null, 'x', [1]])
			expect(normalizeUserPrefs({ deviceLooks: bad }).deviceLooks).toEqual({});
	});

	it('a write is refused for anything the read would drop', () => {
		const ok = USER_PREFS_GUARDS.deviceLooks;
		expect(ok(good)).toBe(true);
		expect(ok({})).toBe(true);
		expect(ok({ 'osm:4': { color: 8 } })).toBe(false);
		expect(ok({ 'osm:4': { color: 1, size: 2 } })).toBe(false);
		expect(ok({ junk: { color: 1 } })).toBe(false);
		expect(ok(null)).toBe(false);
	});
});

describe('card rows of one device', () => {
	const prefs = normalizeUserPrefs({
		positionItems: 'speed,address',
		deviceLooks: { 'osm:4': { positionItems: 'odometer' } }
	});

	it('are its own list, else the common one', () => {
		expect(deviceCardKeys(prefs, 'osm:4')).toEqual(['odometer']);
		expect(deviceCardKeys(prefs, 'osm:5')).toEqual(['speed', 'address']);
		expect(deviceCardKeys(prefs, null)).toEqual(['speed', 'address']);
	});

	it('a bad list is dropped on read and refused on write, the rest of the entry kept', () => {
		for (const bad of ['', ' , ', 'a<b', 'x'.repeat(2001), 3, ['speed']]) {
			const looks = { 'osm:4': { color: 1, positionItems: bad } };
			expect(normalizeUserPrefs({ deviceLooks: looks }).deviceLooks).toEqual({
				'osm:4': { color: 1 }
			});
			expect(USER_PREFS_GUARDS.deviceLooks(looks)).toBe(false);
		}
		expect(USER_PREFS_GUARDS.deviceLooks({ 'osm:4': { positionItems: 'speed' } })).toBe(true);
	});
});
