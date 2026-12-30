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
// a day from 03:00 of the local clock: standing, then a drive at 15:00, back to standing
vi.mock('node:fs', async (original) => {
	const { gzipSync } = await import('node:zlib');
	const csv = [
		's,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,throttle,load,coolant_c,volt',
		'10800,4700000,800000,0,,400,0,0,,,,,12.5',
		'43200,100,0,36,90,400,0,1,900,,,,13.9',
		'43200,-100,0,0,,400,0,0,,,,,12.5'
	].join('\n');
	return {
		...(await original<typeof import('node:fs')>()),
		readFileSync: vi.fn(() => gzipSync(csv))
	};
});

import { due, parseDay, sendDue, startDemoTaxi, stopDemoTaxi } from '$lib/server/demoTaxi';
import { ingest } from '$lib/server/osmand';

const at = (iso: string) => Date.parse(iso);
const times = (uid = 'demo:taxi1') =>
	[...(db.stored[uid] ?? [])].sort((a, b) => a - b).map((ms) => new Date(ms).toISOString());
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

describe('the day of the taxis', () => {
	const day = parseDay(
		's,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,volt\n' +
			'10800,4700000,800000,36,90,400,0,1,900,13.9\n' +
			'0,1,0,0,,,0,,,\n' +
			'86400,-1,0,0,,,0,0,,'
	);

	it('spells a row as the phone app does, two of one time with an id each', () => {
		// the last row is a day after the first: the next day's first
		expect(day.map((r) => r.t)).toEqual([10_800_000, 10_800_991]);
		expect(day[0].location).toEqual({
			coords: { latitude: 47, longitude: 8, speed: 10, heading: 90, altitude: 400 },
			extras: { io36: 900, power: 13.9, ignition: true },
			is_moving: true
		});
	});

	it('is laid on the local clock of each day, over the changes of summer time', () => {
		const starts = due(day, at('2026-10-24T00:00Z'), at('2026-10-26T12:00Z'))
			.filter((f) => f.row === day[0])
			.map((f) => new Date(f.at).toISOString());
		// 03:00 in Zurich
		expect(starts).toEqual([
			'2026-10-24T01:00:00.000Z',
			'2026-10-25T02:00:00.000Z',
			'2026-10-26T02:00:00.000Z'
		]);
	});

	it('comes later by a shift, past midnight into the next day', () => {
		const got = due(day, at('2026-12-30T00:00Z'), at('2026-12-30T12:00Z'), 23 * 60)
			.filter((f) => f.row === day[0])
			.map((f) => new Date(f.at).toISOString());
		// 03:00 of the day before, 23 hours on: 02:00 in Zurich
		expect(got).toEqual(['2026-12-30T01:00:00.000Z']);
	});
});

describe('what is sent', () => {
	it('is what has become due, a day back at most', async () => {
		await sendDue(at('2026-12-30T12:00Z'));
		// 04:00, 16:00 and 04:00 in Zurich; the two days before are left a gap
		expect(times()).toEqual(['2026-12-29T14:00:00.000Z', '2026-12-30T02:00:00.000Z']);
		await sendDue(at('2026-12-30T13:59:59Z'));
		expect(db.calls).toBe(1);
		await sendDue(at('2026-12-30T14:00:00Z'));
		expect(times().at(-1)).toBe('2026-12-30T14:00:00.000Z');
		expect(db.calls).toBe(2);
	});

	it('is nothing twice after a restart', async () => {
		await sendDue(at('2026-12-30T12:00Z'));
		stopDemoTaxi();
		vi.resetModules();
		const again = await import('$lib/server/demoTaxi');
		await again.sendDue(at('2026-12-30T12:00Z'));
		expect(db.calls).toBe(1);
		await again.sendDue(at('2026-12-30T15:00Z'));
		expect(db.calls).toBe(2);
		expect(times()).toHaveLength(3);
	});

	it('goes to both taxis, the second 200 minutes later, and on while one is left', async () => {
		db.devices = { 'demo:taxi1': on, 'demo:taxi2': on };
		vi.setSystemTime(at('2026-12-30T18:00Z'));
		startDemoTaxi();
		await vi.advanceTimersByTimeAsync(0);
		expect(times('demo:taxi1')).toEqual(['2026-12-30T02:00:00.000Z', '2026-12-30T14:00:00.000Z']);
		expect(times('demo:taxi2')).toEqual(['2026-12-30T05:20:00.000Z', '2026-12-30T17:20:00.000Z']);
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
			await sendDue(at('2026-12-30T12:00Z'));
		}
		expect(ingest).not.toHaveBeenCalled();
	});

	it('runs on a timer that ends where there is no taxi', async () => {
		vi.setSystemTime(at('2026-12-30T12:00Z'));
		startDemoTaxi();
		startDemoTaxi();
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(1);
		expect(db.calls).toBe(1);
		await vi.advanceTimersByTimeAsync(2 * 3_600_000);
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
