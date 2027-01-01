import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';

// The trail's state lives in the module: a fresh copy (and fresh stores) per test.
let dp: typeof import('$lib/utils/live/dataProcessing');
let stores: typeof import('$lib/stores/shared');

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetModules();
	stores = await import('$lib/stores/shared');
	dp = await import('$lib/utils/live/dataProcessing');
});

afterEach(() => {
	vi.useRealTimers();
});

/** Every device's fixes on the trail. */
const trail = () => Object.values(get(stores.liveTrails)).flat();

/** Fixes of one device, `s` seconds before the test's clock. */
function fixesOf(deviceId: number, now: number, ...s: number[]) {
	return fixesOn('srv', deviceId, now, ...s);
}
function fixesOn(serverId: string, deviceId: number, now: number, ...s: number[]) {
	return s.map((ago) => ({
		id: ago,
		serverId,
		deviceId,
		longitude: 8 + ago * 1e-4,
		latitude: 47,
		fixTime: new Date(now - ago * 1000).toISOString()
	}));
}

const times = (...fixes: { fixTime: string }[]) => fixes.map((p) => Date.parse(p.fixTime)).sort();
const trailTimes = () =>
	trail()
		.map((p) => p.t)
		.sort();

describe('seedTrail', () => {
	it('appends only the fixes of a batch not already on the trail, per device', () => {
		const now = Date.now();
		const [a1, a2, a3, a4] = fixesOf(1, now, 40, 30, 20, 10);
		// Device 2 shares a fix time with device 1: a different fix.
		const [b] = fixesOf(2, now, 30);
		dp.seedTrail([a1, a2, a3]);
		expect(trail()).toHaveLength(3);
		dp.seedTrail([a2, a3, a4, b]);
		expect(trail()).toHaveLength(5);
		expect(trailTimes()).toEqual(times(a1, a2, b, a3, a4));
	});

	it('the socket does not re-append a batch fix, nor a batch the socket fix', () => {
		const now = Date.now();
		const [a1, a2, a3] = fixesOf(1, now, 30, 20, 10);
		dp.seedTrail([a1, a2]);
		stores.LiveData.update((d) => ({ ...d, positions: { 'srv:1': a2 } }));
		dp.processData();
		expect(trail()).toHaveLength(2);
		stores.LiveData.update((d) => ({ ...d, positions: { 'srv:1': a3 } }));
		dp.processData();
		expect(trail()).toHaveLength(3);
		dp.seedTrail([a2, a3]);
		expect(trail()).toHaveLength(3);
	});

	it('a batch ending on an older fix does not make the socket re-append its newest', () => {
		const now = Date.now();
		const [old, a1, a2] = fixesOf(1, now, 60, 20, 10);
		stores.LiveData.update((d) => ({ ...d, positions: { 'srv:1': a2 } }));
		dp.seedTrail([a1, a2]);
		dp.processData();
		expect(trail()).toHaveLength(2);
		// A backfill whose last fix for the device is older than the socket's.
		dp.seedTrail([old]);
		dp.processData();
		dp.processData();
		expect(trail()).toHaveLength(3);
	});
});

describe('the trails by device', () => {
	it('a late fix goes to its place by time', () => {
		const now = Date.now();
		const [a, b, c, d] = fixesOf(1, now, 40, 30, 20, 10);
		stores.LiveData.update((data) => ({ ...data, positions: { 'srv:1': d } }));
		dp.processData();
		dp.seedTrail([c, a, b]);
		expect(get(stores.liveTrails)['srv:1'].map((f) => f.t)).toEqual(
			[a, b, c, d].map((p) => Date.parse(p.fixTime))
		);
	});

	it('only a device whose fixes changed gets a new array', () => {
		const now = Date.now();
		const [a1, a2] = fixesOf(1, now, 20, 10);
		const [b] = fixesOf(2, now, 20);
		dp.seedTrail([a1, b]);
		const held = get(stores.liveTrails);
		dp.seedTrail([a2, b]);
		expect(get(stores.liveTrails)['srv:1']).not.toBe(held['srv:1']);
		expect(get(stores.liveTrails)['srv:2']).toBe(held['srv:2']);
	});

	it('keeps a fix dated in the future and leaves a missing speed missing', () => {
		const now = Date.now();
		const [ahead] = fixesOf(1, now, -3600);
		dp.seedTrail([ahead]);
		expect(trail()).toEqual([
			{ lon: ahead.longitude, lat: ahead.latitude, kmh: NaN, t: now + 3600_000 }
		]);
	});

	it('cuts the old end only once a sixth of the age limit has passed', () => {
		const now = Date.now();
		const [old, a, b, c] = fixesOf(1, now, 59 * 60, 30, 20, 10);
		const socket = (f: typeof old) => {
			stores.LiveData.update((d) => ({ ...d, positions: { 'srv:1': f } }));
			dp.processData();
		};
		socket(old);
		socket(a);
		vi.advanceTimersByTime(9 * 60_000);
		socket(b);
		expect(trailTimes()).toEqual(times(old, a, b));
		vi.advanceTimersByTime(60_000);
		socket(c);
		expect(trailTimes()).toEqual(times(a, b, c));
	});
});

