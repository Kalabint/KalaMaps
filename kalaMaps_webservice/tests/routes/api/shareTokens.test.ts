import { describe, it, expect, vi, beforeEach } from 'vitest';

// The machine API's choice of connection: serverId from the body, else the sole
// enabled connection, else a 400 naming the field. The edges (DB, Traccar check)
// are stubbed; the handler itself runs.
vi.mock('$lib/server/security/shareToken', () => ({
	createShareToken: vi.fn().mockResolvedValue({ token: 'tok', expiresAt: null }),
	callerCanAccessDevice: vi.fn().mockResolvedValue(true),
	shareBase: () => 'https://maps.example.org'
}));
vi.mock('$lib/shared/relayDb', () => ({ enabledRelayServerIds: vi.fn() }));

import { POST } from '../../../src/routes/api/share-tokens/+server';
import { createShareToken, callerCanAccessDevice } from '$lib/server/security/shareToken';
import { enabledRelayServerIds } from '$lib/shared/relayDb';

const createMock = vi.mocked(createShareToken);
const canMock = vi.mocked(callerCanAccessDevice);
const enabledMock = vi.mocked(enabledRelayServerIds);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function event(body: Record<string, unknown>): any {
	return {
		url: new URL('https://maps.example.org/api/share-tokens'),
		request: {
			headers: new Headers({ authorization: 'Bearer caller' }),
			json: async () => body
		}
	};
}

const BASE = { deviceId: 7, viewFrom: '2026-01-01T00:00:00Z', ttlSeconds: 0 };

async function status(p: Promise<unknown>): Promise<number> {
	try {
		const r = (await p) as Response;
		return r.status;
	} catch (e) {
		return (e as { status: number }).status;
	}
}

describe('POST /api/share-tokens: which connection', () => {
	beforeEach(() => {
		createMock.mockClear();
		canMock.mockClear();
		canMock.mockResolvedValue(true);
	});

	it('without serverId and one enabled connection: that one, checked and stored', async () => {
		enabledMock.mockResolvedValue(['alpha']);
		const res = (await POST(event(BASE))) as Response;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			token: 'tok',
			url: 'https://maps.example.org/tripshare/tok',
			expiresAt: null
		});
		expect(canMock).toHaveBeenCalledWith('caller', 7, 'alpha');
		expect(createMock.mock.calls[0][0].serverId).toBe('alpha');
	});

	it('without serverId and several enabled connections: 400 naming the field', async () => {
		enabledMock.mockResolvedValue(['alpha', 'beta']);
		await expect(POST(event(BASE))).rejects.toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('serverId') }
		});
		expect(createMock).not.toHaveBeenCalled();
	});

	it('with serverId: the check goes to that server and the link stores it', async () => {
		enabledMock.mockResolvedValue(['alpha', 'beta']);
		expect(await status(POST(event({ ...BASE, serverId: 'beta' })))).toBe(200);
		expect(canMock).toHaveBeenCalledWith('caller', 7, 'beta');
		expect(createMock.mock.calls[0][0].serverId).toBe('beta');
	});

	it('refuses when that server does not know the caller or the device', async () => {
		canMock.mockResolvedValue(false);
		expect(await status(POST(event({ ...BASE, serverId: 'beta' })))).toBe(403);
		expect(createMock).not.toHaveBeenCalled();
	});

	it('refuses without any enabled connection', async () => {
		enabledMock.mockResolvedValue([]);
		expect(await status(POST(event(BASE)))).toBe(403);
	});

	it('refuses a serverId that is not a string', async () => {
		expect(await status(POST(event({ ...BASE, serverId: 3 })))).toBe(400);
	});
});

describe('POST /api/share-tokens: secret', () => {
	beforeEach(() => {
		createMock.mockClear();
		canMock.mockResolvedValue(true);
		enabledMock.mockResolvedValue(['alpha']);
	});

	it('passes a free-text secret through as typed', async () => {
		expect(await status(POST(event({ ...BASE, secret: ' a b\u00e4 ' })))).toBe(200);
		expect(createMock.mock.calls[0][0].secret).toBe(' a b\u00e4 ');
	});

	it('without a secret (or null) the link is open', async () => {
		await POST(event(BASE));
		await POST(event({ ...BASE, secret: null }));
		expect(createMock.mock.calls[0][0].secret).toBeNull();
		expect(createMock.mock.calls[1][0].secret).toBeNull();
	});

	it('refuses an empty or non-string secret', async () => {
		expect(await status(POST(event({ ...BASE, secret: '' })))).toBe(400);
		expect(await status(POST(event({ ...BASE, secret: 5 })))).toBe(400);
		expect(createMock).not.toHaveBeenCalled();
	});
});
