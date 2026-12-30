import { describe, expect, it } from 'vitest';
import { startSelection, withLook } from '$lib/utils/deviceLooks';

const devices = [
	{ serverId: 'a', id: 1 },
	{ serverId: 'a', id: 2 },
	{ serverId: 'b', id: 1, disabled: true }
];
const ids = (refs: { serverId: string; deviceId: number }[]) =>
	refs.map((r) => `${r.serverId}:${r.deviceId}`);

describe('startSelection', () => {
	it('leaves out the switched-off and the unloaded', () => {
		expect(ids(startSelection(devices, {}, null))).toEqual(['a:1', 'a:2']);
		expect(ids(startSelection(devices, { 'a:1': { atStart: false } }, null))).toEqual(['a:2']);
	});

	it('an address that names a device wins over the switch', () => {
		const off = { 'a:1': { atStart: false as const }, 'a:2': { atStart: false as const } };
		expect(startSelection(devices, off, null)).toEqual([]);
		expect(ids(startSelection(devices, off, 'a:2'))).toEqual(['a:2']);
	});
});

describe('withLook', () => {
	it('drops a default and then the empty entry, and keeps the others', () => {
		const looks = { 'a:1': { color: 1, atStart: false as const }, 'a:2': { color: 2 } };
		const less = withLook(looks, 'a:1', { color: undefined });
		expect(less).toEqual({ 'a:1': { atStart: false }, 'a:2': { color: 2 } });
		expect(withLook(less, 'a:1', { atStart: undefined })).toEqual({ 'a:2': { color: 2 } });
	});
});
