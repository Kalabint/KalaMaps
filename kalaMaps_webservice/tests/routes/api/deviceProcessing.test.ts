import { describe, it, expect, vi, beforeEach } from 'vitest';

// The h3 gate's permission rule is the whole point of this endpoint, so we mock
// the edges (DB, settings, audit) and exercise the handler itself. requireDeviceAccess
// is stubbed to a pass: it guards WHICH devices you may touch, which is a separate
// rule from WHO may move the gate — the one under test here.
vi.mock('$lib/server/security/permissions', () => ({
	requireDeviceAccess: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('$lib/server/devices', () => ({
	getProcessingFlags: vi.fn(),
	setProcessingFlag: vi.fn().mockResolvedValue(undefined)
}));
vi.mock('$lib/server/settings', () => ({
	getEffectiveSetting: vi.fn()
}));
vi.mock('$lib/server/security/audit', () => ({
	audit: vi.fn().mockResolvedValue(undefined)
}));

import { PUT } from '../../../src/routes/(protected)/api/devices/[id]/processing/+server';
import { getProcessingFlags, setProcessingFlag } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';

const flagsMock = vi.mocked(getProcessingFlags);
const setFlagMock = vi.mocked(setProcessingFlag);
const settingMock = vi.mocked(getEffectiveSetting);

/** Minimal RequestEvent: the handler reads locals.user, params.id and the JSON body. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function event(opts: { isAdmin: boolean; h3: boolean }): any {
	return {
		locals: { user: { id: 1, username: 'u', isAdmin: opts.isAdmin } },
		params: { id: '7' },
		url: new URL('http://localhost/api/devices/7/processing'),
		request: { json: async () => ({ serverId: 'srv', h3: opts.h3 }) }
	};
}

/** @param locked the admin lock — fuposta.opt_in_allowed is its inverse. */
function scenario(locked: boolean, currentlyOn: boolean) {
	settingMock.mockResolvedValue(!locked);
	flagsMock.mockResolvedValue({ h3: currentlyOn });
}

describe('device processing gate (h3)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	// The rule that motivated the lock: while it is closed, a user must not be able
	// to opt OUT either. An opt-out purges the device's h3 contribution, so letting
	// a non-admin through here would let them destroy data an admin locked down.
	it('blocks a user opting OUT while the gate is locked', async () => {
		scenario(true, true);
		await expect(PUT(event({ isAdmin: false, h3: false }))).rejects.toMatchObject({ status: 403 });
		expect(setFlagMock).not.toHaveBeenCalled();
	});

	it('blocks a user opting IN while the gate is locked', async () => {
		scenario(true, false);
		await expect(PUT(event({ isAdmin: false, h3: true }))).rejects.toMatchObject({ status: 403 });
		expect(setFlagMock).not.toHaveBeenCalled();
	});

	it('lets an admin move the gate in either direction while locked', async () => {
		scenario(true, false);
		await PUT(event({ isAdmin: true, h3: true }));
		expect(setFlagMock).toHaveBeenCalledWith('srv', 7, 'h3', true);

		vi.clearAllMocks();
		scenario(true, true);
		await PUT(event({ isAdmin: true, h3: false }));
		expect(setFlagMock).toHaveBeenCalledWith('srv', 7, 'h3', false);
	});

	it('lets a user opt in and out freely while the gate is unlocked', async () => {
		scenario(false, false);
		await PUT(event({ isAdmin: false, h3: true }));
		expect(setFlagMock).toHaveBeenCalledWith('srv', 7, 'h3', true);

		vi.clearAllMocks();
		scenario(false, true);
		await PUT(event({ isAdmin: false, h3: false }));
		expect(setFlagMock).toHaveBeenCalledWith('srv', 7, 'h3', false);
	});

	// A no-op PUT must not trip the lock — otherwise a locked-out user's page
	// re-submitting its current state would 403 on a change that isn't one.
	it('is a no-op when the requested state already holds, even while locked', async () => {
		scenario(true, true);
		await PUT(event({ isAdmin: false, h3: true }));
		expect(setFlagMock).not.toHaveBeenCalled();
	});
});
