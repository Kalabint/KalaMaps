import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A forecast request whose browser has gone must drop its call to the statistics service.
// Only the socket tells: event.request.signal does not fire for a GET (clientGone).
const m = vi.hoisted(() => ({ requireStatsAccess: vi.fn(), error: vi.fn() }));
vi.mock('$lib/server/security/permissions', () => ({ requireStatsAccess: m.requireStatsAccess }));
vi.mock('$lib/logger', () => ({
	logger: { error: m.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
	genReqId: () => 'test'
}));

import { GET } from '../../../src/routes/(protected)/api/fuposta/+server';

const fetchMock = vi.fn();

function event(socket: EventEmitter) {
	return {
		locals: {},
		url: new URL('http://localhost/api/fuposta?lat=47.3&lon=8.5&course=90'),
		platform: { req: { socket } }
	} as never;
}

beforeEach(() => {
	vi.clearAllMocks();
	fetchMock.mockReset();
	m.requireStatsAccess.mockResolvedValue(undefined);
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('fuposta request abort', () => {
	it('drops the upstream call when the socket closes: 499, no error log', async () => {
		const socket = new EventEmitter();
		fetchMock.mockImplementation((_url: string, init: RequestInit) => {
			expect(init.signal!.aborted).toBe(false);
			return new Promise((_resolve, reject) => {
				init.signal!.addEventListener('abort', () =>
					reject(new DOMException('Aborted', 'AbortError'))
				);
				socket.emit('close');
			});
		});
		const res = await GET(event(socket));
		expect(res.status).toBe(499);
		expect(m.error).not.toHaveBeenCalled();
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('passes an answer through and leaves no listener', async () => {
		const socket = new EventEmitter();
		fetchMock.mockResolvedValue(Response.json({ cell: 'x' }));
		const res = await GET(event(socket));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ cell: 'x' });
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('still answers 502 when the service is down and the client is there', async () => {
		const socket = new EventEmitter();
		fetchMock.mockRejectedValue(new TypeError('fetch failed'));
		await expect(GET(event(socket))).rejects.toMatchObject({ status: 502 });
		expect(socket.listenerCount('close')).toBe(0);
	});
});
