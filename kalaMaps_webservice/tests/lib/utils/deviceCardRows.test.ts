import { parsePositionItems } from '$lib/userPrefs';
import { describe, it, expect } from 'vitest';
import {
	buildCardRows,
	compass,
	KNOWN_POSITION_ITEMS,
	positionItemList,
	togglePositionItem,
	type CardSource
} from '$lib/utils/deviceCardRows';
import type { DeviceDetail } from '$lib/types';

const NOW = Date.parse('2026-12-11T12:05:00Z');
const base = { now: NOW, timeZone: 'UTC' };
const pos = {
	fixTime: '2026-12-11T12:03:00Z',
	speed: 4,
	course: 92,
	altitude: 548.4,
	accuracy: 12.2,
	address: 'Bern',
	attributes: {
		totalDistance: 12345,
		odometer: 99000,
		batteryLevel: 87,
		power: 12.64,
		battery: 4.02,
		ignition: false,
		motion: true,
		sat: 9,
		custom: 'x'
	}
};
const shown = (rows: ReturnType<typeof buildCardRows>) =>
	Object.fromEntries(rows.map((r) => [r.key, r.age ? `${r.value} | ${r.age}` : r.value]));
const map = (keys: string[], p: CardSource['position'] = pos, info: DeviceDetail | null = null) =>
	shown(buildCardRows(keys, { ...base, position: p, info }));

describe('buildCardRows', () => {
	it('formats the known keys in metric', () => {
		const r = map(KNOWN_POSITION_ITEMS.map((k) => k.key));
		expect(r.fixTime).toBe('11.12.2026 12:03:00 | 2m ago');
		expect(r.address).toBe('Bern');
		expect(r.speed).toBe('7.4 km/h');
		expect(r.totalDistance).toBe('12.3 km');
		expect(r.odometer).toBe('99.0 km');
		expect(r.course).toBe('92° E');
		expect(r.altitude).toBe('548 m');
		expect(r.accuracy).toBe('12 m');
		expect(r.batteryLevel).toBe('87 %');
		expect(r.power).toBe('12.6 V');
		expect(r.battery).toBe('4.0 V');
		expect(KNOWN_POSITION_ITEMS.find((k) => k.key === 'battery')?.label).toBe('Tracker battery');
		expect(r.ignition).toBe('Off');
		expect(r.motion).toBe('Yes');
		expect(r.sat).toBe('9');
		expect(r.status).toBe('–');
	});

	it('keeps the order of the keys and rounds a fast speed to whole km/h', () => {
		const rows = buildCardRows(['speed', 'address'], {
			...base,
			position: { ...pos, speed: 30 }
		});
		expect(rows.map((r) => r.key)).toEqual(['speed', 'address']);
		expect(rows[0].value).toBe('56 km/h');
	});

	it('leaves out a key the position does not carry, and never shows 0 for it', () => {
		const rows = buildCardRows(['speed', 'altitude', 'totalDistance', 'sat'], {
			...base,
			position: { attributes: {} }
		});
		expect(rows).toEqual([]);
		expect(map(['speed'], { ...pos, speed: 0 }).speed).toBe('0.0 km/h');
	});

	it('takes status, last update, charge and supply from the device detail', () => {
		const info = {
			deviceId: 1,
			status: 'offline',
			lastUpdate: '2026-12-11T11:05:00Z',
			battery: 40,
			supplyVolts: 13.8,
			ignition: true
		} as DeviceDetail;
		const r = map(['status', 'lastUpdate', 'batteryLevel', 'power', 'ignition'], { attributes: {} }, info);
		expect(r.status).toBe('1 hour ago');
		expect(r.lastUpdate).toBe('11.12.2026 11:05:00 | 1h ago');
		expect(r.batteryLevel).toBe('40 %');
		expect(r.power).toBe('13.8 V');
		expect(r.ignition).toBe('On');
	});

	it('shows an unknown key by its raw name and value, from field or attribute', () => {
		const rows = buildCardRows(['custom', 'valid', 'nope'], {
			...base,
			position: { ...pos, valid: true }
		});
		expect(rows).toEqual([
			{ key: 'custom', label: 'custom', value: 'x' },
			{ key: 'valid', label: 'valid', value: 'true' }
		]);
	});

	it('does not read inherited object keys as known items', () => {
		expect(buildCardRows(['constructor', 'toString'], { ...base, position: pos })).toEqual([]);
	});
});

