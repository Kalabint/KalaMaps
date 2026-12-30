import { describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const publishListChange = vi.fn();
vi.mock('$lib/shared/pushBus', () => ({ publishListChange: () => publishListChange() }));
vi.mock('$lib/server/devices', () => ({
	listDevices: async () => [
		{ serverId: 'a', id: 1, name: 'One', disabled: false, lastFixtime: null },
		{ serverId: 'a', id: 2, name: 'Two', disabled: false, lastFixtime: null }
	]
}));
vi.mock('$lib/server/userPrefs', () => ({ setUserPrefs: async () => ({}) }));

import { GET } from '../../../src/routes/(protected)/api/devices/+server';
import { PUT } from '../../../src/routes/(protected)/api/user/prefs/+server';
import { normalizeUserPrefs } from '$lib/userPrefs';

const user = {
	id: 1,
	isAdmin: true,
	prefs: normalizeUserPrefs({ deviceLooks: { 'a:2': { hidden: true } } })
};
const list = async (apiKey?: object) =>
	(await GET({ locals: { user, apiKey } } as unknown as RequestEvent)).json();

describe('a hidden device', () => {
	it('is marked on the list of a session, never on a key’s', async () => {
		expect((await list()).map((d: { hidden?: true }) => d.hidden)).toEqual([undefined, true]);
		expect((await list({ id: 4 })).some((d: object) => 'hidden' in d)).toBe(false);
	});

	it('hiding or showing one tells the other open pages; another look does not', async () => {
		const put = (deviceLooks: object) =>
			PUT({
				locals: { user },
				request: new Request('http://x', { method: 'PUT', body: JSON.stringify({ deviceLooks }) })
			} as unknown as RequestEvent);
		await put({ 'a:2': { hidden: true, color: 1 } });
		expect(publishListChange).not.toHaveBeenCalled();
		await put({});
		expect(publishListChange).toHaveBeenCalledTimes(1);
	});
});
