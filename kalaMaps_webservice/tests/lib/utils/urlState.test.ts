import { describe, it, expect } from 'vitest';
import {
	deviceHref, linkedFollow, linkedTrip, rowAt, tripHref } from '$lib/utils/urlState';
import { deviceRefKey } from '$lib/deviceRef';

const DEVICES = [
	{ serverId: 'a1b2', id: 30 },
	{ serverId: 'a1b2', id: 1 }
];
const TRIP = {
	serverId: 'a1b2',
	deviceId: 30,
	from: Date.parse('2026-11-14T07:12:03.250Z'),
	to: Date.parse('2026-11-14T08:27:41.000Z')
};
const at = (href: string) => new URL(href, 'http://km.test');

describe('tripHref and linkedTrip', () => {
	it('round-trips a trip through the URL: same device key, same two times', () => {
		const url = at(tripHref('/map', TRIP));
		expect(url.pathname).toBe('/map');
		expect(url.searchParams.get('device')).toBe(deviceRefKey(TRIP));
		const link = linkedTrip(url, DEVICES);
		expect(link?.device).toEqual({ serverId: 'a1b2', deviceId: 30 });
		expect(link?.window).toEqual({
			from: TRIP.from,
			to: TRIP.to,
			at: (TRIP.from + TRIP.to) / 2
		});
	});

	it('drops a device the viewer is not authorised for, window and all', () => {
		expect(linkedTrip(at(tripHref('/map', { ...TRIP, deviceId: 99 })), DEVICES)).toBeNull();
		expect(linkedTrip(at(tripHref('/map', { ...TRIP, serverId: 'ffff' })), DEVICES)).toBeNull();
	});

	it('keeps the device without a window when the window is missing or empty', () => {
		const device = { serverId: 'a1b2', deviceId: 1 };
		expect(linkedTrip(at('/trip-replay?device=a1b2:1'), DEVICES)).toEqual({
			device,
			window: null
		});
		expect(
			linkedTrip(at(tripHref('/trip-replay', { ...device, from: TRIP.to, to: TRIP.from })), DEVICES)
		).toEqual({ device, window: null });
		expect(linkedTrip(at('/map?device=a1b2:1&from=x&to=y'), DEVICES)).toEqual({
			device,
			window: null
		});
	});
});

describe('linkedFollow: the device a live page follows on arrival', () => {
	const devices = [...DEVICES, { serverId: 'c3d4', id: 1 }];

	it('follows the URL device of the live server, as its ref key', () => {
		expect(linkedFollow(at('/statistics/live-delta?device=a1b2:30'), devices, 'a1b2')).toBe('a1b2:30');
	});

	it('follows nobody for a device of another server without live data', () => {
		expect(linkedFollow(at('/statistics/live-delta?device=c3d4:1'), devices, 'a1b2')).toBeNull();
	});

	it('follows a device of another server once it has live data, keeping its own server', () => {
		const live = { 'c3d4:1': {} };
		expect(linkedFollow(at('/statistics/live-delta?device=c3d4:1'), devices, 'a1b2', live)).toBe(
			'c3d4:1'
		);
		expect(linkedFollow(at('/statistics/live-delta?device=a1b2:1'), devices, 'x', live)).toBeNull();
	});

	it('follows nobody without a device, or with one the viewer is not authorised for', () => {
		expect(linkedFollow(at('/statistics/live-delta'), devices, 'a1b2')).toBeNull();
		expect(linkedFollow(at('/statistics/live-delta?device=a1b2:99'), devices, 'a1b2')).toBeNull();
	});
});

describe('rowAt: the row holding a linked window midpoint', () => {
	const p = (n: number) => String(n).padStart(2, '0');
	const h = (hh: number, mm = 0) => Date.parse(`2026-11-14T${p(hh)}:${p(mm)}:00Z`);
	const rows = [
		{ startedAt: h(17, 40), endedAt: h(18, 9) },
		{ startedAt: h(8, 12), endedAt: h(9, 27) },
		{ startedAt: h(7, 0), endedAt: h(7, 50) }
	];
	const mid = (from: number, to: number) =>
		linkedTrip(at(tripHref('/statistics/drives', { serverId: 'a1b2', deviceId: 30, from, to })), DEVICES)!
			.window!.at;

	it('a window inside one drive returns that drive', () => {
		expect(rowAt(rows, mid(h(8, 20), h(9, 0)))).toBe(rows[1]);
	});

	it('a window spanning two drives returns the one holding its midpoint', () => {
		// 07:00..10:00, midpoint 08:30: inside the 08:12 drive, not the 07:00 one.
		expect(rowAt(rows, mid(h(7, 0), h(10, 0)))).toBe(rows[1]);
		// 07:10..08:20, midpoint 07:45: inside the 07:00 drive.
		expect(rowAt(rows, mid(h(7, 10), h(8, 20)))).toBe(rows[2]);
	});

	it('a window touching no drive returns none', () => {
		expect(rowAt(rows, mid(h(12, 0), h(13, 0)))).toBeUndefined();
		expect(rowAt([], mid(h(8, 20), h(9, 0)))).toBeUndefined();
	});
});

describe('deviceHref', () => {
	const drive = { serverId: 'srv', deviceId: 7, from: 0, to: 60_000 };

	it("leads to the device's selected drive", () => {
		expect(deviceHref('/trip-replay', 'srv:7', drive)).toBe(tripHref('/trip-replay', drive));
	});
	it('follows the device with no drive, or with the drive of another', () => {
		expect(deviceHref('/trip-replay', 'srv:7', null)).toBe('/trip-replay?device=srv%3A7');
		expect(deviceHref('/trip-replay', 'srv:8', drive)).toBe('/trip-replay?device=srv%3A8');
		expect(deviceHref('/trip-replay', 'other:7', drive)).toBe('/trip-replay?device=other%3A7');
	});
});
