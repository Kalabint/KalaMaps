import { describe, expect, it } from 'vitest';
import { deviceGroups } from '$lib/utils/deviceGroups';

const devices = [
	{ name: 'Delta', serverId: 's2', serverName: 'Zulu', at: 1 },
	{ name: 'Bravo', serverId: 's1', serverName: 'Alpha', at: 1 },
	{ name: 'Alfa', serverId: 's1', serverName: 'Alpha', at: 2 },
	{ name: 'Echo', serverId: 'mike', serverName: '', at: 3 }
];
const listed = (groups: ReturnType<typeof deviceGroups>) =>
	groups.map((g) => [g.label, g.devices.map((d) => d.name)]);

describe('deviceGroups', () => {
	it('groups by server name, the id standing in, both levels by name', () => {
		expect(listed(deviceGroups(devices))).toEqual([
			['Alpha', ['Alfa', 'Bravo']],
			['mike', ['Echo']],
			['Zulu', ['Delta']]
		]);
	});

	it('orders the devices of a group as asked, the groups still by label', () => {
		const oldestFirst = deviceGroups(devices, (a, b) => a.at - b.at);
		expect(listed(oldestFirst)[0]).toEqual(['Alpha', ['Bravo', 'Alfa']]);
	});
});
