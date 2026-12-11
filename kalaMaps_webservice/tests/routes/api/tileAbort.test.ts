import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A tile the browser dropped must cancel its query and answer 499 without an error log.
const m = vi.hoisted(() => ({
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn(),
	resolvePrunedTier: vi.fn(),
	authorizeDevices: vi.fn(),
	requireStatsAccess: vi.fn(),
	error: vi.fn()
}));

vi.mock('$lib/logger', () => ({
	logger: { error: m.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: m.kmQuery,
	kmQueryLong: m.kmQueryLong,
	resolvePrunedTier: m.resolvePrunedTier
}));
vi.mock('$lib/server/security/permissions', () => ({
	authorizeDevices: m.authorizeDevices,
	requireStatsAccess: m.requireStatsAccess
}));

import { GET as mvt } from '../../../src/routes/(protected)/api/v1/mvt/[z]/[x]/[y].mvt/+server';
import { GET as h3Cells } from '../../../src/routes/(protected)/api/h3-cells/[z]/[x]/[y]/+server';

function event(socket: EventEmitter, path: string) {
	return {
		locals: {},
		params: { z: '14', x: '8580', y: '5738.mvt' },
		url: new URL(`http://localhost${path}`),
		platform: { req: { socket } }
	} as never;
}

const signalOf = () => m.kmQueryLong.mock.calls[0].at(-1).signal as AbortSignal;

beforeEach(() => {
	vi.clearAllMocks();
	m.authorizeDevices.mockResolvedValue({
		authorized: true,
		allowedDevices: [{ serverId: 'alpha', deviceId: 7 }]
	});
	m.resolvePrunedTier.mockResolvedValue({ level: 3, tolerance: 1 });
	m.requireStatsAccess.mockResolvedValue(undefined);
	m.kmQuery.mockResolvedValue({ rows: [] });
});

describe('MVT tile abort', () => {
	it('hands kmQueryLong a signal that aborts when the socket closes', async () => {
		const socket = new EventEmitter();
		m.kmQueryLong.mockImplementation(async (_sql, _params, opts) => {
			expect(opts).toMatchObject({ jit: false });
			expect(opts.signal.aborted).toBe(false);
			socket.emit('close');
			expect(opts.signal.aborted).toBe(true);
			return { rows: [{ mvt: Buffer.from('x') }] };
		});
		await mvt(event(socket, '/api/v1/mvt/14/8580/5738.mvt'));
		expect(m.kmQueryLong).toHaveBeenCalledTimes(1);
	});

	it('answers 499 without an error log when the query is cancelled after close', async () => {
		const socket = new EventEmitter();
		m.kmQueryLong.mockImplementation(async () => {
			socket.emit('close');
			throw new DOMException('Aborted', 'AbortError');
		});
		const res = await mvt(event(socket, '/api/v1/mvt/14/8580/5738.mvt'));
		expect(res.status).toBe(499);
		expect(m.error).not.toHaveBeenCalled();
	});

	it('still fails with 500 and logs when the client is still there', async () => {
		const socket = new EventEmitter();
		m.kmQueryLong.mockRejectedValue(new Error('boom'));
		await expect(mvt(event(socket, '/api/v1/mvt/14/8580/5738.mvt'))).rejects.toMatchObject({
			status: 500
		});
		expect(m.error).toHaveBeenCalled();
		expect(socket.listenerCount('close')).toBe(0);
	});
});

describe('h3-cells tile abort', () => {
	it('answers 499 when the socket closed and the query was cancelled', async () => {
		const socket = new EventEmitter();
		m.kmQueryLong.mockImplementation(async () => {
			socket.emit('close');
			throw new DOMException('Aborted', 'AbortError');
		});
		const res = await h3Cells(event(socket, '/api/h3-cells/14/8580/5738?collapse=all'));
		expect(res.status).toBe(499);
		expect(signalOf().aborted).toBe(true);
		expect(m.error).not.toHaveBeenCalled();
	});
});
