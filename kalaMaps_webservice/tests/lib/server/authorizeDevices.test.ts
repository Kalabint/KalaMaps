import { describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { authorizeDevices } from '$lib/server/security/permissions';

const GRANTS = [
	{ serverId: 'alpha', deviceId: 5 },
	{ serverId: 'beta', deviceId: 5 }
];

vi.mock('$lib/server/devices', () => ({
	getAllDeviceRefs: vi.fn(async () => GRANTS),
	getUserDeviceRefs: vi.fn(async () => GRANTS)
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

const ask = (query: string) =>
	authorizeDevices({
		locals: { user: { id: 1, isAdmin: false } },
		url: new URL(`http://km/x${query}`)
	} as unknown as RequestEvent);

describe('authorizeDevices', () => {
	it('gives the named server only', async () => {
		const res = await ask('?device_ids=beta:5,gamma:5');
		expect(res.allowedDevices).toEqual([{ serverId: 'beta', deviceId: 5 }]);
	});

	it('refuses ids without a server instead of spreading them over every server', async () => {
		expect((await ask('?device_ids=5')).authorized).toBe(false);
		expect((await ask('?device_ids=5,alpha:5')).allowedDevices).toEqual([GRANTS[0]]);
	});

	it('gives every grant without a selection', async () => {
		expect((await ask('')).allowedDevices).toEqual(GRANTS);
	});
});
