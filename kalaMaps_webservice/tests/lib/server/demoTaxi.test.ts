import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// What the demo data's taxis send, and when. The database and the ingest are edges: a fake
// keeps the devices and the ids stored, as km_positions does. The day is invented.
const db = vi.hoisted(() => ({
	devices: {} as Record<string, { disabled: boolean; loading: boolean }>,
	stored: {} as Record<string, Set<number>>,
	calls: 0
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(async () => ({
		rows: Object.entries(db.devices).map(([uid, device]) => ({
			uid,
			...device,
			newest: db.stored[uid] ? String(Math.max(...db.stored[uid])) : null
		}))
	}))
}));
vi.mock('$lib/server/osmand', () => ({
	serverId: () => 'osmand',
	parseJson: (b: { device_id: string; location: { timestamp: number }[] }) => [
		b.device_id,
		b.location.map((l) => ({ ms: l.timestamp }))
	],
	ingest: vi.fn(async (uid: string, fixes: { ms: number }[]) => {
		db.calls++;
		for (const f of fixes) (db.stored[uid] ??= new Set()).add(f.ms);
		return 'ok';
	})
}));
// a loop: standing, a drive an hour in, standing again an hour later
vi.mock('node:fs', async (original) => {
	const { gzipSync } = await import('node:zlib');
	const csv = [
		's,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,throttle,load,coolant_c,volt',
		'0,4700000,800000,0,,400,0,0,,,,,12.5',
		'3600,100,0,36,90,400,0,1,900,,,,13.9',
		'3600,-100,0,0,,400,0,0,,,,,12.5'
	].join('\n');
	return {
		...(await original<typeof import('node:fs')>()),
		readFileSync: vi.fn(() => gzipSync(csv))
	};
});

import { due, parseLoop, sendDue, startDemoTaxi, stopDemoTaxi } from '$lib/server/demoTaxi';
import { ingest } from '$lib/server/osmand';
import { DEMO_LOOP_MS } from '$lib/shared/demo';

// the start of a round of the unshifted taxi: times below are seconds from it
const R = 45_000 * DEMO_LOOP_MS;
const L = DEMO_LOOP_MS / 1000;
const SHIFT = 11_315;
const at = (s: number) => R + s * 1000;
const times = (uid = 'demo:taxi1') =>
	[...(db.stored[uid] ?? [])].sort((a, b) => a - b).map((ms) => (ms - R) / 1000);
const on = { disabled: false, loading: false };

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	db.devices = { 'demo:taxi1': on };
	db.stored = {};
	db.calls = 0;
});
afterEach(() => {
	stopDemoTaxi();
	vi.useRealTimers();
});

describe('the loop of the taxis', () => {
	const loop = parseLoop(
		's,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,volt\n' +
			'0,4700000,800000,36,90,400,0,1,900,13.9\n' +
			'10.5,1,0,0,,,0,,,'
	);

	it('spells a row as the phone app does', () => {
		expect(loop.map((r) => r.t)).toEqual([0, 10_500]);
		expect(loop[0].location).toEqual({
			coords: { latitude: 47, longitude: 8, speed: 10, heading: 90, altitude: 400 },
			extras: { io36: 900, power: 13.9, ignition: true },
			is_moving: true
		});
	});

	it('is driven round after round, a shifted taxi that much later', () => {
		const got = (shift: number) =>
			due(loop, at(0), at(2 * L), shift).map((f) => (f.at - R) / 1000);
		expect(got(0)).toEqual([10.5, L, L + 10.5, 2 * L]);
		expect(got(SHIFT)).toEqual([SHIFT, SHIFT + 10.5, SHIFT + L, SHIFT + L + 10.5]);
	});
});

describe('what is sent', () => {
	it('is what has become due, a day back at most', async () => {
		await sendDue(at(5000));
		// a day back: two rounds and a bit; what lies before is left a gap
		expect(times()[0]).toBeGreaterThan(5000 - 86_400);
		expect(times()[0]).toBeLessThanOrEqual(5000 - 86_400 + L);
		expect(times().slice(-2)).toEqual([0, 3600]);
		await sendDue(at(7199));
		expect(db.calls).toBe(1);
		await sendDue(at(7200));
		expect(times().at(-1)).toBe(7200);
		expect(db.calls).toBe(2);
	});

	it('is nothing twice after a restart', async () => {
		await sendDue(at(100));
		const before = times().length;
		stopDemoTaxi();
		vi.resetModules();
		const again = await import('$lib/server/demoTaxi');
		await again.sendDue(at(100));
		expect(db.calls).toBe(1);
		await again.sendDue(at(3600));
		expect(db.calls).toBe(2);
		expect(times()).toHaveLength(before + 1);
	});

	it('goes to both taxis, and on while one is left', async () => {
		db.devices = { 'demo:taxi1': on, 'demo:taxi2': on };
		vi.setSystemTime(at(SHIFT + 3600));
		startDemoTaxi();
		await vi.advanceTimersByTimeAsync(0);
		expect(times('demo:taxi1').at(-1)).toBe(7200);
		expect(times('demo:taxi2').slice(-2)).toEqual([SHIFT, SHIFT + 3600]);
		delete db.devices['demo:taxi1'];
		await vi.advanceTimersByTimeAsync(5000);
		expect(vi.getTimerCount()).toBe(1);
		db.devices = {};
		await vi.advanceTimersByTimeAsync(5000);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('waits while the history is written, and while the device is off', async () => {
		for (const device of [
			{ disabled: false, loading: true },
			{ disabled: true, loading: false }
		]) {
			db.devices = { 'demo:taxi1': device };
			await sendDue(at(100));
		}
		expect(ingest).not.toHaveBeenCalled();
	});

	it('runs on a timer that ends where there is no taxi', async () => {
		vi.setSystemTime(at(100));
		startDemoTaxi();
		startDemoTaxi();
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(1);
		expect(db.calls).toBe(1);
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(db.calls).toBe(2);
		db.devices = {};
		await vi.advanceTimersByTimeAsync(5000);
		expect(vi.getTimerCount()).toBe(0);
		expect(db.calls).toBe(2);
	});

	it('leaves no timer behind where the demo data was never added', async () => {
		db.devices = {};
		startDemoTaxi();
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(0);
		expect(ingest).not.toHaveBeenCalled();
	});
});
