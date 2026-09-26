import { describe, it, expect } from 'vitest';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
import { groupByDeviceKey } from '$lib/utils/pulseWindow';

/**
 * The (serverId, deviceId) composite, and the join that once ignored it.
 *
 * A device_id is unique only WITHIN a Traccar server, so `osm:1` and
 * `cf008b929030:1` are two different devices that share the number 1. The pulse
 * API's first version matched per-device result rows back to devices on
 * `deviceId` alone, and every id-1 device therefore showed every server's id-1
 * activity: a device with zero rows displayed 195.5 km over 6 days for a dataset with
 * ZERO rows, which was really the Traccar phone's kilometres.
 *
 * These assertions pin the rule the join must follow. They are cheap and they
 * are about the identity, not the arithmetic, so nothing about a future refactor
 * of the query should be able to quietly break them.
 */

describe('deviceRefKey', () => {
	it('distinguishes the same device id on two servers', () => {
		const a = deviceRefKey({ serverId: 'osm', deviceId: 1 });
		const b = deviceRefKey({ serverId: 'cf008b929030', deviceId: 1 });
		expect(a).not.toBe(b);
		expect(a).toBe('osm:1');
		expect(b).toBe('cf008b929030:1');
	});

	it('round-trips through parseDeviceRefKey', () => {
		const ref = { serverId: 'cf008b929030', deviceId: 41 };
		expect(parseDeviceRefKey(deviceRefKey(ref))).toEqual(ref);
	});

	it('rejects a bare id, which cannot name a server', () => {
		expect(parseDeviceRefKey('1')).toBeNull();
	});
});

describe('pulse per-device join', () => {
	it('gives each device only the rows its own server produced', () => {
		const rows = [
			{ serverId: 'cf008b929030', deviceId: 1, km: 148 },
			{ serverId: 'osm', deviceId: 1, km: 0 }
		];
		const byKey = groupByDeviceKey(rows);
		expect(byKey.get('osm:1')?.map((r) => r.km)).toEqual([0]);
		expect(byKey.get('cf008b929030:1')?.map((r) => r.km)).toEqual([148]);
	});

	it('does not merge two devices that share an id', () => {
		// The regression: filtering on deviceId alone returns BOTH rows for
		// either device, so a device with no activity of its own inherits
		// another server's.
		const rows = [
			{ serverId: 'cf008b929030', deviceId: 1, km: 148 },
			{ serverId: 'osm', deviceId: 1, km: 195 }
		];
		const naive = rows.filter((r) => r.deviceId === 1);
		expect(naive).toHaveLength(2); // the wrong answer, shown explicitly

		const correct = groupByDeviceKey(rows).get('osm:1') ?? [];
		expect(correct).toHaveLength(1);
		expect(correct[0].km).toBe(195);
	});

	it('returns an empty list for a device with no rows, never another device rows', () => {
		const byKey = groupByDeviceKey([{ serverId: 'osm', deviceId: 2, km: 5 }]);
		expect(byKey.get('osm:1') ?? []).toEqual([]);
	});
});
