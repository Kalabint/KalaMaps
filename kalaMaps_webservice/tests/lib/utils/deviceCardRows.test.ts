import { describe, it, expect } from 'vitest';
import { parsePositionItems } from '$lib/userPrefs';
import {
	buildCardRows,
	mergeKnown,
	togglePositionItem,
	valueOrder,
	type CardRow,
	type CardSource
} from '$lib/utils/deviceCardRows';
import type { DeviceDetail } from '$lib/types';

const NOW = Date.parse('2026-12-11T12:05:00Z');
const base = { now: NOW, timeZone: 'UTC' };
const pos = {
	fixTime: '2026-12-11T12:03:00Z',
	speed: 0,
	address: 'Bern',
	valid: true,
	attributes: { totalDistance: 12345, sat: 9, io36: 7 }
};
const driving = { ...pos, speed: 20, fixTime: new Date(NOW - 5000).toISOString() };
const shown = (rows: CardRow[]) => rows.map((r) => [r.key, r.value]);
const build = (keys: string[], s: Partial<CardSource> = {}, held?: Map<string, CardRow>) =>
	buildCardRows(keys, { ...base, position: pos, ...s }, held);

describe('a row exactly when the position has the key', () => {
	it('takes fields and attributes, in the order of the keys', () => {
		expect(shown(build(['io36', 'address', 'valid']))).toEqual([
			['io36', '7'],
			['address', 'Bern'],
			['valid', 'Yes']
		]);
	});

	it('leaves out what is missing or empty, with no 0 and no dash', () => {
		const p = { address: null, altitude: undefined, attributes: {} } as never;
		const keys = ['address', 'altitude', 'batteryLevel', 'ignition', 'status', 'constructor'];
		const info = { battery: 40, ignition: true, status: 'online' } as DeviceDetail;
		// "Status" alone always has its word.
		expect(shown(build(keys, { position: p }))).toEqual([['status', 'Unknown']]);
		// The power readout the device sent before stands, as the device list shows it.
		expect(build(keys, { position: p, info }).map((r) => r.key)).toEqual([
			'batteryLevel',
			'ignition',
			'status'
		]);
	});

	it('keeps a shown row with its last value, its age counting on', () => {
		const held = new Map(build(['address', 'fixTime']).map((r) => [r.slot, r]));
		const rows = build(['address', 'fixTime'], { position: { attributes: {} }, now: NOW + 60_000 }, held);
		expect(shown(rows)).toEqual([
			['address', 'Bern'],
			['fixTime', '11.12.2026 12:03:00']
		]);
		expect(rows[1].age).toBe('3m ago');
	});

	it('says that there are no satellites, or shows the newest fix with them', () => {
		const at = (satAt?: number) =>
			build(['fixTime'], { position: { ...pos, attributes: { sat: 0 } }, satAt })[0];
		expect(at().value).toBe('No satellites');
		expect(at(NOW - 900_000).age).toBe('15m ago');
	});
});

