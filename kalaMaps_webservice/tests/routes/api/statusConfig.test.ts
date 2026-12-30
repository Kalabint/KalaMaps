import { describe, it, expect, vi } from 'vitest';

// The env panel must not show the seed admin's account name or password row, and
// GET /api/status/config (no UI caller; the System page renders envStatus() server-side)
// is admin-only so POSTGRES_USER/HOST and TRACCAR_URL are not served to other users.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn()
}));

import { envStatus } from '../../../src/lib/server/status';
import { GET } from '../../../src/routes/(protected)/api/status/[kind]/+server';

/* eslint-disable @typescript-eslint/no-explicit-any */
function event(user: { id: number; isAdmin: boolean }): any {
	return { locals: { user }, params: { kind: 'config' }, url: new URL('http://localhost/x') };
}

describe('envStatus', () => {
	it('does not list the seed admin credentials', () => {
		const keys = envStatus().map((e) => e.key);
		expect(keys).not.toContain('KM_ADMIN_USERNAME');
		expect(keys).not.toContain('KM_ADMIN_PASSWORD');
		expect(keys).toContain('KM_REGISTRATION');
	});
});

describe('GET /api/status/config', () => {
	it('refuses a non-admin with 403', async () => {
		await expect(GET(event({ id: 2, isAdmin: false }))).rejects.toMatchObject({ status: 403 });
	});

	it('serves an admin the env list', async () => {
		const res = await GET(event({ id: 1, isAdmin: true }));
		const body = await res.json();
		expect(body.env.map((e: { key: string }) => e.key)).toContain('POSTGRES_USER');
	});
});
