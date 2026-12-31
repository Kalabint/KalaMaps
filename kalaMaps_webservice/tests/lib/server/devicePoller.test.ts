import { describe, it, expect, vi, beforeEach } from 'vitest';

// The poller's round: everything it calls is a stub, the order and the failures are the subject.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));
vi.mock('$lib/server/devices', () => ({ syncServerDevices: vi.fn() }));
vi.mock('$lib/server/users', () => ({ syncServerUsers: vi.fn(), userCount: vi.fn() }));
vi.mock('$lib/server/connections', () => ({ userIssuer: vi.fn() }));
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { syncServerDevices } from '$lib/server/devices';
import { syncServerUsers, userCount } from '$lib/server/users';
import { userIssuer } from '$lib/server/connections';
import { getEffectiveSetting } from '$lib/server/settings';
import { pollOnce, userSyncFailure } from '../../../src/lib/server/devicePoller';

const connection = (id: string) => ({
	server_id: id,
	api_url: `http://${id}/api`,
	service_token: 'tok',
	oidc_issuer: null
});
const added = {
	users: 0,
	created: 0,
	skippedUsername: 0,
	takenUsernames: [] as string[],
	grants: 0,
	grantErrors: 0
};

beforeEach(() => {
	vi.mocked(kmQuery)
		.mockReset()
		.mockResolvedValue({ rows: [connection('a'), connection('b')] } as never);
	vi.mocked(syncServerDevices).mockReset().mockResolvedValue({ total: 0, created: [] });
	vi.mocked(syncServerUsers).mockReset().mockResolvedValue(added);
	vi.mocked(userCount).mockReset().mockResolvedValue(1);
	vi.mocked(userIssuer).mockResolvedValue('http://a/api/oidc');
	vi.mocked(getEffectiveSetting).mockResolvedValue(false);
});

describe('pollOnce', () => {
	it('asks for the users of a connection after its devices, adding only', async () => {
		await pollOnce();
		const devices = vi.mocked(syncServerDevices).mock.invocationCallOrder;
		const users = vi.mocked(syncServerUsers).mock.invocationCallOrder;
		expect(devices[0]).toBeLessThan(users[0]);
		expect(users[0]).toBeLessThan(devices[1]);
		expect(syncServerUsers).toHaveBeenCalledWith(
			'a',
			'http://a/api',
			'tok',
			'http://a/api/oidc',
			false,
			{ addOnly: true }
		);
	});

	it('brings the users when the devices fail, and goes on when the users fail', async () => {
		vi.mocked(syncServerDevices).mockRejectedValueOnce(new Error('no devices'));
		vi.mocked(syncServerUsers).mockRejectedValueOnce(new Error('may not list users'));
		await pollOnce();
		expect(syncServerUsers).toHaveBeenCalledTimes(2);
		expect(syncServerDevices).toHaveBeenCalledTimes(2);
		expect(userSyncFailure('a')).toEqual({ users: null, reason: 'may not list users' });
		expect(userSyncFailure('b')).toBeNull();

		// the next good round takes the reason away
		await pollOnce();
		expect(userSyncFailure('a')).toBeNull();
	});

	it('says whose user name was taken, naming three at most', async () => {
		const takenUsernames = [1, 2, 3, 4, 5].map((n) => `traccar-${n}`);
		vi.mocked(syncServerUsers).mockResolvedValueOnce({ ...added, takenUsernames });
		vi.mocked(syncServerUsers).mockResolvedValueOnce({
			...added,
			takenUsernames: ['traccar-7']
		});
		await pollOnce();
		expect(userSyncFailure('a')).toEqual({
			users: 5,
			reason: 'the user names traccar-1, traccar-2, traccar-3 and 2 more are taken.'
		});
		expect(userSyncFailure('b')).toEqual({
			users: 1,
			reason: 'the user name traccar-7 is taken.'
		});
	});

	it('adds nobody while there is no account at all', async () => {
		vi.mocked(userCount).mockResolvedValue(0);
		await pollOnce();
		expect(syncServerDevices).toHaveBeenCalledTimes(2);
		expect(syncServerUsers).not.toHaveBeenCalled();
	});
});