describe('"Speed" and "Parked since" share one place', () => {
	const keys = parsePositionItems(null);
	const slot = (s: Partial<CardSource>) =>
		build(keys, s).filter((r) => r.key === 'speed' || r.key === 'parkedSince');
	const since = NOW - 7200_000;

	it('driving says the speed, even against an answered place', () => {
		expect(shown(slot({ position: driving, parked: since }))).toEqual([['speed', '37 km/h']]);
	});

	it('standing says since when; until then and for nothing known the speed', () => {
		expect(slot({ parked: since })[0]).toMatchObject({ key: 'parkedSince', age: '2h ago' });
		expect(shown(slot({}))).toEqual([['speed', '0 km/h']]);
		expect(shown(slot({ parked: null }))).toEqual([['speed', '0 km/h']]);
		// A tracker silent since it drove is not under way.
		const silent = { ...driving, fixTime: new Date(NOW - 3600_000).toISOString() };
		expect(slot({ position: silent, parked: since })[0].key).toBe('parkedSince');
	});

	it('is one line at the place of the first of the two, the same count in every state', () => {
		const all = (s: Partial<CardSource>) => build(keys, s).map((r) => r.slot);
		expect(all({ parked: since })).toEqual(['fixTime', 'address', 'speed', 'totalDistance']);
		expect(all({ position: driving })).toEqual(all({ parked: since }));
		expect(all({})).toEqual(all({ parked: since }));
		expect(build(['parkedSince', 'address', 'speed']).map((r) => r.slot)).toEqual([
			'speed',
			'address'
		]);
	});

	it('one of the two alone is itself, with no line when it has nothing to say', () => {
		expect(shown(build(['speed'], { parked: since }))).toEqual([['speed', '0 km/h']]);
		expect(build(['parkedSince'], { parked: null })).toEqual([]);
		expect(build(['parkedSince'], { position: driving, parked: since })).toEqual([]);
		expect(build(['parkedSince'], { parked: since })[0].key).toBe('parkedSince');
	});

	it('"Parked since" alone: a standing device has its line at once, only the value arrives', () => {
		const alone = (s: Partial<CardSource>) => build(['parkedSince'], s);
		for (const position of [pos, undefined]) {
			expect(shown(alone({ position }))).toEqual([['parkedSince', '']]);
			expect(alone({ position, parked: since })).toHaveLength(1);
		}
		expect(alone({ position: driving })).toEqual([]);
	});

	it('without a live position: "Parked since" alone, empty while the answer is out', () => {
		const off = (parked: number | null | undefined) =>
			shown(build(keys, { position: undefined, parked }));
		expect(off(undefined)).toEqual([['parkedSince', '']]);
		expect(off(since)).toHaveLength(1);
		expect(off(null)).toEqual([]);
	});
});

describe('what a device has sent', () => {
	it('keeps per key the newest value and the time of its fix', () => {
		const known = mergeKnown({ door: { value: true, at: NOW } }, [
			{ fixTime: new Date(NOW - 1000).toISOString(), attributes: { door: false, io9: 1 } },
			{ fixTime: new Date(NOW + 1000).toISOString(), speed: 3, attributes: { io9: 2 } }
		]);
		expect(known).toEqual({
			door: { value: true, at: NOW },
			io9: { value: 2, at: NOW + 1000 },
			speed: { value: 3, at: NOW + 1000 },
			fixTime: { value: new Date(NOW + 1000).toISOString(), at: NOW + 1000 }
		});
	});

	it('lists chosen first, then known names, raw keys by number, and what is not sent', () => {
		const sent = new Set(['io36', 'io9', 'speed', 'battery', 'address']);
		expect(valueOrder(['address', 'ignition'], sent, ['door', 'speed'])).toEqual([
			'address',
			'parkedSince',
			'status',
			'lastUpdate',
			'speed',
			'battery',
			'io9',
			'io36',
			'ignition',
			'door'
		]);
	});

	it('drops a key switched off and appends one switched on', () => {
		expect(togglePositionItem(['speed', 'address'], 'speed')).toEqual(['address']);
		expect(togglePositionItem(['address'], 'speed')).toEqual(['address', 'speed']);
	});
});

describe('the note', () => {
	it('is a row where there is one and it is chosen', () => {
		expect(shown(build(['note'], { note: 'Key in the office' }))).toEqual([
			['note', 'Key in the office']
		]);
		expect(build(['note'])).toEqual([]);
		expect(build(['note'], { note: null })).toEqual([]);
	});
});

describe('what is a value', () => {
	it('"Status" is the word alone, since when stands in "Last update"', () => {
		const info = { status: 'offline', lastUpdate: new Date(NOW - 1320_000).toISOString() };
		expect(shown(build(['status'], { info: info as DeviceDetail }))).toEqual([
			['status', 'Offline']
		]);
	});

	it('takes no mark of this app for a value of the device', () => {
		const position = { ...pos, stored: true, serverId: 'a', outdated: false, fixes: [] };
		const known = Object.keys(mergeKnown({}, [{ ...position, fixTime: new Date(NOW).toISOString() }]));
		for (const mark of ['stored', 'serverId', 'outdated', 'fixes']) expect(known).not.toContain(mark);
	});
});