describe('the same device id on two servers', () => {
	it('keeps trail dedupe apart: a fix time on one server does not hide the other\'s', () => {
		const now = Date.now();
		const [a] = fixesOn('srv', 1, now, 30);
		const [b] = fixesOn('osm', 1, now, 30);
		dp.seedTrail([a]);
		dp.seedTrail([b]);
		expect(trail()).toHaveLength(2);
		dp.seedTrail([a, b]);
		expect(trail()).toHaveLength(2);
	});

	it('makes one marker per ref, named from its own deviceData row, none without a row', () => {
		const now = Date.now();
		const [a] = fixesOn('srv', 1, now, 5);
		const [b] = fixesOn('osm', 1, now, 5);
		stores.LiveData.set({
			devices: {},
			positions: { 'srv:1': a, 'osm:1': b },
			events: []
		} as never);
		stores.deviceData.set({ 'srv:1': { id: 1, name: 'Traccar one' }, 'osm:1': { id: 1, name: 'Phone one' } });
		dp.processData();
		const icons = get(stores.iconLayer_data);
		expect(icons.map((i) => [i.serverId, i.deviceId, i.name]).sort()).toEqual([
			['osm', 1, 'Phone one'],
			['srv', 1, 'Traccar one']
		]);
		stores.deviceData.set({ 'osm:1': { id: 1, name: 'Phone one' } });
		dp.processData();
		expect(get(stores.iconLayer_data).map((i) => i.serverId)).toEqual(['osm']);
	});
});

describe('trail length against the number of moving devices', () => {
	/** One fix each of `n` devices (ids from 100), `ago` seconds old, at `speed` knots. */
	const fleet = (n: number, ago: number, speed = 20) =>
		Array.from({ length: n }, (_, i) => ({
			...fixesOf(100 + i, Date.now(), ago)[0],
			speed
		}));
	/** A standing device's fix, `ago` seconds old: a point to look for, not one that counts. */
	const probe = (ago: number) => ({ ...fixesOf(1, Date.now(), ago)[0], speed: 0 });
	const has = (p: { fixTime: string }) => trailTimes().includes(Date.parse(p.fixTime));
	/** What the socket delivers. */
	function live(...fixes: ReturnType<typeof probe>[]) {
		stores.LiveData.update((d) => ({
			...d,
			positions: Object.fromEntries(fixes.map((p) => [`${p.serverId}:${p.deviceId}`, p]))
		}));
		dp.processData();
	}

	it('five moving devices keep a 50 minute old point', () => {
		const old = probe(50 * 60);
		dp.seedTrail([old, ...fleet(5, 10)]);
		expect(has(old)).toBe(true);
		expect(trail()).toHaveLength(6);
	});

	it('25 drop a 3 minute old point and keep a 2 minute old one', () => {
		const [three, two] = [probe(180), probe(120)];
		dp.seedTrail([three, two, ...fleet(25, 10)]);
		expect(has(three)).toBe(false);
		expect(has(two)).toBe(true);
	});

	it('standing devices and fixes under 5 km/h do not count', () => {
		const old = probe(50 * 60);
		// 2.6 knots is 4.8 km/h.
		dp.seedTrail([old, ...fleet(5, 10), ...fleet(30, 11, 2.6).slice(5)]);
		expect(has(old)).toBe(true);
	});

	it('2.8 knots counts', () => {
		const old = probe(50 * 60);
		dp.seedTrail([old, ...fleet(25, 10, 2.8)]);
		expect(has(old)).toBe(false);
	});

	it('driving fixes more than 2 minutes old do not count', () => {
		const old = probe(50 * 60);
		dp.seedTrail([old, ...fleet(25, 121)]);
		expect(has(old)).toBe(true);
	});

	it('a rising count cuts the points already on the trail at the next prune', () => {
		const old = probe(10 * 60);
		live(old);
		expect(has(old)).toBe(true);
		vi.advanceTimersByTime(31_000);
		live(...fleet(25, 0));
		expect(has(old)).toBe(false);
	});

	it('the length grows again 2 minutes after the devices stop', () => {
		live(...fleet(25, 0));
		vi.advanceTimersByTime(60_000);
		const early = probe(180);
		live(early);
		expect(has(early)).toBe(false);
		vi.advanceTimersByTime(61_000);
		const late = probe(181);
		live(late);
		expect(has(late)).toBe(true);
		vi.advanceTimersByTime(10 * 60_000);
		live(probe(0));
		expect(has(late)).toBe(true);
	});

	it('a backfill batch is cut at once and brings no duplicates', () => {
		const [old, recent] = [probe(50 * 60), probe(100)];
		dp.seedTrail([old, recent]);
		expect(trail()).toHaveLength(2);
		// Inside the prune interval: only the batch can bring the cut forward.
		vi.advanceTimersByTime(5000);
		const gone = probe(30 * 60);
		const batch = [old, gone, recent, ...fleet(25, 10)];
		dp.seedTrail(batch);
		expect(trail()).toHaveLength(26);
		expect(has(old)).toBe(false);
		expect(has(recent)).toBe(true);
		vi.advanceTimersByTime(31_000);
		dp.seedTrail(batch);
		expect(trail()).toHaveLength(26);
	});
});