describe('fixTime without satellites', () => {
	const at = (sat: number | undefined, satAt?: number) =>
		shown(
			buildCardRows(['fixTime'], {
				...base,
				position: { ...pos, attributes: sat === undefined ? {} : { sat } },
				satAt
			})
		).fixTime;

	it('shows the newest fix with satellites, or says that there are none', () => {
		expect(at(0, NOW - 900_000)).toBe('11.12.2026 11:50:00 | 15m ago');
		expect(at(0)).toBe('No satellites');
	});

	it('keeps the fix time of a tracker with satellites or without the count', () => {
		expect(at(9, NOW - 900_000)).toBe('11.12.2026 12:03:00 | 2m ago');
		expect(at(undefined, NOW - 900_000)).toBe('11.12.2026 12:03:00 | 2m ago');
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

describe('parkedSince', () => {
	it('shows the arrival as the other times, after the speed by default', () => {
		const keys = parsePositionItems(null);
		expect(keys.indexOf('parkedSince')).toBe(keys.indexOf('speed') + 1);
		const [row] = buildCardRows(['parkedSince'], { ...base, parked: NOW - 7200_000 });
		expect(row.label).toBe('Parked since');
		expect(row.age).toBe('2h ago');
	});

	const value = (parked: CardSource['parked'], p: CardSource['position'] = { attributes: {} }) =>
		buildCardRows(['parkedSince'], { ...base, position: p, parked })[0].value;
	const driving = { attributes: {}, speed: 20, fixTime: new Date(NOW - 5000).toISOString() };

	it('is empty while the answer is out, then driving or unknown', () => {
		expect(value(undefined)).toBe('');
		expect(value('driving')).toBe('driving');
		expect(value(null)).toBe('–');
	});

	it('says driving from a fresh fix at speed, not from one that fell silent', () => {
		expect(value(undefined, driving)).toBe('driving');
		expect(value(null, driving)).toBe('driving');
		const silent = { ...driving, fixTime: new Date(NOW - 3600_000).toISOString() };
		expect(value(null, silent)).toBe('–');
		// The answered place wins: a phone lying still drifts and reports speeds.
		expect(value(NOW - 7200_000, driving)).toContain('2026');
	});

	it('has the same rows in the same order before, with and without the answer', () => {
		const keys = parsePositionItems(null);
		const rows = (parked: CardSource['parked']) =>
			buildCardRows(keys, { ...base, position: pos, parked }).map((r) => r.key);
		expect(rows(NOW - 7200_000)).toEqual(keys);
		expect(rows(undefined)).toEqual(keys);
		expect(rows(null)).toEqual(keys);
		expect(rows('driving')).toEqual(keys);
	});

	it('keeps a row already shown when a fix comes without the reading', () => {
		const rows = buildCardRows(
			['speed', 'altitude', 'address'],
			{ ...base, position: { attributes: {} } },
			new Set(['speed'])
		);
		expect(rows.map((r) => [r.key, r.value])).toEqual([
			['speed', '–'],
			['address', '–']
		]);
	});
});

describe('the choice of rows', () => {
	it('lists the known keys, then each chosen one without a name once', () => {
		const list = positionItemList(['custom', 'speed', 'custom']);
		expect(list).toHaveLength(KNOWN_POSITION_ITEMS.length + 1);
		expect(list.at(-1)).toEqual({ key: 'custom', label: 'custom', known: false });
	});

	it('drops a key switched off and appends one switched on', () => {
		expect(togglePositionItem(['speed', 'address'], 'speed')).toEqual(['address']);
		expect(togglePositionItem(['address'], 'speed')).toEqual(['address', 'speed']);
	});
});
