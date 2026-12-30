import { describe, expect, it } from 'vitest';
import { startDevice } from '$lib/utils/deviceGroups';

const device = (key: string, lastFixMs: number | null) => ({
	key,
	name: `name ${key}`,
	serverId: 's',
	lastFixMs
});
const devices = [
	device('old', 1_000),
	device('never', null),
	device('other', 9_000),
	device('new', 5_000)
];

describe('startDevice', () => {
	it('takes the linked device, else the main one, else the newest', () => {
		expect(startDevice(devices, 'old', 'new')).toBe('old');
		expect(startDevice(devices, 'gone', 'never')).toBe('never');
		expect(startDevice(devices, null, 'gone')).toBe('other');
		expect(startDevice([], 'old', 'new')).toBeNull();
	});
});
